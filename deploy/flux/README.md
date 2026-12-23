# Flux Explorer on Flux

[flux-spec.json](flux-spec.json) runs the explorer as a Flux app: the website, and a
[fluxd-rattle](https://github.com/Sikbik/fluxd-rattle) node of its own on a private network that only the two share.
Two instances cost $2.49 a month (December 2026).

| Component | What it does | CPUs | Memory | Disk |
|---|---|---:|---:|---:|
| `explorer` | The website and its server, the only part with a public port | 0.2 | 100 MB | 1 GB |
| `daemon` | The node, which checks the whole chain and keeps the explorer's index | 1.7 | 1500 MB | 49 GB |

Every instance syncs the chain by itself, from the first block on. Processors decide how long that takes, about two
and a half hours with these. The node needs up to 530 MB of memory for it and 100 MB afterwards, or 400 MB while it
answers dozens of large questions at once. The chain and its index take 29 GB and grow by some 10 MB a day.

Flux rounds prices up to the next $0.49 or $0.99, and these sizes use their step to the full. The next one down,
$1.99, still pays for 1.3 CPUs, 1000 MB and 45 GB.

## Deploy it

1. **Name it**, in a copy of the file. App names are unique on Flux, so take another one than `explore`. It is in
   three places: `name`, `EXPLORER_API` (`fluxdaemon_<name>:8124`) and `EXPLORER_PUBLIC_URL`. Git ignores a copy that
   is called `flux-spec.local.json`.
2. **Register it** with your copy, for example at [cloud.runonflux.com](https://cloud.runonflux.com). The owner is
   your own Flux ID.
3. **Open** `https://<name>.app.runonflux.io` once the first instance has synced. Until then nobody can connect, and
   the log of the `daemon` component tells how far it is.

To have the site within minutes, leave out `EXPLORER_OPEN` at first. It then reads Flux's public APIs and says how far
its node is. Once an instance has synced, add the variable with an update. That restarts one instance after the other,
and their chains stay.

Updates come by themselves. Every six hours a Flux node looks whether the images of its apps have changed, and then
replaces their containers. The chain that the node has synced stays.

### When an instance is replaced

If a FluxNode goes offline, another one takes over the instance, which has to sync again from the first block. Flux's
load balancer sends people to every instance whose port they can connect to, whether it has synced or not. So with
`EXPLORER_OPEN=ready` nobody can connect to an instance while its node has no complete chain and index. Everyone gets
to the other one, and the new one joins once it is ready.

The same goes for a node that is lost later on, or that restarts for an update. The port closes a few seconds later,
and until then a request that the node can't answer goes to the other instance as well.

### Your own domain

For a domain of your own, point a CNAME record to `<name>.app.runonflux.io`, and put the domain in `domains` and in
`EXPLORER_PUBLIC_URL`.

### Settings

Only the website has a published port. The node reaches its peers from random ports and waits for nobody outside,
so it doesn't get in the way of the FluxNode's own daemon on 16124 and 16125.

The node needs a processor with AVX2, which a specification can't ask for. On a computer without it the node can't
start, and the instance there stays closed.

| Variable | Component | |
|---|---|---|
| `EXPLORER_API` | explorer | The node on the private network: `flux<component>_<app>:8124` |
| `EXPLORER_OPEN=ready` | explorer | Nobody can connect while the node isn't ready, so that everyone gets to an instance that is |
| `EXPLORER_PRICES` | explorer | Not in the file: a [price service](../../docs/DATA.md#prices), if you have one, for dollar figures |
| `EXPLORER_PUBLIC_URL` | explorer | Where people reach the site, so that a shared link shows its picture |
| `FLUXD_INDEX=on` | daemon | Keeps the index that addresses, transactions and statistics need |
| `FLUXD_RPC=off` | daemon | Nothing here asks its JSON-RPC interface |

There are more for the [web server](../../server/README.md#run) and for the
[node](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/USAGE.md).

## Rehearse it on a server of your own

[simulate.sh](simulate.sh) runs the specification on any Docker server as a FluxOS node runs one instance of it,
with the same container names, private network, limits, volumes and ports:

```sh
export FLUX_SIM_HOST=root@test.example.org        # with Docker and systemd
export FLUX_SIM_URL=https://test.example.org      # if a proxy with TLS stands in front of it
export FLUX_SPEC=deploy/flux/flux-spec.local.json # your copy
docker pull ghcr.io/sikbik/flux-explorer && docker pull ghcr.io/sikbik/fluxd-rattle
deploy/flux/simulate.sh up
deploy/flux/simulate.sh status
```

The site is then at `127.0.0.1:31612` on that server, once its node has synced. On Flux some things differ: there are two instances, and Flux
may move one to another node, where it syncs again. FluxOS restarts stopped containers itself, where here Docker
does. And the volumes here use direct I/O, for the reason below.

### Kernels that kill the node

FluxOS keeps each volume as an image file, mounted through a loop device. On some Linux kernels a container that
writes a lot to such a volume is killed as out of memory once disk cache has filled its limit, however high the
limit is. A first sync writes that much. As of December 2026 these kernels have the fault, and no release of them
fixes it yet:

- Ubuntu's 7.0 from 7.0.0-39 on: Ubuntu 26.04, and 24.04 with its optional newer (HWE) kernel
- kernel.org's long-term 6.18 from 6.18.51 on

They took over one change to how the kernel frees cache
([75d4c3f5fb98](https://git.kernel.org/linus/75d4c3f5fb98)) without the one it relies on
([acd22fbb9f47](https://git.kernel.org/linus/acd22fbb9f47)). Kernels from 7.2 on have both. The 6.17 of Ubuntu 25.10,
which ArcaneOS is built on, has neither and is fine.

Direct I/O on the loop device avoids it on any kernel (`losetup --direct-io=on`), so `simulate.sh` sets that up.
`FLUX_SIM_DIRECT_IO=off` opens the volumes just as FluxOS does.
