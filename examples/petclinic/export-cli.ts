import { resolve } from 'node:path'
import { ReplayPublisher, replayPublicationKey } from '../../src/replay-publisher.ts'
import { exportPetclinicEncore } from '../../src/petclinic/export.ts'

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const expectedRevisionId = option('--revision')
const destination = option('--output')
const artifactRoot = process.env.PLAYHELMER_TEST_ARTIFACTS
if (!expectedRevisionId || !destination || !artifactRoot) {
  throw new Error('Usage: PLAYHELMER_TEST_ARTIFACTS=<artifact-root> node examples/petclinic/export-cli.ts --revision <64-hex-revision> --output <new-directory> [--replace]')
}

const scope = {tenant: 'petclinic-demo', project: 'default', specPath: 'examples/petclinic/owner-registration.spec.ts',
  testPath: ['direct navigation', 'register and verify an owner'], environmentProfile: 'petclinic-local-h2-v1',
  formatVersion: 1, targetVersion: 'petclinic-v1'}
const revision = await new ReplayPublisher(resolve(artifactRoot)).readRevision(replayPublicationKey(scope), expectedRevisionId)
const result = await exportPetclinicEncore({revision, expectedRevisionId, destination: resolve(destination),
  replace: process.argv.includes('--replace'), repositoryRoot: process.cwd()})
console.log(JSON.stringify(result, null, 2))
