import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ReplayReporter, { recordNotPublishedOrReportFailure } from '../src/replay-reporter.ts'
import { ReplayPublisher, replayPublicationKey } from '../src/replay-publisher.ts'
import type { ReplayPublicationScope } from '../src/replay-publisher.ts'
import { LogicalRunRecord, RunRecord } from '../src/evidence.ts'
import { passingRun } from './fixtures/replay-run.ts'

function reporterCase(root: string, result: ReturnType<typeof passingRun>['result'], evidence: {runId:string;id:string}, playwrightStatus: string) {
  const runId = result.progress.runId
  const attachment = {name:'playhelmer-result', contentType:'application/json', body:Buffer.from(JSON.stringify({result,evidence}))}
  const testCase = {title:'register and verify an owner', id:'test-id-1', expectedStatus:'passed',
    location:{file:'/repo/examples/petclinic/owner-registration.spec.ts'}, titlePath:()=>['', 'chromium', 'examples/petclinic/owner-registration.spec.ts', 'register and verify an owner'],
    parent:{project:()=>({name:'chromium'})}, results:[{retry:0,status:playwrightStatus,attachments:[attachment]}]}
  const reporter = new ReplayReporter({artifactRoot:root,tenant:'petclinic-demo',environmentProfile:'local-h2-v1',targetVersion:'petclinic-v1'})
  reporter.onBegin({rootDir:'/repo'} as never, {allTests:()=>[testCase]} as never)
  return {reporter, runId}
}

async function saveAuthoritativeRun(root: string, result: ReturnType<typeof passingRun>['result']) {
  const opened = await RunRecord.create(root, result.progress.runId)
  assert.equal(opened.ok, true)
  if (!opened.ok) return
  const logical = new LogicalRunRecord(opened.value, root)
  const saved = await logical.append({kind:'run-result', data:{result:JSON.stringify(result)}})
  assert.equal(saved.ok, true)
  return saved.ok ? {runId:saved.value.runId, id:saved.value.file} : undefined
}

test('reporter validates the saved authoritative result and publishes after a passing final attempt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-reporter-'))
  try {
    const {result} = passingRun()
    const evidence = await saveAuthoritativeRun(root, result)
    assert.ok(evidence)
    if (!evidence) return
    const {reporter, runId} = reporterCase(root, result, evidence, 'passed')
    await reporter.onEnd()
    const scope: ReplayPublicationScope = {tenant:'petclinic-demo',project:'chromium',specPath:'examples/petclinic/owner-registration.spec.ts',
      testPath:['register and verify an owner'],environmentProfile:'local-h2-v1',formatVersion:1,targetVersion:'petclinic-v1'}
    const revision = await new ReplayPublisher(root).readActive(replayPublicationKey(scope))
    assert.equal(revision?.sourceRunId, runId)
    const publication = JSON.parse(await readFile(join(root,'runs',runId,'publication.json'),'utf8'))
    assert.equal(publication.status, 'published')
    assert.equal(publication.candidateId, revision?.candidateId)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('reporter does not publish when a later teardown makes the final Playwright attempt fail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-reporter-'))
  try {
    const {result} = passingRun()
    const evidence = await saveAuthoritativeRun(root, result)
    assert.ok(evidence)
    if (!evidence) return
    const {reporter, runId} = reporterCase(root, result, evidence, 'failed')
    await reporter.onEnd()
    const files = await import('node:fs/promises').then(fs => fs.readdir(join(root,'replay')).catch(() => [] as string[]))
    assert.equal(files.length, 0)
    const publication = JSON.parse(await readFile(join(root,'runs',runId,'publication.json'),'utf8'))
    assert.equal(publication.status, 'not-published')
    assert.equal(publication.reason, 'ineligible-playwright-or-run-result')
  } finally { await rm(root,{recursive:true,force:true}) }
})


test('reports a pre-switch publication result write failure to stderr', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-reporter-'))
  const opened = await RunRecord.create(root, 'run-pre-switch-failure')
  assert.equal(opened.ok, true)
  if (!opened.ok) { await rm(root,{recursive:true,force:true}); return }
  const publisher = new ReplayPublisher(root, {writePublicationRecord: async () => { throw new Error('injected result write failure') }})
  const messages: string[] = []
  const original = console.error
  console.error = message => { messages.push(String(message)) }
  try {
    const saved = await recordNotPublishedOrReportFailure(publisher, 'run-pre-switch-failure', 'candidate-invalid')
    assert.equal(saved, false)
    assert.equal(messages.length, 1)
    assert.match(messages[0]!, /publication result could not be saved/)
    assert.match(messages[0]!, /candidate-invalid/)
  } finally {
    console.error = original
    await rm(root,{recursive:true,force:true})
  }
})

test('does not publish when the final attachment has an evidence reference from another run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-reporter-'))
  try {
    const {result} = passingRun()
    const evidence = await saveAuthoritativeRun(root, result)
    assert.ok(evidence)
    if (!evidence) return
    const foreign = {runId: 'different-run', id: evidence.id}
    const {reporter, runId} = reporterCase(root, result, foreign, 'passed')
    const messages: string[] = []
    const original = console.error
    console.error = message => { messages.push(String(message)) }
    try { await reporter.onEnd() } finally { console.error = original }
    const publication = JSON.parse(await readFile(join(root, 'runs', runId, 'publication.json'), 'utf8'))
    assert.equal(publication.status, 'not-published')
    assert.equal(publication.reason, 'saved-result-does-not-match-attachment')
    assert.match(messages.join('\n'), /saved result does not match the authoritative attachment/)
    const scope: ReplayPublicationScope = {tenant:'petclinic-demo',project:'chromium',specPath:'examples/petclinic/owner-registration.spec.ts',
      testPath:['register and verify an owner'],environmentProfile:'local-h2-v1',formatVersion:1,targetVersion:'petclinic-v1'}
    assert.equal(await new ReplayPublisher(root).readActive(replayPublicationKey(scope)), undefined)
  } finally { await rm(root, {recursive:true, force:true}) }
})

test('records a missing-evidence reason for a parseable final attachment without evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-reporter-'))
  try {
    const {result} = passingRun()
    const opened = await RunRecord.create(root, result.progress.runId)
    assert.equal(opened.ok, true)
    const body = Buffer.from(JSON.stringify({result}))
    const testCase = {title:'register and verify an owner', id:'test-id-1', expectedStatus:'passed',
      location:{file:'/repo/examples/petclinic/owner-registration.spec.ts'}, titlePath:()=>['', 'chromium', 'examples/petclinic/owner-registration.spec.ts', 'register and verify an owner'],
      parent:{project:()=>({name:'chromium'})}, results:[{retry:0,status:'passed',attachments:[{name:'playhelmer-result',contentType:'application/json',body}]}]}
    const reporter = new ReplayReporter({artifactRoot:root,tenant:'petclinic-demo',environmentProfile:'local-h2-v1',targetVersion:'petclinic-v1'})
    reporter.onBegin({rootDir:'/repo'} as never, {allTests:()=>[testCase]} as never)
    const messages: string[] = []
    const original = console.error
    console.error = message => { messages.push(String(message)) }
    try { await reporter.onEnd() } finally { console.error = original }
    const publication = JSON.parse(await readFile(join(root, 'runs', result.progress.runId, 'publication.json'), 'utf8'))
    assert.equal(publication.status, 'not-published')
    assert.equal(publication.reason, 'missing-final-result-evidence')
    assert.match(messages.join('\n'), /missing final result evidence/)
  } finally { await rm(root, {recursive:true, force:true}) }
})

test('ignores a missing final result and attachments that cannot be parsed as a PlayHelmer result', async () => {
  const cases = [
    [],
    [{retry:0,status:'passed',attachments:[]}],
    [{retry:0,status:'passed',attachments:[{name:'other',contentType:'application/json',body:Buffer.from('{}')}]}],
    [{retry:0,status:'passed',attachments:[{name:'playhelmer-result',contentType:'application/json',body:Buffer.from('{bad json')}]}],
    [{retry:0,status:'passed',attachments:[{name:'playhelmer-result',contentType:'text/plain',body:Buffer.from('{}')}]}],
    [{retry:0,status:'passed',attachments:[{name:'playhelmer-result',contentType:'application/json'}]}],
  ]
  for (const results of cases) {
    const root = await mkdtemp(join(tmpdir(), 'playhelmer-reporter-'))
    try {
      const testCase = {title:'incomplete reporter result',id:'test-id-2',expectedStatus:'passed',
        location:{file:'/repo/examples/petclinic/owner-registration.spec.ts'},titlePath:()=>['','chromium','examples/petclinic/owner-registration.spec.ts','incomplete reporter result'],
        parent:{project:()=>({name:'chromium'})},results}
      const reporter = new ReplayReporter({artifactRoot:root,tenant:'petclinic-demo',environmentProfile:'local-h2-v1',targetVersion:'petclinic-v1'})
      reporter.onBegin({rootDir:'/repo'} as never,{allTests:()=>[testCase]} as never)
      const original = console.error
      console.error = () => undefined
      try { await reporter.onEnd() } finally { console.error = original }
      assert.deepEqual(await readdir(root), [], 'untrusted or absent attachment must not create a run publication')
    } finally { await rm(root,{recursive:true,force:true}) }
  }
})
