#!/usr/bin/env bash
# Runs flux-spec.json on a Docker host as a FluxOS node runs one instance of it: the same container names,
# private network, resource limits, volumes and published ports. README.md says what still differs on Flux.
#
#   deploy/flux/simulate.sh up        copy the images, then make or replace the containers (data is kept);
#                                     with component names after it, only those
#   deploy/flux/simulate.sh nginx     put each domain of the spec in front of its port, with a certificate
#   deploy/flux/simulate.sh status    what runs, what it uses, and whether the explorer and its node answer
#   deploy/flux/simulate.sh down      remove the containers and the network, keeping the data
#   deploy/flux/simulate.sh destroy   also remove the data
#
# FLUX_SIM_HOST       an ssh name of the server, with root and Docker (required)
# FLUX_SPEC           the app specification (default flux-spec.json beside this script)
# FLUX_SIM_SUBNET     the third number of the app's 172.23.x.0/24 network (default 200)
# FLUX_SIM_DIRECT_IO  on (default), or off to open the volumes just as FluxOS does, which gets the daemon
#                     killed on some kernels: README.md says which
#
# The images must be on this machine under the names that the spec gives them.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
HOST=${FLUX_SIM_HOST:?names the server, for example root@test.example.org}
SPEC=${FLUX_SPEC:-$here/flux-spec.json}
SUBNET=${FLUX_SIM_SUBNET:-200}
DIRECT_IO=${FLUX_SIM_DIRECT_IO:-on}
ROOT=/srv/flux-sim

command -v jq >/dev/null || { echo "jq is needed" >&2; exit 1; }
[[ $DIRECT_IO =~ ^(on|off)$ ]] || { echo "FLUX_SIM_DIRECT_IO is on or off" >&2; exit 1; }
spec() { jq -r "$@" "$SPEC"; }
APP=$(spec '.name')
NETWORK=fluxDockerNetwork_$APP
mapfile -t COMPONENTS < <(spec '.compose[].name')
# What a spec may name ends up in commands on the server, so only the characters that Flux allows there.
[[ $APP =~ ^[a-zA-Z0-9-]+$ ]] || { echo "not a Flux app name: $APP" >&2; exit 1; }
for name in "${COMPONENTS[@]}"; do
  [[ $name =~ ^[a-zA-Z0-9]+$ ]] || { echo "not a component name: $name" >&2; exit 1; }
done

field() { jq -r --arg c "$1" ".compose[] | select(.name == \$c) | $2" "$SPEC"; }
on_host() { ssh -o BatchMode=yes "$HOST" "$@"; }
step() { printf '\n==> %s\n' "$*"; }

# The volume of a component: FluxOS keeps an ext4 image of its `hdd` in GB, mounted on its own, and binds
# the folder `appdata` in it to the component's containerData.
volume() {
  local id=$1 size=$2
  on_host "ID='$id' APP='$APP' SIZE='$size' ROOT='$ROOT' DIRECT_IO='$DIRECT_IO' bash -s" <<'REMOTE'
set -euo pipefail
dir=$ROOT/$APP/$ID
image=${dir}FLUXFSVOL
mkdir -p "$dir"
if [ ! -f "$image" ]; then
  # Sparse, so it takes only what is written, up to its size.
  truncate -s "${SIZE}G" "$image"
  mkfs.ext4 -q -F -m 0 "$image"
fi
unit=$(systemd-escape -p --suffix=mount "$dir")
cat >"/etc/systemd/system/$unit" <<UNIT
[Unit]
Description=Volume of $ID (simulated Flux app $APP)
Before=docker.service

[Mount]
What=$image
Where=$dir
Type=ext4
Options=loop

[Install]
WantedBy=multi-user.target
UNIT
# mount has no option for it, so a second unit sets it on the loop device, also after a restart.
direct=flux-sim-direct-io-$ID.service
cat >"/etc/systemd/system/$direct" <<UNIT
[Unit]
Description=Direct I/O $DIRECT_IO for the volume of $ID (simulated Flux app $APP)
BindsTo=$unit
After=$unit
Before=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'losetup --direct-io=$DIRECT_IO "\$\$(findmnt -no SOURCE $dir)"'

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q --now "$unit"
mountpoint -q "$dir" || { echo "$dir is not mounted" >&2; exit 1; }
systemctl enable -q "$direct"
systemctl restart "$direct"
mkdir -p "$dir/appdata"
REMOTE
}

run_component() {
  local name=$1 id=flux${1}_$APP
  local image cpu ram data
  image=$(field "$name" .repotag)
  cpu=$(field "$name" .cpu)
  ram=$(field "$name" .ram)
  # containerData may carry flags such as `r:` before the path.
  data=$(field "$name" '.containerData | sub("^[a-z]+:"; "")')

  # These are FluxOS's own settings for an app's container, among them 2 GB of swap beyond its memory.
  local args=(run -d --name "$id" --hostname "$name" --network "$NETWORK"
    --cpus "$cpu" --memory "${ram}m" --memory-swap "$((ram + 2000))m" --ulimit nofile=100000:100000
    --log-driver json-file --log-opt max-size=5m --log-opt max-file=4 --restart unless-stopped
    -v "$ROOT/$APP/$id/appdata:$data")
  while IFS= read -r env; do args+=(-e "$env"); done < <(field "$name" '.environmentParameters[]')
  # FluxOS publishes each port for TCP and UDP on every address; here only nginx on the server reaches them.
  while IFS=' ' read -r outside inside; do
    args+=(-p "127.0.0.1:$outside:$inside/tcp" -p "127.0.0.1:$outside:$inside/udp")
  done < <(field "$name" '[.ports, .containerPorts] | transpose[] | "\(.[0]) \(.[1])"')
  args+=("$image")
  while IFS= read -r command; do args+=("$command"); done < <(field "$name" '.commands[]')

  volume "$id" "$(field "$name" .hdd)"
  local quoted
  printf -v quoted '%q ' "${args[@]}"
  on_host "docker stop $id >/dev/null 2>&1 || true; docker rm -f $id >/dev/null 2>&1 || true; docker $quoted >/dev/null"
  echo "$id runs"
}

up() {
  local wanted=("$@")
  [ ${#wanted[@]} -gt 0 ] || wanted=("${COMPONENTS[@]}")
  for name in "${wanted[@]}"; do
    [[ " ${COMPONENTS[*]} " == *" $name "* ]] || { echo "no component $name in the spec" >&2; exit 2; }
  done
  step "images"
  for name in "${wanted[@]}"; do
    image=$(field "$name" .repotag)
    docker image inspect "$image" >/dev/null || { echo "build or tag $image first" >&2; exit 1; }
    echo "copying $image"
    docker save "$image" | gzip | on_host 'gunzip | docker load -q'
  done
  step "network"
  on_host "docker network inspect $NETWORK >/dev/null 2>&1 ||
    docker network create --subnet 172.23.$SUBNET.0/24 --gateway 172.23.$SUBNET.1 $NETWORK >/dev/null"
  step "containers"
  for name in "${wanted[@]}"; do run_component "$name"; done
}

status() {
  for name in "${COMPONENTS[@]}"; do
    id=flux${name}_$APP
    on_host "docker ps -a --filter name=^/$id\$ --format '{{.Names}}: {{.Status}}'
      docker stats --no-stream --format '  cpu {{.CPUPerc}}, memory {{.MemUsage}}' $id 2>/dev/null
      df -h --output=used,size $ROOT/$APP/$id 2>/dev/null | tail -1 | awk '{print \"  volume \" \$1 \" of \" \$2}'"
  done
  spec '.compose[] | .ports[]' | while read -r port; do
    on_host "printf 'port $port: healthz %s, readyz %s\n' \
      \$(curl -s -o /dev/null -w '%{http_code}' -m 5 http://127.0.0.1:$port/healthz) \
      \$(curl -s -o /dev/null -w '%{http_code}' -m 5 http://127.0.0.1:$port/readyz)
      curl -s -m 5 http://127.0.0.1:$port/api/v1/status | head -c 600; echo" </dev/null
  done
}

down() {
  step "containers and network"
  for name in "${COMPONENTS[@]}"; do on_host "docker rm -f flux${name}_$APP >/dev/null 2>&1 || true"; done
  on_host "docker network rm $NETWORK >/dev/null 2>&1 || true"
}

destroy() {
  down
  step "data"
  for name in "${COMPONENTS[@]}"; do
    on_host "dir=$ROOT/$APP/flux${name}_$APP
      unit=\$(systemd-escape -p --suffix=mount \$dir)
      direct=flux-sim-direct-io-flux${name}_$APP.service
      systemctl disable -q --now \$direct 2>/dev/null || true
      systemctl disable -q --now \$unit 2>/dev/null || true
      rm -f /etc/systemd/system/\$direct /etc/systemd/system/\$unit \${dir}FLUXFSVOL
      rmdir \$dir 2>/dev/null || true
      systemctl daemon-reload"
  done
}

# One nginx site for each domain of the spec, in front of the port that the domain belongs to. It puts the
# old state back if nginx refuses it, or if another site of the server starts answering differently.
nginx_site() {
  local domain=$1 port=$2
  [[ $domain =~ ^[a-zA-Z0-9.-]+$ ]] || { echo "not a domain: $domain" >&2; exit 1; }
  sed -e "s/__DOMAIN__/$domain/g" -e "s/__PORT__/$port/g" -e "s/__ZONE__/fluxsim_$port/g" "$here/nginx.conf.template" |
    on_host "mkdir -p '$ROOT/$APP' && cat > '$ROOT/$APP/$domain.nginx'"
  on_host "DOMAIN='$domain' SITE='$ROOT/$APP/$domain.nginx' bash -s" <<'REMOTE'
set -euo pipefail
AV=/etc/nginx/sites-available/$DOMAIN
EN=/etc/nginx/sites-enabled/$DOMAIN
others() {
  awk '$1 == "server_name" { for (i = 2; i <= NF; i++) { sub(";", "", $i); if ($i != "_") print $i } }' \
    /etc/nginx/sites-enabled/* | grep -vx "$DOMAIN" | sort -u
}
codes() { for site in $(others); do printf '%s=%s ' "$site" "$(curl -s -m 10 -o /dev/null -w '%{http_code}' "https://$site/")"; done; }
reload() { nginx -t >/dev/null 2>&1 && systemctl reload nginx; }
BEFORE=$(codes)

rm -f "$SITE.bak"
if [ -f "$AV" ]; then cp "$AV" "$SITE.bak"; fi
restore() {
  if [ -f "$SITE.bak" ]; then cp "$SITE.bak" "$AV"; else rm -f "$AV" "$EN"; fi
  reload
}
[ -L "$EN" ] || ln -s "$AV" "$EN"

if [ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  # The challenge is answered over plain http before there is a certificate to serve https with.
  printf 'server {\n  listen 80;\n  listen [::]:80;\n  server_name %s;\n  location ^~ /.well-known/acme-challenge/ {\n    root /var/www/letsencrypt;\n  }\n}\n' "$DOMAIN" >"$AV"
  reload || { echo "nginx refused the challenge site"; restore; exit 1; }
  certbot certonly --webroot -w /var/www/letsencrypt -d "$DOMAIN" --non-interactive --agree-tos || { restore; exit 1; }
fi

cp "$SITE" "$AV"
nginx -t || { echo "nginx refused the site"; restore; exit 1; }
systemctl reload nginx
sleep 1
AFTER=$(codes)
if [ "$BEFORE" != "$AFTER" ]; then
  echo "another site changed, putting nginx back:"
  echo "  before: $BEFORE"
  echo "  after:  $AFTER"
  restore
  exit 1
fi
echo "nginx serves $DOMAIN; the other sites answer as before"
REMOTE
}

case ${1:-} in
  up) up "${@:2}" ;;
  nginx)
    spec '.compose[] | [.domains, .ports] | transpose[] | select(.[0] != "") | "\(.[0]) \(.[1])"' |
      while read -r domain port; do
        step "nginx for $domain"
        nginx_site "$domain" "$port" </dev/null
      done
    ;;
  status) status ;;
  down) down ;;
  destroy) destroy ;;
  *) sed -n '2,18p' "$0"; exit 2 ;;
esac
