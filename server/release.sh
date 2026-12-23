#!/bin/sh
# Makes flux_explorer.tar.gz, the file that a release of the web server consists of: the program, and the licences of
# what it links. It checks every proof and runs every test first. README.md says what to do with the file.
#
# RATTLE names the source tree of the Rattle toolchain, by default that of fluxd-rattle beside this repository.
# BAZEL names another bazel than the one in PATH.
set -eu

cd "$(dirname "$0")"
bazel=${BAZEL:-bazel}
rattle=${RATTLE:-"$PWD/../../fluxd-rattle/.toolchain/rattle"}

"$bazel" test --override_module=rattle="$rattle/rattle" //...
"$bazel" build --override_module=rattle="$rattle/rattle" //:flux_explorer

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
install -m 755 bazel-bin/crates/flux_explorer/flux_explorer "$work/flux_explorer"
licenses=$work/licenses/rattle
mkdir -p "$licenses"
cp "$rattle/LICENSE" "$rattle/NOTICE" "$licenses/"
cp "$rattle/rattle/NOTICE" "$licenses/NOTICE.library"
for part in "$rattle"/rattle/library/*/src/third_party/*/ "$rattle"/rattle/third_party/lean-zip/; do
  for licence in "$part"LICENSE* "$part"COPYING*; do
    [ -f "$licence" ] || continue
    mkdir -p "$licenses/$(basename "$part")"
    cp "$licence" "$licenses/$(basename "$part")/"
  done
done

# The same code gives the same file: names in order, and no times or owners.
tar -C "$work" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u=rwX,go=rX -cf - \
  flux_explorer licenses | gzip -9 -n > flux_explorer.tar.gz
sha256sum flux_explorer.tar.gz
