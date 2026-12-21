import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, extname, join, normalize, relative, resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

type ImportGraph = ReadonlyMap<string, readonly string[]>

function petclinicImportPath(from: string, specifier: string): string | undefined {
  const resolved = specifier.startsWith('.') ? resolve(dirname(from), specifier) : resolve(specifier)
  const normalized = normalize(resolved)
  return normalized.includes(`${normalize('/src/petclinic')}/`) || normalized.endsWith(normalize('/src/petclinic'))
    ? normalized
    : undefined
}

function findPetclinicDependency(graph: ImportGraph, entries: readonly string[]): string[] | undefined {
  const visit = (file: string, path: string[], active: Set<string>): string[] | undefined => {
    if (active.has(file)) return undefined
    const chain = [...path, file]
    const nextActive = new Set(active).add(file)
    for (const specifier of graph.get(file) ?? []) {
      const petclinic = petclinicImportPath(file, specifier)
      if (petclinic) return [...chain, petclinic]
      const target = resolve(dirname(file), specifier)
      const match = [...graph.keys()].find(candidate => candidate === target || candidate === `${target}.ts`)
      if (match) {
        const found = visit(match, chain, nextActive)
        if (found) return found
      }
    }
    return undefined
  }
  for (const entry of entries) {
    const found = visit(entry, [], new Set())
    if (found) return found
  }
  return undefined
}

async function sourceFiles(directory: string): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...await sourceFiles(path))
    else if (extname(path) === '.ts') result.push(resolve(path))
  }
  return result
}

function importsOf(source: string, file: string): string[] {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const imports: string[] = []
  const addLiteral = (node: ts.Expression | undefined) => {
    if (node && ts.isStringLiteral(node)) imports.push(node.text)
  }
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) addLiteral(node.moduleSpecifier)
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) addLiteral(node.arguments[0])
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  return imports
}

test('shared source has no direct or transitive Petclinic dependency', async () => {
  const files = await sourceFiles(resolve('src'))
  const shared = files.filter(file => !file.includes(`${normalize('/src/petclinic')}/`))
  const configFile = ts.readConfigFile(resolve('tsconfig.json'), ts.sys.readFile)
  assert.equal(configFile.error, undefined)
  const options = ts.parseJsonConfigFileContent(configFile.config, ts.sys, process.cwd()).options
  const graph = new Map<string, readonly string[]>()
  for (const file of shared) {
    const imports = importsOf(await readFile(file, 'utf8'), file).map(specifier =>
      ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule?.resolvedFileName ?? specifier)
    graph.set(file, imports)
  }
  const violation = findPetclinicDependency(graph, shared)
  assert.equal(violation, undefined, violation?.map(file => relative(process.cwd(), file)).join(' -> '))
})

test('dependency checker catches a direct and transitive inverted dependency', () => {
  const common = resolve('/repo/src/future-export.ts')
  const middle = resolve('/repo/src/shared/check.ts')
  const target = resolve('/repo/src/petclinic/target.ts')
  assert.deepEqual(findPetclinicDependency(new Map([[common, ['./shared/check.ts']], [middle, ['../petclinic/target.ts']]]), [common]), [
    common, middle, target,
  ])
  assert.deepEqual(findPetclinicDependency(new Map([[common, ['./petclinic/target.ts']]]), [common]), [
    common, resolve('/repo/src/petclinic/target.ts'),
  ])
})

test('shared contract and replay validation do not encode Petclinic expectation semantics', async () => {
  const domain = await readFile(resolve('src/domain.ts'), 'utf8')
  const replay = await readFile(resolve('src/replay.ts'), 'utf8')
  for (const source of [domain, replay]) {
    assert.doesNotMatch(source, /firstName|lastName|telephone|Sampletown|Newtown|市(?:が|は)/u)
  }
  assert.doesNotMatch(domain, /field:\s*'name'\s*\|\s*'address'\s*\|\s*'city'/u)
})

