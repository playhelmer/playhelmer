import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { ReplayRevision } from '../replay-publisher.ts'
import { exportVerifiedEncore } from '../export.ts'
import type { ExportResult } from '../export.ts'

const fields = ['firstName', 'lastName', 'address', 'city', 'telephone'] as const
const expectedIds = ['single-result', 'name', 'address', 'city', 'telephone'] as const

function json(value: unknown): string { return JSON.stringify(value, null, 2) + '\n' }

function assertPetclinicEncore(revision: ReplayRevision): Readonly<Record<(typeof fields)[number], string>> {
  const calls = revision.candidate.calls
  const inputs = calls.flatMap(call => call.contract.inputs ?? [])
  const owner = Object.fromEntries(fields.map(field => {
    const found = inputs.filter(input => input.id === field)
    if (found.length !== 1 || typeof found[0]?.value !== 'string' || found[0].value.length === 0) {
      throw new Error(`Encore does not contain exactly one ${field} input`)
    }
    return [field, found[0].value]
  })) as Record<(typeof fields)[number], string>
  const expectations = calls.flatMap(call => call.contract.expectations ?? [])
  for (const id of expectedIds) {
    const expectationCount = expectations.filter(item => item.id === id).length
    const postconditionCount = calls.filter(call => call.source.kind === 'assert')
      .flatMap(call => call.contract.steps.flatMap(step => step.postconditions.flat()))
      .filter(item => item === id).length
    const represented = id === 'single-result' ? expectationCount + postconditionCount : expectationCount
    if (represented !== 1) throw new Error(`Encore does not preserve exactly one ${id} acceptance condition`)
  }
  if (revision.sourceResult.verdict !== 'passed' || revision.publicationBasis.playhelmerVerdict !== 'passed'
    || revision.publicationBasis.playwrightStatus !== 'passed' || revision.publicationBasis.expectedStatus !== 'passed'
    || revision.sourceRunId !== revision.sourceResult.progress.runId) {
    throw new Error('Encore source run is not an accepted successful run')
  }
  const writes = revision.candidate.operations.filter(operation => operation.effect === 'write')
  if (writes.length !== 1 || writes[0]?.action.kind !== 'click'
    || revision.candidate.operations.length !== revision.candidate.sourceOperations.length) {
    throw new Error('Encore does not contain one fully mapped registration flow')
  }
  for (const operation of revision.candidate.operations) {
    const call = calls[operation.callId - 1]
    if (!call || call.source.id !== operation.callId || (call.source.kind === 'assert'
      && (operation.effect !== 'read' || operation.action.kind === 'click' || operation.action.kind === 'fill'))) {
      throw new Error('Encore assertion contains a non-read-only operation')
    }
  }
  return owner
}

function renderSpec(revision: ReplayRevision, owner: Readonly<Record<(typeof fields)[number], string>>): string {
  const operations = revision.candidate.operations.map((operation, index) => ({
    callId: operation.callId,
    callKind: revision.candidate.calls[operation.callId - 1]?.source.kind,
    effect: operation.effect,
    functionName: `operation_${index + 1}`,
  }))
  const imports = revision.candidate.operations.map((_, index) => `operation_${index + 1}`).join(', ')
  const scenario = revision.candidate.calls.map(call => `${call.source.kind}: ${call.source.text}`).join('\n')
  return `// Encore revision ${revision.revisionId}\n// Source run ${revision.sourceRunId}; exported from a validated standard Playwright operation map.\n`
    + `import { test, expect } from '@playwright/test'\nimport { ${imports} } from './replay-operations.mjs'\n\n`
    + `const operations = ${JSON.stringify(operations, null, 2)}\n`
    + `const owner = ${JSON.stringify(owner, null, 2)}\n`
    + `const operationFunctions = [${imports}]\n`
    + `const evidence = new Map()\n`
    + `test('owner registration scenario (exported)', async ({ page }) => {\n`
    + `  const origin = new URL(process.env.PLAYHELMER_EXPORTED_BASE_URL ?? 'http://127.0.0.1:18765')\n`
    + `  let phase: 'setup' | 'act' | 'assert' = 'setup'\n  let registrationPosts = 0\n  let businessWriteRequests = 0\n`
    + `  page.context().on('request', request => { if (new URL(request.url()).origin === origin.origin && request.method() !== 'GET') businessWriteRequests++ })\n`
    + `  await page.context().route('**/*', async route => {\n`
    + `    const request = route.request()\n    const url = new URL(request.url())\n`
    + `    if (url.origin !== origin.origin || url.username !== '' || url.password !== '') { await route.abort('blockedbyclient'); throw new Error('Exported test attempted access outside the declared Petclinic origin') }\n`
    + `    if (request.method() === 'GET') { await route.continue(); return }\n`
    + `    if (phase === 'act' && request.method() === 'POST' && url.pathname === '/owners/new' && registrationPosts === 0) {\n`
    + `      const form = new URLSearchParams(request.postData() ?? '')\n      const keys = [...form.keys()].sort().join(',')\n      if (keys !== 'address,city,firstName,lastName,telephone'\n        || form.get('firstName') !== owner.firstName || form.get('lastName') !== owner.lastName\n`
    + `        || form.get('address') !== owner.address || form.get('city') !== owner.city || form.get('telephone') !== owner.telephone) { await route.abort('blockedbyclient'); throw new Error('Registration payload does not match the frozen scenario inputs') }\n`
    + `      registrationPosts++\n      await route.continue(); return\n    }\n`
    + `    await route.abort('blockedbyclient')\n    throw new Error('Exported test blocked an operation outside the scenario allowlist')\n  })\n`
    + `  await page.goto(new URL('/owners?lastName=' + encodeURIComponent(owner.lastName), origin).href)\n`
    + `  await expect(page.locator('#owners tbody tr')).toHaveCount(0)\n  await page.goto(new URL('/owners/find', origin).href)\n`
    + `  for (const [index, operation] of operations.entries()) {\n    if (operation.callKind === 'assert' && phase !== 'assert') phase = 'assert'\n`
    + `    else if (operation.callKind !== 'assert') phase = 'act'\n    const writesBefore = businessWriteRequests\n`
    + `    try { await operationFunctions[index]!(page, expect, 5000, evidence) }\n`
    + `    finally { if (operation.callKind === 'assert' && businessWriteRequests !== writesBefore) throw new Error('Business update occurred during assertion') }\n  }\n`
    + `  expect(registrationPosts).toBe(1)\n})\n\n/* Original natural-language scenario (verbatim, in call order):\n${scenario.replaceAll('*/', '* /')}\n*/\n`
    + `/* revision=${revision.revisionId}; exported operations are in replay-operations.mjs */\n`
}

function renderConfig(): string {
  return `import { defineConfig } from '@playwright/test'\n\nexport default defineConfig({\n`
    + `  testDir: '.',\n  testMatch: ['owner-registration.spec.ts'],\n  retries: 0,\n  workers: 1,\n`
    + `  use: { browserName: 'chromium', baseURL: process.env.PLAYHELMER_EXPORTED_BASE_URL ?? 'http://127.0.0.1:18765', serviceWorkers: 'block', locale: 'en-US' },\n`
    + `  webServer: { command: 'sh scripts/start-petclinic.sh', url: process.env.PLAYHELMER_EXPORTED_BASE_URL ?? 'http://127.0.0.1:18765/owners/find', reuseExistingServer: false, timeout: 90000 },\n})\n`
}

const isolateRunner = `#!/bin/sh\nset -eu\nunset OPENAI_API_KEY\nexec unshare --user --map-root-user --net sh -eu -c '\n`
  + `  export XTABLES_LOCKFILE=$(mktemp)\n  trap "unlink \\"$XTABLES_LOCKFILE\\"" EXIT\n`
  + `  ip link set lo up\n  ip6tables-nft -P OUTPUT DROP\n  iptables -P OUTPUT DROP\n`
  + `  iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED -j ACCEPT\n`
  + `  iptables -A OUTPUT -p tcp -d 127.0.0.1 --dport 18765 -j ACCEPT\n`
  + `  iptables -A OUTPUT -j REJECT\n`
  + `  setpriv --bounding-set=-all --no-new-privs node node_modules/@playwright/test/cli.js test\n'\n`

const startPetclinic = `#!/bin/sh\nset -eu\n: "\${JAVA_HOME:?Set JAVA_HOME to Temurin 17}"\n: "\${PETCLINIC_JAR:?Build the pinned Petclinic JAR and set PETCLINIC_JAR}"\nexec "$JAVA_HOME/bin/java" -XX:TieredStopAtLevel=1 -Duser.language=en -jar "$PETCLINIC_JAR" \\\n  --server.address=127.0.0.1 --server.port=18765 --server.servlet.session.tracking-modes=cookie \\\n  --spring.datasource.url=jdbc:h2:mem:playhelmer_export --spring.config.location=classpath:/\n`

const preparePetclinic = `#!/bin/sh\nset -eu\n: "\${JAVA_HOME:?Set JAVA_HOME to Temurin 17}"\nroot=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nsource_dir="$root/.cache/spring-petclinic"\nif [ -e "$source_dir" ]; then echo "Remove $source_dir to rebuild the pinned source" >&2; exit 1; fi\nmkdir -p "$root/.cache"\ngit clone https://github.com/spring-projects/spring-petclinic.git "$source_dir"\ngit -C "$source_dir" checkout --detach 3be767b4d6ebde5e331302c546d31a3e6884737c\n(cd "$source_dir" && ./mvnw -DskipTests package)\nprintf 'Petclinic JAR: %s\\n' "$source_dir/target/spring-petclinic-4.0.0-SNAPSHOT.jar"\n`

function renderReadme(revision: ReplayRevision): string {
  return `# Independent Playwright export\n\nEncore revision: \`${revision.revisionId}\`\nSource run: \`${revision.sourceRunId}\`\n\n`
    + `The standard test uses only Playwright Test 1.66.1, Chromium, Node.js 24 and the pinned local Petclinic build. It has no PlayHelmer import, model provider, credential, artifact cache or replay cache. The original natural-language calls are embedded in the test and recorded in \`scenario.md\`.\n\n`
    + `Prepare Java 17 and the pinned Petclinic JAR. Install the Linux user/network namespace, iproute2, iptables/ip6tables-nft and util-linux tools used by the isolation runner:\n\n\`\`\`sh\nexport JAVA_HOME=/path/to/temurin-17.0.21.1+2\nsh scripts/prepare-petclinic.sh\nexport PETCLINIC_JAR="$PWD/.cache/spring-petclinic/target/spring-petclinic-4.0.0-SNAPSHOT.jar"\nnpm ci\nnpx playwright install --only-shell chromium\nnpm test\n\`\`\`\n\n`
    + `Each Playwright run starts a new Petclinic process and in-memory H2 database with cookie-only session tracking. The route guard permits same-origin GET requests and the single scenario registration POST. During assertion calls, non-GET requests are blocked and the test verifies that the registration count does not change. The test verifies an initially absent owner, one registration, and every represented expectation. General concurrent-request or double-click protection is not provided.\n\n`
    + `This export is fixed until an explicit re-export replaces it. Revision ${revision.revisionId} was exported from a structurally validated Encore with a successful source run. A separate successful standard-code replay of this export has not yet been confirmed; record that result separately after the clean-environment run. See \`scenario.md\` for the original calls.\n`
}

/**
 * 検証済み Petclinic Encore revision を標準 Playwright 資産へ出力する。
 * `expectedRevisionId` は渡された revision と一致する必要がある。既存 destination は
 * `replace` が true の場合のみ置換し、失敗時には既存資産を保持する。
 * 出力は現行の Petclinic owner-registration シナリオ専用で、未対応シナリオを汎用 export しない。
 */
export async function exportPetclinicEncore(input: Readonly<{
  revision: ReplayRevision
  expectedRevisionId: string
  destination: string
  replace?: boolean
  repositoryRoot?: string
}>): Promise<ExportResult> {
  const revision = input.revision
  const owner = assertPetclinicEncore(revision)
  const root = resolve(input.repositoryRoot ?? process.cwd())
  const rootPackage = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as Record<string, unknown>
  const rootLock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8')) as Record<string, unknown>
  const exportedPackage = {...rootPackage, name: 'independent-petclinic-playwright-test', private: true,
    scripts: { test: 'sh scripts/run-isolated.sh' }}
  const exportedLock = {...rootLock, name: 'playhelmer-independent-petclinic'}
  const scenario = revision.candidate.calls.map(call => `${call.source.kind}: ${call.source.text}`).join('\n\n') + '\n'
  return exportVerifiedEncore({
    revision, expectedRevisionId: input.expectedRevisionId, destination: input.destination, replace: input.replace,
    files: [
      {path: 'owner-registration.spec.ts', content: renderSpec(revision, owner)},
      {path: 'replay-operations.mjs', content: revision.candidate.code},
      {path: 'playwright.config.ts', content: renderConfig()},
      {path: 'package.json', content: json(exportedPackage)},
      {path: 'package-lock.json', content: json(exportedLock)},
      {path: 'scenario.md', content: `# Original scenario calls\n\nEncore revision: \`${revision.revisionId}\`\nSource run: \`${revision.sourceRunId}\`\n\n\`\`\`text\n${scenario}\`\`\`\n`},
      {path: 'README.md', content: renderReadme(revision)},
      {path: 'scripts/start-petclinic.sh', content: startPetclinic},
      {path: 'scripts/prepare-petclinic.sh', content: preparePetclinic},
      {path: 'scripts/run-isolated.sh', content: isolateRunner},
    ],
  })
}
