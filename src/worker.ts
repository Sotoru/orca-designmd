import { execFile } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AgentStart, ExportFormat, ExportPlan, Finding, Report } from './protocol'
import { changesOf, findingsOf, summaryOf, tokensOf, type LintReport, type Model } from './tokens'

// The version this plugin's reading of the model was written against.
export const LINTER = '@google/design.md@0.4.0'
const CACHE = join(homedir(), '.cache', 'orca-designmd', '0.4.0')
// terminal.sendText takes at most 4096 characters.
export const PROMPT_MAX = 4000

export type Runner = (cmd: string, args: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr: string }>
const nodeRunner: Runner = (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 3 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: err && !stderr ? err.message : String(stderr) })
    })
  })

type Handler = { execute(m: Model): { success: boolean; data?: unknown; error?: { message: string } } }
export type Linter = {
  lint(text: string): LintReport
  TailwindV4EmitterHandler: new () => Handler
  TailwindEmitterHandler: new () => Handler
  DtcgEmitterHandler: new () => Handler
  serializeTailwindV4(theme: unknown): string
}
export type Loaded = { lib: Linter; version: string; source: 'project' | 'plugin'; dir: string }

async function importFrom(dir: string, source: Loaded['source']): Promise<Loaded> {
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const entry = pkg.exports?.['./linter']?.import ?? './dist/linter/index.js'
  return { lib: (await import(pathToFileURL(join(dir, entry)).href)) as Linter, version: pkg.version, source, dir }
}

/** The project's own @google/design.md when it has one; else the pinned copy, installed once. */
export async function loadLinter(root: string, run: Runner = nodeRunner, cache = CACHE): Promise<Loaded> {
  const own = join(root, 'node_modules', '@google', 'design.md')
  if (await exists(join(own, 'package.json'))) return importFrom(own, 'project')
  const copy = join(cache, 'node_modules', '@google', 'design.md')
  if (!(await exists(join(copy, 'package.json')))) {
    await mkdir(cache, { recursive: true })
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const { code, stderr } = await run(npm, ['install', '--prefix', cache, LINTER, '--no-audit', '--no-fund', '--loglevel=error'], cache)
    if (code !== 0) throw new Error(`Could not install ${LINTER} (npm exit ${code})${stderr ? `: ${stderr.trim().split('\n').slice(-2).join(' ')}` : ''}`)
  }
  return importFrom(copy, 'plugin')
}

const exists = (p: string) => access(p).then(() => true, () => false)

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor'])

/** DESIGN.md at the root, else the shallowest `docs/DESIGN.md` in any folder; null when none. */
export async function findDesign(root: string, maxDepth = 6): Promise<string | null> {
  if (await exists(join(root, 'DESIGN.md'))) return 'DESIGN.md'
  let level = ['']
  for (let depth = 0; depth < maxDepth && level.length; depth++) {
    const next: string[] = []
    for (const dir of level) {
      const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue
        const rel = dir ? `${dir}/${e.name}` : e.name
        if (e.name === 'docs' && (await exists(join(root, rel, 'DESIGN.md')))) return `${rel}/DESIGN.md`
        next.push(rel)
      }
    }
    level = next
  }
  return null
}

/** Every Markdown file of the workspace, DESIGN.md ones first: Git's list when there is one, so ignored folders stay out. */
export async function listMarkdown(root: string, run: Runner = nodeRunner, max = 2000): Promise<string[]> {
  const git = await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md', '*.MD'], root)
  let files: string[]
  if (git.code === 0) files = [...new Set(git.stdout.split('\0').filter(Boolean))]
  else {
    files = []
    const walk = async (dir: string, depth: number) => {
      if (depth > 8 || files.length >= max) return
      for (const e of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
        const rel = dir ? `${dir}/${e.name}` : e.name
        if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)) await walk(rel, depth + 1)
        else if (e.isFile() && /\.md$/i.test(e.name)) files.push(rel)
      }
    }
    await walk('', 0)
  }
  const design = (f: string) => (basename(f) === 'DESIGN.md' ? 0 : 1)
  return files.sort((a, b) => design(a) - design(b) || a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, max)
}

/** A path inside the workspace, or null: settings and panel input are not trusted to stay in it. */
export function inside(file: string): string | null {
  if (!file.trim()) return null
  const n = normalize(file.trim()).replace(/\\/g, '/')
  return n === '.' || n.startsWith('/') || /^[a-z]:/i.test(n) || n.split('/').includes('..') ? null : n
}

/** The file as committed in HEAD; null when it is not there, undefined when there is no Git history. */
async function committed(root: string, file: string, run: Runner): Promise<string | null | undefined> {
  if ((await run('git', ['rev-parse', '--verify', '-q', 'HEAD'], root)).code !== 0) return undefined
  const shown = await run('git', ['show', `HEAD:${file}`], root)
  return shown.code === 0 ? shown.stdout : null
}

export async function lintWorkspace(root: string, file: string, load: () => Promise<Loaded>, run: Runner = nodeRunner, now = Date.now): Promise<Report> {
  const base: Report = { root, file, ranAt: now(), missing: false, findings: [], summary: { errors: 0, warnings: 0, infos: 0 }, tokens: null, changes: null, linter: null }
  let text: string
  try {
    text = await readFile(join(root, file), 'utf8')
  } catch {
    return { ...base, missing: true }
  }
  let linter: Loaded
  try {
    linter = await load()
  } catch (e) {
    return { ...base, error: (e as Error).message }
  }
  const info = { version: linter.version, source: linter.source }
  let after: LintReport
  try {
    after = linter.lib.lint(text)
  } catch (e) {
    return { ...base, linter: info, error: `The linter could not read ${file}: ${(e as Error).message}` }
  }
  const findings = findingsOf(after)
  const head = await committed(root, file, run)
  let changes = null
  if (head !== undefined) {
    try {
      changes = changesOf(head === null ? null : linter.lib.lint(head), after)
    } catch {
      // The committed version does not parse: compare against nothing rather than fail the lint.
      changes = changesOf(null, after)
    }
  }
  return { ...base, findings, summary: summaryOf(findings), tokens: tokensOf(after.designSystem), changes, linter: info }
}

export const EXPORT_PATH: Record<ExportFormat, string> = { 'css-tailwind': 'design-tokens.css', 'json-tailwind': 'tailwind.theme.json', dtcg: 'tokens.json' }

export function exportText(lib: Linter, text: string, format: ExportFormat): string {
  const model = lib.lint(text).designSystem
  const handler = format === 'css-tailwind' ? new lib.TailwindV4EmitterHandler() : format === 'json-tailwind' ? new lib.TailwindEmitterHandler() : new lib.DtcgEmitterHandler()
  const out = handler.execute(model)
  if (!out.success) throw Object.assign(new Error(out.error?.message ?? 'The export failed.'), { code: 'action_failed' })
  return format === 'css-tailwind' ? lib.serializeTailwindV4((out.data as { theme: unknown }).theme) : `${JSON.stringify(out.data, null, 2)}\n`
}

/** Why Git could not restore `file` if the export overwrote it; null when it can. */
async function unsafe(root: string, file: string, run: Runner): Promise<string | null> {
  if ((await run('git', ['ls-files', '--error-unmatch', '--', file], root)).code !== 0) return `${file} is not committed to Git, so overwriting it could not be undone. Commit it, or pick another path.`
  const status = await run('git', ['status', '--porcelain', '--', file], root)
  if (status.code !== 0) return `Git could not check ${file}.`
  return status.stdout.trim() ? `Commit or stash your changes to ${file} first.` : null
}

/** Lines only in `a`, and lines only in `b`: enough to see what an export changes. */
export function lineDiff(a: string, b: string) {
  const x = a.split('\n')
  const y = b.split('\n')
  return { removed: x.filter((l) => !y.includes(l)), added: y.filter((l) => !x.includes(l)) }
}

export async function planExport(root: string, file: string, format: ExportFormat, target: string, lib: Linter, run: Runner = nodeRunner): Promise<ExportPlan> {
  const path = inside(target)
  if (!path) throw Object.assign(new Error(`Not a path inside this workspace: ${target}`), { code: 'invalid_params' })
  const content = exportText(lib, await readFile(join(root, file), 'utf8'), format)
  const old = await readFile(join(root, path), 'utf8').catch(() => null)
  if (old === null) return { format, path, content, removed: [], added: content.split('\n'), exists: false, unchanged: false }
  const plan = { format, path, content, ...lineDiff(old, content), exists: true, unchanged: old === content }
  const blocked = plan.unchanged ? null : await unsafe(root, path, run)
  return blocked ? { ...plan, blocked } : plan
}

const list = (findings: Finding[]) => findings.map((f) => `- [${f.severity}${f.rule ? ` ${f.rule}` : ''}]${f.path ? ` ${f.path}:` : ''} ${f.message}`)

const RULES = (file: string, spec: string) =>
  [
    `Read ${spec} first: it is the DESIGN.md format specification and its lint rules.`,
    `Change only ${file}. After each change run \`npx -y ${LINTER} lint ${file}\` and keep going until it reports 0 errors and no warnings you can fix.`,
    'Do not commit.'
  ].join('\n')

export function fixPrompt(file: string, spec: string, findings: Finding[]): string {
  const head = `Fix these findings of the DESIGN.md linter in ${file}:`
  const tail = `\n\n${RULES(file, spec)}`
  const lines = list(findings)
  let body = ''
  for (const [i, l] of lines.entries()) {
    const rest = lines.length - i - 1
    const more = rest ? `\n…and ${rest} more: run the linter to see them.` : ''
    if (head.length + body.length + l.length + 1 + more.length + tail.length > PROMPT_MAX) {
      body += `\n…and ${lines.length - i} more: run the linter to see them.`
      break
    }
    body += `\n${l}`
  }
  return head + body + tail
}

export const createPrompt = (file: string, spec: string) =>
  [
    `Create ${file} for this project, in the DESIGN.md format.`,
    'Take the tokens from what the code already uses: the Tailwind config, CSS custom properties, theme files and component styles. Do not invent values the code does not use.',
    'Write the prose sections only from what the code shows: name the colors, type and components it uses and how. Leave out a section you have nothing true to say about.',
    RULES(file, spec)
  ].join('\n\n')

/**
 * Whether an agent's TUI is waiting for input. Each draws a prompt glyph at the start of its input
 * box (`❯` Claude Code, `›` Codex, `>` others) once it has loaded; a trust or login screen does not.
 */
export function agentReady(lines: string[]): boolean {
  const text = lines.join('\n')
  if (/trust (this|the) (folder|files)|do you trust|log ?in to|sign in to|select (a )?login/i.test(text)) return false
  return lines.some((l) => /^\s*[│|]?\s*[❯›>](\s|$)/.test(l))
}

type Wait = (ms: number) => Promise<void>
const pause: Wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** Orca's agent.launch can drop a prompt sent before the agent is ready, so the worker types it. */
export async function deliverPrompt(
  read: () => Promise<string[]>,
  send: (text: string) => Promise<boolean>,
  prompt: string,
  { timeoutMs = 60_000, everyMs = 500, wait = pause }: { timeoutMs?: number; everyMs?: number; wait?: Wait } = {}
): Promise<boolean> {
  for (let waited = 0; waited <= timeoutMs; waited += everyMs) {
    if (agentReady(await read().catch(() => [] as string[]))) return send(prompt)
    await wait(everyMs)
  }
  return false
}

export const statusOf = (r: Report) => {
  if (r.error) return { text: 'DESIGN.md', tone: 'neutral' as const, tooltip: r.error }
  if (r.missing) return { text: 'DESIGN.md —', tone: 'neutral' as const, tooltip: `No ${r.file} in this workspace. Open the DESIGN.md panel to create one.` }
  const { errors, warnings } = r.summary
  const up = r.changes?.regression ? ' ↑' : ''
  return {
    text: `DESIGN.md ✕${errors} ⚠${warnings}${up}`,
    tone: errors ? ('danger' as const) : warnings ? ('warning' as const) : ('success' as const),
    tooltip: `${r.file}: ${errors} errors, ${warnings} warnings, ${r.summary.infos} notes${up ? `. More than in the last commit (${r.changes!.delta.errors >= 0 ? '+' : ''}${r.changes!.delta.errors} errors, ${r.changes!.delta.warnings >= 0 ? '+' : ''}${r.changes!.delta.warnings} warnings)` : ''}. Press to lint again.`
  }
}

const fail = (message: string, code = 'unavailable') => Object.assign(new Error(message), { code })

export default function activate(orca: OrcaWorkerApi): void {
  const loaded = new Map<string, Promise<Loaded>>()
  const linterFor = (root: string) => {
    let p = loaded.get(root)
    if (!p) {
      p = loadLinter(root)
      // A failed install is tried again on the next lint, not remembered.
      p.catch(() => loaded.delete(root))
      loaded.set(root, p)
    }
    return p
  }

  async function focused(): Promise<{ id: string; root: string; file: string }> {
    const ctx = await orca.host.call('workspace.readContext')
    if (!ctx?.workspaceId) throw fail('No workspace is focused.')
    const { workspaces } = await orca.host.call('workspace.list')
    const ws = workspaces.find((w) => w.id === ctx.workspaceId)
    if (!ws) throw fail('No workspace is focused.')
    // shortcut: reads files on the Orca host, so SSH and remote workspaces are not linted; go over terminal.create for them.
    if (ws.hostId && ws.hostId !== 'local') throw fail('This workspace is on another host: DESIGN.md lints local workspaces only.')
    const setting = String((await orca.settings.get('designFile')) ?? '').trim()
    // Empty, or the old default, means search: the root first, then docs/ folders.
    if (!setting || setting === 'DESIGN.md') return { id: ws.id, root: ws.path, file: (await findDesign(ws.path)) ?? 'DESIGN.md' }
    const file = inside(setting)
    if (!file) throw fail(`The DESIGN.md path setting must be inside the workspace: ${setting}`, 'invalid_params')
    return { id: ws.id, root: ws.path, file }
  }

  let watcher: FSWatcher | null = null
  let watched = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  function follow(root: string, file: string) {
    const key = `${root}\0${file}`
    if (key === watched) return
    watcher?.close()
    watched = key
    const names = new Set(['DESIGN.md', basename(file)])
    try {
      // The whole workspace: a DESIGN.md can appear in any docs/ folder, and editors save by renaming.
      watcher = watch(root, { recursive: true }, (_, name) => {
        if (!name || !names.has(basename(name.toString())) || name.toString().split(/[\\/]/).includes('node_modules')) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => void lint().catch(() => {}), 300)
      })
    } catch {
      watcher = null
    }
  }

  const none = (error: string): Report => ({ root: null, file: 'DESIGN.md', ranAt: null, missing: false, findings: [], summary: { errors: 0, warnings: 0, infos: 0 }, tokens: null, changes: null, linter: null, error })

  let running: Promise<Report> | null = null
  async function lint(): Promise<Report> {
    let ws
    try {
      ws = await focused()
    } catch (e) {
      const r = none((e as Error).message)
      orca.panels.post('designmd.updated', r)
      await orca.host.call('statusBar.update', { id: 'designmd', visible: true, ...statusOf(r) }).catch(() => {})
      return r
    }
    follow(ws.root, ws.file)
    running ??= lintWorkspace(ws.root, ws.file, () => linterFor(ws.root)).finally(() => (running = null))
    const r = await running
    await orca.storage.set(`last:${ws.root}`, r)
    orca.panels.post('designmd.updated', r)
    await orca.host.call('statusBar.update', { id: 'designmd', visible: true, ...statusOf(r) }).catch(() => {})
    return r
  }

  /** Writes the spec beside the workspace's other Orca files, ignored by Git, for an agent to read. */
  async function writeSpec(root: string): Promise<string> {
    const { dir } = await linterFor(root)
    const spec = await readFile(join(dir, 'dist', 'spec.md'), 'utf8')
    const folder = join(root, '.orca', 'designmd')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '.gitignore'), '*\n')
    await writeFile(join(folder, 'spec.md'), spec)
    return '.orca/designmd/spec.md'
  }

  async function startAgent(workspaceId: string, prompt: string): Promise<AgentStart> {
    const agent = String((await orca.settings.get('agent')) ?? 'claude')
    const { terminalId } = await orca.host.call('agent.launch', { workspaceId, agent })
    const { focused: shown } = await orca.host.call('terminal.focus', { terminalId }).catch(() => ({ focused: false }))
    const sent = await deliverPrompt(
      async () => (await orca.host.call('terminal.read', { terminalId, maxLines: 60 })).lines,
      async (text) => (await orca.host.call('terminal.sendText', { terminalId, text, enter: true })).accepted,
      prompt.slice(0, PROMPT_MAX)
    )
    return { started: true, focused: shown, sent }
  }

  const targetKey = (root: string) => `export:${root}`
  async function target(root: string): Promise<{ format: ExportFormat; path: string }> {
    return ((await orca.storage.get(targetKey(root))) as { format: ExportFormat; path: string } | null) ?? { format: 'css-tailwind', path: EXPORT_PATH['css-tailwind'] }
  }
  async function write(format: ExportFormat, path: string): Promise<{ written: string }> {
    const ws = await focused()
    const { lib } = await linterFor(ws.root)
    // Checked again here: the file may have changed since the preview.
    const plan = await planExport(ws.root, ws.file, format, path, lib)
    if (plan.blocked) throw fail(plan.blocked, 'conflict')
    await mkdir(dirname(join(ws.root, plan.path)), { recursive: true })
    await writeFile(join(ws.root, plan.path), plan.content)
    await orca.storage.set(targetKey(ws.root), { format, path: plan.path })
    return { written: plan.path }
  }

  orca.panels.handle('designmd.last', async () => {
    try {
      const ws = await focused()
      follow(ws.root, ws.file)
      return ((await orca.storage.get(`last:${ws.root}`)) as Report | null) ?? (await lint())
    } catch (e) {
      return none((e as Error).message)
    }
  })
  orca.panels.handle('designmd.lint', () => lint())
  orca.panels.handle('designmd.listFiles', async () => ({ files: await listMarkdown((await focused()).root) }))
  orca.panels.handle('designmd.setFile', async ({ file }) => {
    // Empty goes back to searching the root and docs/ folders.
    const path = file.trim() ? inside(file) : ''
    if (path === null) throw fail(`Not a path inside this workspace: ${file}`, 'invalid_params')
    await orca.settings.set('designFile', path)
    return lint()
  })
  orca.panels.handle('designmd.open', async () => {
    const ws = await focused()
    await orca.host.call('editor.open', { workspaceId: ws.id, path: ws.file })
    return { opened: true }
  })
  orca.panels.handle('designmd.exportTarget', async () => target((await focused()).root))
  orca.panels.handle('designmd.planExport', async ({ format, path }) => {
    const ws = await focused()
    return planExport(ws.root, ws.file, format, path, (await linterFor(ws.root)).lib)
  })
  orca.panels.handle('designmd.applyExport', ({ format, path }) => write(format, path))
  orca.panels.handle('designmd.fixWithAgent', async ({ findings }) => {
    const ws = await focused()
    const pick = findings.length ? findings : (await lint()).findings.filter((f) => f.severity !== 'info')
    if (!pick.length) throw fail('Nothing to fix: the linter reports no errors or warnings.', 'invalid_params')
    return startAgent(ws.id, fixPrompt(ws.file, await writeSpec(ws.root), pick))
  })
  orca.panels.handle('designmd.createWithAgent', async () => {
    const ws = await focused()
    if (await exists(join(ws.root, ws.file))) throw fail(`${ws.file} already exists.`, 'conflict')
    return startAgent(ws.id, createPrompt(ws.file, await writeSpec(ws.root)))
  })

  orca.events.on('workspace.changed', () => void lint().catch(() => {}))
  orca.commands.register('designmd.lint', async () => {
    const r = await lint()
    return r.error ?? statusOf(r).tooltip
  })
  orca.commands.register('designmd.export', async () => {
    const ws = await focused()
    const t = await target(ws.root)
    const { written } = await write(t.format, t.path)
    return `Exported ${ws.file} to ${written}.`
  })
  void lint().catch(() => {})
}

export function deactivate() {}
