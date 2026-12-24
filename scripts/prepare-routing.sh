#!/usr/bin/env bash
# Prepare a fresh, dedicated public road dataset for the optional OSRM service.
set -euo pipefail
cd "$(pwd -P)"
if [[ $# != 2 || ! -f $1 || ! -r $1 || -e $2 ]]; then
  echo "Usage: $0 AUSTRALIA.osm.pbf NEW_DIRECTORY" >&2
  exit 2
fi
source_file=$(realpath -- "$1")
case "$source_file" in
  *.osm.pbf) extension=osm.pbf ;;
  *.osm) extension=osm ;;
  *) echo 'Expected an .osm or .osm.pbf extract' >&2; exit 2 ;;
esac
mkdir -- "$2"
output=$(realpath -- "$2")
image=$(awk '/^    image: ghcr.io\/project-osrm\/osrm-backend@sha256:/ {print $2}' "$(dirname "$0")/../compose.platform.yaml")
[[ $image =~ ^ghcr.io/project-osrm/osrm-backend@sha256:[0-9a-f]{64}$ ]]
prepare() {
  docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
    --user "$(id -u):$(id -g)" --mount "type=bind,src=$output,dst=/data" \
    --mount "type=bind,src=$source_file,dst=/data/australia.$extension,readonly" \
    "$image" "$@" -t 2
}
prepare osrm-extract -p /opt/car.lua "/data/australia.$extension"
prepare osrm-partition /data/australia.osrm
prepare osrm-customize /data/australia.osrm
# OSRM writes the file index owner-only. The service reads the graph as uid 65534.
chmod a+rx "$output"
chmod a+r "$output"/australia.osrm.*
printf 'Prepared graph in %s\n' "$output"
