#!/bin/sh
set -eu
mkdir -p .playhelmer
for mode in mismatch swap-detail-values missing environment record-failure deadline observe-delay; do
  artifact_root=$(mktemp -d "$PWD/.playhelmer/fixture-$mode-XXXXXX")
  export PLAYHELMER_TEST_ARTIFACTS="$artifact_root"
  export PLAYHELMER_FIXTURE_CASE="$mode"
  export PLAYWRIGHT_JSON_OUTPUT_NAME="$artifact_root/report.json"
  if sh spikes/isolated.sh runner-case; then
    printf 'Expected the %s case to fail\n' "$mode" >&2
    exit 1
  fi
  node tests/verify-fixture-failure.ts "$artifact_root" "$mode"
done
