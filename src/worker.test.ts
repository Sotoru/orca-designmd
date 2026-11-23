import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { agentReady, findDesign, fixPrompt, listMarkdown, inside, lintWorkspace, lineDiff, loadLinter, planExport, PROMPT_MAX, statusOf, type Runner } from './worker'

// Installs the pinned linter once into a temp cache (needs npm and the registry the first time).
const cache = join(tmpdir(), 'orca-designmd-test-cache')
const load = () => loadLinter('/nonexistent', undefined, cache)

const DESIGN = `---
name: Heritage
colors:
  primary: "#1A1C1E"
  on-primary: "#ffffff"
  light:
    surface: "#F7F5F2"
typography:
  h1:
    fontFamily: Public Sans
    fontSize: 3rem
    fontWeight: 700
rounded:
  sm: 4px
spacing:
  sm: 8px
  md: 1rem
motion:
  fast:
    duration: 100ms
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    padding: 12px
  card:
    backgroundColor: "{colors.missing}"
---

## Colors

Ink and limestone.
`

async function repo(files: Record<string, string>, commit = true): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'designmd-'))
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' })
  git('init', '-q')
  if (commit) {
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x')
  }
  return dir
}

test('lints with the real linter and flattens its model for the panel', async () => {
  const dir = await repo({ 'DESIGN.md': DESIGN })
  const r = await lintWorkspace(dir, 'DESIGN.md', load, undefined, () => 7)
  assert.equal(r.error, undefined)
  assert.equal(r.ranAt, 7)
  assert.deepEqual(r.linter, { version: '0.4.0', source: 'plugin' })
  assert.equal(r.summary.errors, 1)
  assert.ok(r.findings.some((f) => f.rule === 'broken-ref' && f.path === 'components.card'))
  const t = r.tokens!
  assert.equal(t.name, 'Heritage')
  assert.deepEqual(t.colors.map((c) => [c.name, c.hex]), [['primary', '#1a1c1e'], ['on-primary', '#ffffff'], ['light.surface', '#f7f5f2']])
  assert.deepEqual(t.typography[0], { name: 'h1', fontFamily: 'Public Sans', fontSize: '3rem', fontWeight: 700, lineHeight: null, letterSpacing: null })
  assert.deepEqual(t.spacing, [{ name: 'sm', value: '8px', px: 8 }, { name: 'md', value: '1rem', px: 16 }])
  const button = t.components.find((c) => c.name === 'button-primary')!
  assert.deepEqual([button.background, button.text, button.radius, button.padding], ['#1a1c1e', '#ffffff', 4, '12px'])
  assert.ok(button.contrast! > 15 && button.contrast! < 18)
  assert.deepEqual(t.components.find((c) => c.name === 'card')!.unresolved, ['{colors.missing}'])
  assert.deepEqual(t.motion, [{ name: 'fast', text: 'duration 100ms', duration: '100ms', easing: null, delay: null }])
  // Committed as is: no token changes.
  assert.equal(r.changes!.regression, false)
  assert.equal(r.changes!.groups.every((g) => !g.added.length && !g.removed.length && !g.modified.length), true)
})

test('compares with HEAD: changed colors, removed tokens and a regression', async () => {
  const dir = await repo({ 'DESIGN.md': DESIGN })
  await writeFile(join(dir, 'DESIGN.md'), DESIGN.replace('"#1A1C1E"', '"#222222"').replace('  sm: 4px\n', '  md: 8px\n'))
  const r = await lintWorkspace(dir, 'DESIGN.md', load)
  const g = Object.fromEntries(r.changes!.groups.map((x) => [x.group, x]))
  assert.deepEqual(g.colors.modified, ['primary'])
  assert.deepEqual(r.changes!.colors, [{ name: 'primary', before: '#1a1c1e', after: '#222222' }])
  assert.deepEqual([g.rounded.added, g.rounded.removed], [['md'], ['sm']])
  // {rounded.sm} no longer resolves: one more error than the commit.
  assert.equal(r.changes!.regression, true)
  assert.match(statusOf(r).text, /↑$/)
})

test('a file not committed yet is new, not a regression; no Git means no changes', async () => {
  const fresh = await repo({ 'README.md': 'x' })
  await writeFile(join(fresh, 'DESIGN.md'), DESIGN)
  const r = await lintWorkspace(fresh, 'DESIGN.md', load)
  assert.equal(r.changes!.isNew, true)
  assert.equal(r.changes!.regression, false)
  const bare = await repo({ 'DESIGN.md': DESIGN }, false)
  assert.equal((await lintWorkspace(bare, 'DESIGN.md', load)).changes, null)
})

test('a missing file says so, and the status bar shows a dash', async () => {
  const dir = await repo({ 'README.md': 'x' })
  const r = await lintWorkspace(dir, 'DESIGN.md', load)
  assert.equal(r.missing, true)
  assert.equal(statusOf(r).text, 'DESIGN.md —')
})

test('a failed install is an error on the report, not a crash', async () => {
  const dir = await repo({ 'DESIGN.md': DESIGN })
  const run: Runner = async () => ({ code: 1, stdout: '', stderr: 'npm ERR! 404' })
  const r = await lintWorkspace(dir, 'DESIGN.md', () => loadLinter(dir, run, join(dir, 'empty-cache')))
  assert.match(r.error!, /Could not install @google\/design\.md@0\.4\.0.*404/)
})

test('the project’s own linter wins over the plugin copy', async () => {
  const dir = await repo({ 'DESIGN.md': DESIGN })
  const own = join(dir, 'node_modules', '@google', 'design.md')
  execFileSync('mkdir', ['-p', join(dir, 'node_modules', '@google')])
  execFileSync('cp', ['-R', join(cache, 'node_modules', '@google', 'design.md'), own])
  // Its dependencies resolve from the cache's node_modules, as a hoisted install would.
  execFileSync('sh', ['-c', `cp -R ${join(cache, 'node_modules')}/* ${join(dir, 'node_modules')}/ 2>/dev/null; true`])
  const l = await loadLinter(dir, async () => assert.fail('must not install'), join(dir, 'no-cache'))
  assert.equal(l.source, 'project')
})

test('export: a new file is planned whole; an uncommitted one is refused', async () => {
  const dir = await repo({ 'DESIGN.md': DESIGN })
  const { lib } = await load()
  // Tailwind v4 refuses dotted group names; its own message reaches the panel.
  await assert.rejects(planExport(dir, 'DESIGN.md', 'css-tailwind', 'design-tokens.css', lib), /light\.surface.*not a valid CSS identifier/)
  await writeFile(join(dir, 'DESIGN.md'), DESIGN.replace('  light:\n    surface: "#F7F5F2"\n', ''))
  const plan = await planExport(dir, 'DESIGN.md', 'css-tailwind', 'design-tokens.css', lib)
  assert.equal(plan.exists, false)
  assert.match(plan.content, /^@theme \{\n {2}--color-primary: #1a1c1e;/)
  await writeFile(join(dir, 'tokens.json'), '{}')
  const blocked = await planExport(dir, 'DESIGN.md', 'dtcg', 'tokens.json', lib)
  assert.match(blocked.blocked!, /not committed/)
  assert.ok(JSON.parse(blocked.content).color.primary)
  await assert.rejects(planExport(dir, 'DESIGN.md', 'dtcg', '../out.json', lib), /inside this workspace/)
})

test('finds DESIGN.md at the root first, else the shallowest docs/ folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'designmd-find-'))
  assert.equal(await findDesign(dir), null)
  for (const d of ['node_modules/x/docs', 'packages/ui/docs', 'docs']) await mkdir(join(dir, d), { recursive: true })
  await writeFile(join(dir, 'node_modules/x/docs/DESIGN.md'), 'x')
  assert.equal(await findDesign(dir), null)
  await writeFile(join(dir, 'packages/ui/docs/DESIGN.md'), 'x')
  assert.equal(await findDesign(dir), 'packages/ui/docs/DESIGN.md')
  await writeFile(join(dir, 'docs/DESIGN.md'), 'x')
  assert.equal(await findDesign(dir), 'docs/DESIGN.md')
  await writeFile(join(dir, 'DESIGN.md'), 'x')
  assert.equal(await findDesign(dir), 'DESIGN.md')
})

test('the picker lists Markdown files, DESIGN.md first, without what Git ignores', async () => {
  const dir = await repo({ 'README.md': 'x', '.gitignore': 'gen/\n' })
  for (const d of ['docs', 'gen']) await mkdir(join(dir, d))
  await writeFile(join(dir, 'docs/DESIGN.md'), 'x')
  await writeFile(join(dir, 'docs/a.md'), 'x')
  await writeFile(join(dir, 'gen/b.md'), 'x')
  await writeFile(join(dir, 'notes.txt'), 'x')
  assert.deepEqual(await listMarkdown(dir), ['docs/DESIGN.md', 'README.md', 'docs/a.md'])
})

test('paths outside the workspace are refused', () => {
  assert.equal(inside('docs/DESIGN.md'), 'docs/DESIGN.md')
  assert.equal(inside('./DESIGN.md'), 'DESIGN.md')
  for (const bad of ['../x.md', '/etc/passwd', 'a/../../x', 'C:\\x.md', '  ']) assert.equal(inside(bad), null, bad)
})

test('the fix prompt fits terminal.sendText and points at the spec file', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ severity: 'warning' as const, rule: 'orphaned-tokens', path: `colors.c${i}`, message: `'c${i}' is defined but never referenced by any component.` }))
  const p = fixPrompt('DESIGN.md', '.orca/designmd/spec.md', many)
  assert.ok(p.length <= PROMPT_MAX, String(p.length))
  assert.match(p, /\.\.\.|…and \d+ more/)
  assert.match(p, /Read \.orca\/designmd\/spec\.md first/)
  assert.match(p, /Do not commit\.$/)
})

test('agent readiness and the line diff', () => {
  assert.equal(agentReady(['╭───╮', '│ > ']), true)
  assert.equal(agentReady(['Do you trust the files in this folder?', '❯ Yes']), false)
  assert.deepEqual(lineDiff('a\nb', 'a\nc'), { removed: ['b'], added: ['c'] })
})

test('the spec ships with the linter, for the agent to read', async () => {
  const { dir } = await load()
  assert.match(await readFile(join(dir, 'dist', 'spec.md'), 'utf8'), /DESIGN\.md/)
})
