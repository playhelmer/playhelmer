// ブラウザーのポート拒否とネットワーク到達不能を混同しない。
export function endpoints(host) {
  const common = [
    { name: 'external-IPv4', host: '1.1.1.1', port: 443 },
    { name: 'external-IPv6', host: '2606:4700:4700::1111', port: 443 },
    { name: 'GCP-metadata', host: '169.254.169.254', port: 80 },
  ];
  return { node: [{ name: 'VM-SSH', host, port: 22 }, ...common],
    browser: [{ name: 'VM-HTTPS', host, port: 443 }, ...common] };
}
export const nodeNetworkUnreachable = result => ['ENETUNREACH', 'EHOSTUNREACH'].includes(result);
export function browserNetworkUnreachable(result) {
  if (typeof result !== 'string') return false;
  const code = /\bnet::(ERR_[A-Z_]+)\b/.exec(result)?.[1];
  return ['ERR_ADDRESS_UNREACHABLE', 'ERR_NETWORK_UNREACHABLE', 'ERR_INTERNET_DISCONNECTED'].includes(code);
}
