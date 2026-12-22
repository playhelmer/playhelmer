#!/bin/sh
set -eu
unset OPENAI_API_KEY DIAGNOSTIC_CHROMIUM
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
case "${1:-spike}" in
  spike) set -- spikes/network.ts ;;
  petclinic-browser) set -- tests/petclinic-browser.integration.ts ;;
  runner) shift; set -- node_modules/@playwright/test/cli.js test "$@" ;;
  runner-case) set -- node_modules/@playwright/test/cli.js test examples/petclinic/owner-registration.spec.ts --reporter=json ;;
  *) exit 2 ;;
esac
# ネットワーク設定は新しい名前空間の中でのみ実行する。
exec unshare --user --map-root-user --net sh -eu -c '
  export XTABLES_LOCKFILE=$(mktemp)
  trap "unlink \"$XTABLES_LOCKFILE\"" EXIT
  ip link set lo up
  ip6tables-nft -P OUTPUT DROP
  iptables -P OUTPUT DROP
  iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED -j ACCEPT
  iptables -A OUTPUT -p tcp -d 127.0.0.1 --dport 18765 -j ACCEPT
  iptables -A OUTPUT -j REJECT
  COOKIE_ONLY="${COOKIE_ONLY:-1}" setpriv --bounding-set=-all --no-new-privs node "$@"
  iptables -nvL OUTPUT
' sh "$@"
