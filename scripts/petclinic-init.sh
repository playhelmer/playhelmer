#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
petclinic_dir="$repo_root/.local/petclinic"
revision="3be767b4d6ebde5e331302c546d31a3e6884737c"

if [[ -e "$petclinic_dir" ]]; then
  echo "既に存在します: $petclinic_dir" >&2
  echo "必要なら削除してから再実行してください。" >&2
  exit 1
fi

mkdir -p "$repo_root/.local"
git clone --no-checkout https://github.com/spring-projects/spring-petclinic.git "$petclinic_dir"
git -C "$petclinic_dir" checkout --detach "$revision"
(cd "$petclinic_dir" && ./mvnw -DskipTests package)

echo "Petclinic を固定コミットでビルドしました: $petclinic_dir"
