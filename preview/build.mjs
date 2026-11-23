// Draws the panel outside Orca with a fake `orca` and a real lint report, for headless screenshots.
// Usage: node preview/build.mjs <DESIGN.md> <out-dir>; then open <out-dir>/index.html.
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const [, , design, out] = process.argv
const lib = await import(join(homedir(), '.cache/orca-designmd/0.4.0/node_modules/@google/design.md/dist/linter/index.js'))
const { tokensOf, findingsOf, summaryOf, changesOf } = await import(join(here, '..', 'src', 'tokens.ts'))
const text = await readFile(design, 'utf8')
const r = lib.lint(text)
const findings = findingsOf(r)
// A pretend HEAD with an older primary and one color fewer, so the Changes strip has something to show.
const head = process.env.CHANGES === '0' ? r : lib.lint(text.replace('"#1A1C1E"', '"#2B2D30"').replace(/ {2}scrim: .*\n/, ''))
const report = { root: '/demo', file: 'DESIGN.md', ranAt: 1, missing: false, findings, summary: summaryOf(findings), tokens: tokensOf(r.designSystem), changes: changesOf(head, r), linter: { version: '0.4.0', source: 'plugin' } }
await mkdir(out, { recursive: true })
execFileSync('npx', ['-y', 'esbuild', join(here, '..', 'src', 'panel.ts'), '--bundle', '--format=esm', `--outfile=${join(out, 'panel.js')}`], { stdio: 'inherit' })
await copyFile(join(here, '..', 'src', 'panel.css'), join(out, 'panel.css'))
const open = process.env.OPEN ?? ''
await writeFile(
  join(out, 'index.html'),
  `<!doctype html><html class="${process.env.THEME ?? 'dark'}"><head><meta charset="utf-8"><link rel="stylesheet" href="panel.css"><style>
html.dark{--orca-background:#18181b;--orca-foreground:#e4e4e7;--orca-card:#1f1f23;--orca-muted:#27272a;--orca-muted-foreground:#a1a1aa;--orca-border:#2e2e33;--orca-input:#3f3f46;--orca-primary:#e4e4e7;--orca-primary-foreground:#18181b;--orca-secondary:#27272a;--orca-secondary-foreground:#e4e4e7;--orca-accent:#3f3f46;--orca-accent-foreground:#fafafa;--orca-destructive:#f87171;--orca-ring:#71717a;--orca-radius:8px}
html.light{--orca-background:#fff;--orca-foreground:#18181b;--orca-card:#fafafa;--orca-muted:#f4f4f5;--orca-muted-foreground:#71717a;--orca-border:#e4e4e7;--orca-input:#d4d4d8;--orca-primary:#18181b;--orca-primary-foreground:#fafafa;--orca-secondary:#f4f4f5;--orca-secondary-foreground:#18181b;--orca-accent:#e4e4e7;--orca-accent-foreground:#18181b;--orca-destructive:#dc2626;--orca-ring:#a1a1aa;--orca-radius:8px}
</style></head><body><div id="root"></div><script>
const report = ${JSON.stringify(report)};
window.orca = { on(){}, plugin: { on(){}, request: async (n) => n === 'designmd.last' ? report : n === 'designmd.exportTarget' ? { format: 'css-tailwind', path: 'design-tokens.css' } : {} } };
addEventListener('load', () => setTimeout(() => { const o = ${JSON.stringify(open)}; if (o === 'export') [...document.querySelectorAll('button')].find(b => b.textContent === 'Export')?.click(); else if (o) document.querySelectorAll('details').forEach(d => d.open = true) }, 50));
</script><script type="module" src="panel.js"></script></body></html>`
)
