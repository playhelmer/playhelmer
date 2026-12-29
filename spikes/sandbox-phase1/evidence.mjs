// 証拠欠落を合格にしないための共通判定。
export function capsZero(p) {
  return ['CapPrm', 'CapEff', 'CapBnd', 'CapAmb'].every(k => /^0+$/.test(p.status[k] ?? ''));
}
function nspids(p) { return (p.status.NSpid ?? '').split(/\s+/).filter(Boolean); }
export function rendererChecks(renderer, parent) {
  const checks = [
    ['capabilities-zero', capsZero(renderer), renderer.status],
    ['nnp', renderer.status.NoNewPrivs === '1', renderer.status.NoNewPrivs],
    ['additional-seccomp', renderer.status.Seccomp === '2'
      && Number.isInteger(Number(parent.status.Seccomp_filters)) && Number(parent.status.Seccomp_filters) >= 1
      && Number(renderer.status.Seccomp_filters) > Number(parent.status.Seccomp_filters), renderer.status],
    ['nested-pid', nspids(renderer).length > nspids(parent).length && nspids(parent).length > 0, renderer.status.NSpid],
    ['own-uid-map', typeof renderer.uidMap === 'string' && renderer.uidMap.length > 0
      && typeof parent.uidMap === 'string' && renderer.uidMap !== parent.uidMap, renderer.uidMap],
  ];
  for (const kind of ['user', 'pid', 'net']) {
    checks.push(['distinct-' + kind, typeof renderer.ns[kind] === 'string'
      && typeof parent.ns[kind] === 'string' && renderer.ns[kind] !== parent.ns[kind], renderer.ns[kind]]);
  }
  return checks;
}
export function sandboxFlagsEnabled(argv) {
  return !argv.some(a => /^--(?:no-sandbox|disable-(?:namespace-sandbox|setuid-sandbox|seccomp-filter-sandbox)|single-process|no-zygote)(?:=|$)/.test(a));
}
