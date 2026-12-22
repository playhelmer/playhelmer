#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
petclinic_dir="$repo_root/.local/petclinic"
jar="$petclinic_dir/target/spring-petclinic-4.0.0-SNAPSHOT.jar"
run_dir="$repo_root/.local/petclinic-run"
pid_file="$run_dir/petclinic.pid"
log_file="$run_dir/petclinic.log"

if [[ ! -f "$jar" ]]; then
  echo "Petclinic が未初期化です。先に scripts/petclinic-init.sh を実行してください。" >&2
  exit 1
fi
if [[ -f "$pid_file" ]] && kill -0 "$(cat "$pid_file")" 2>/dev/null; then
  echo "Petclinic は既に起動しています (PID $(cat "$pid_file"))." >&2
  exit 1
fi

mkdir -p "$run_dir"
nohup java -jar "$jar" --server.address=0.0.0.0 --server.port=18766 --server.servlet.session.tracking-modes=cookie \
  >"$log_file" 2>&1 </dev/null &
pid="$!"
echo "$pid" > "$pid_file"
for _ in {1..90}; do
  if curl -fsS http://127.0.0.1:18766/ >/dev/null; then
    echo "手動試験用Petclinic起動完了: http://127.0.0.1:18766/ (log: $log_file)"
    exit 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$pid_file"
    echo "Petclinic が起動に失敗しました。ログを確認してください: $log_file" >&2
    exit 1
  fi
  sleep 1
done
echo "Petclinic の起動が90秒以内に完了しませんでした。ログを確認してください: $log_file" >&2
exit 1
