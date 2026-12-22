#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
run_dir="$repo_root/.local/petclinic-run"
pid_file="$run_dir/petclinic.pid"

if [[ ! -f "$pid_file" ]]; then
  echo "Petclinic は起動していません。"
  exit 0
fi
pid="$(cat "$pid_file")"
if ! kill -0 "$pid" 2>/dev/null; then
  rm -f "$pid_file"
  echo "古い PID ファイルを削除しました。"
  exit 0
fi
cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
if [[ "$cmdline" != *"$repo_root/.local/petclinic/target/spring-petclinic-4.0.0-SNAPSHOT.jar"* ]]; then
  echo "PID $pid がこのワークスペースの Petclinic ではないため停止しません。" >&2
  exit 1
fi
kill "$pid"
for _ in {1..30}; do
  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$pid_file"
    echo "Petclinic を停止しました。"
    exit 0
  fi
  sleep 1
done
echo "Petclinic が30秒以内に停止しませんでした。" >&2
exit 1
