#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
"$repo_root/scripts/petclinic-stop.sh"
"$repo_root/scripts/petclinic-start.sh"
echo "新しい Petclinic プロセスと in-memory H2 を起動しました。"
