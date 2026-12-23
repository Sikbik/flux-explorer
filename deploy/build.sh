#!/bin/sh
# Builds the site and the web server, then a container image holding only those two.
# Usage: deploy/build.sh [image-tag]
# RATTLE names the source tree of the Rattle toolchain, by default that of fluxd-rattle beside this repository.
# BAZEL names another bazel than the one in PATH.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
bazel=${BAZEL:-bazel}
rattle=${RATTLE:-"$root/../fluxd-rattle/.toolchain/rattle"}
tag=${1:-flux-explorer}

(cd "$root/web" && npm ci && npm run build)
(cd "$root/server" && "$bazel" build --override_module=rattle="$rattle/rattle" //:flux_explorer)

context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
cp -L "$root/server/bazel-bin/crates/flux_explorer/flux_explorer" "$context/flux_explorer"
cp -R "$root/web/dist" "$context/site"
cp "$root/deploy/Dockerfile" "$context/Dockerfile"

# The server links code of the Rattle toolchain: ship its licence, notices and those of its ported parts.
mkdir -p "$context/licenses/rattle"
cp "$root/LICENSE" "$context/licenses/LICENSE"
cp "$rattle/LICENSE" "$rattle/NOTICE" "$context/licenses/rattle/"
cp "$rattle/rattle/NOTICE" "$context/licenses/rattle/NOTICE.library"
for part in "$rattle"/rattle/library/*/src/third_party/*/ "$rattle"/rattle/third_party/lean-zip/; do
  for licence in "$part"LICENSE* "$part"COPYING*; do
    [ -f "$licence" ] || continue
    mkdir -p "$context/licenses/rattle/$(basename "$part")"
    cp "$licence" "$context/licenses/rattle/$(basename "$part")/"
  done
done
# The image says which version it was made from, also when that was not a committed one.
revision=$(git -C "$root" describe --always --abbrev=40 --exclude '*' --dirty 2>/dev/null || echo unknown)
# Without attestations it is one plain manifest, which every registry and host understands.
BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker build -t "$tag" \
  --label "org.opencontainers.image.revision=$revision" "$context"

echo "Built $tag. Run it with:"
echo "  docker run --ulimit nofile=8192:8192 -p 8080:8080 $tag --api HOST:8124"
