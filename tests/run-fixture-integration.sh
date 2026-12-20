#!/bin/sh
set -eu
mkdir -p .playhelmer
artifact_root=$(mktemp -d "$PWD/.playhelmer/fixture-24-XXXXXX")
export PLAYHELMER_TEST_ARTIFACTS="$artifact_root"
sh spikes/isolated.sh runner
node tests/verify-run-evidence.ts "$artifact_root"
printf 'Run records: %s\n' "$artifact_root"
