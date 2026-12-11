#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
# Empty writable volume seed, never local shares.
mkdir -m 0755 "$d/data"
tar --format=ustar --mtime=@0 --owner=65532 --group=65532 --numeric-owner \
  -cf "$d/layer.tar" -C "$d" data -C "$PWD/build" think
img=$d/oci:think
umoci init --layout "$d/oci"
umoci new --image "$img"
umoci raw add-layer --image "$img" --history.created 1970-01-01T00:00:00Z --history.created_by 'Pack checked think binary' "$d/layer.tar"
umoci config --image "$img" --no-history --created 1970-01-01T00:00:00Z \
  --config.user 65532:65532 --config.entrypoint /think --config.env THINK_DATA=/data \
  --config.exposedports 8080/tcp --config.label "org.opencontainers.image.revision=$CI_REV"
umoci gc --layout "$d/oci"
tar -C "$d/oci" -cf image.tar .
