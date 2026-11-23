// The DESIGN.md panel: an HTML frame, because components panels cannot paint a token's own color or font.
import type { Changes, Component, Dimension, ExportFormat, ExportPlan, Finding, Report, Tokens } from './protocol'

type Child = Node | string | null | false | undefined
function el(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'style') Object.assign(node.style, v)
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v as EventListener)
    else if (k === 'class') node.className = String(v)
    else node.setAttribute(k, v === true ? '' : String(v))
  }
  // Text only, never HTML: token names and messages come from the file.
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c)
  return node
}

type View = 'tokens' | 'export'
const state = {
  report: null as Report | null,
  view: 'tokens' as View,
  open: { problems: false, changes: false },
  busy: '' as string,
  notice: null as { tone: 'danger' | 'info'; text: string } | null,
  exportFormat: 'css-tailwind' as ExportFormat,
  exportPath: '',
  filter: '',
  files: null as string[] | null,
  plan: null as ExportPlan | null
}
const EXPORT_PATH: Record<ExportFormat, string> = { 'css-tailwind': 'design-tokens.css', 'json-tailwind': 'tailwind.theme.json', dtcg: 'tokens.json' }
const FORMATS: [ExportFormat, string][] = [
  ['css-tailwind', 'Tailwind v4 (CSS @theme)'],
  ['json-tailwind', 'Tailwind v3 (theme.extend JSON)'],
  ['dtcg', 'W3C Design Tokens (DTCG)']
]

const root = document.getElementById('root')!

async function act<T>(label: string, run: () => Promise<T>): Promise<T | undefined> {
  state.busy = label
  state.notice = null
  draw()
  try {
    return await run()
  } catch (e) {
    state.notice = { tone: 'danger', text: (e as Error).message }
  } finally {
    state.busy = ''
    draw()
  }
}

const agentNotice = (r: { focused: boolean; sent: boolean }) => {
  state.notice = r.sent
    ? { tone: 'info', text: r.focused ? 'The agent has the task.' : 'The agent has the task, in a new terminal tab.' }
    : { tone: 'danger', text: 'The agent started but was not ready for the prompt in time; type it in its tab.' }
}
const fix = (findings: Finding[]) => act('agent', async () => agentNotice(await orca.plugin.request('designmd.fixWithAgent', { findings })))

function header(r: Report): HTMLElement {
  const ready = !r.missing && !r.error && !!r.root
  return el(
    'header',
    {},
    el(
      'div',
      { class: 'head' },
      el('span', { class: 'title', title: r.root ? `${r.root}/${r.file}` : '' }, r.tokens?.name ?? r.file),
      ready && el('button', { onclick: () => act('open', () => orca.plugin.request('designmd.open')), title: `Open ${r.file}` }, 'Open'),
      ready &&
        el(
          'button',
          { 'aria-pressed': String(state.view === 'export'), class: state.view === 'export' ? 'on' : '', onclick: () => ((state.view = state.view === 'export' ? 'tokens' : 'export'), (state.plan = null), draw()) },
          'Export'
        ),
      el('button', { onclick: () => act('lint', () => orca.plugin.request('designmd.lint')), disabled: !!state.busy, 'aria-label': 'Lint again' }, state.busy === 'lint' ? 'Linting…' : 'Lint')
    )
  )
}

/** A folded strip at the top; shown only when it has something to say. */
function strip(id: 'problems' | 'changes', tone: string, summary: Child[], ...children: Child[]): HTMLElement {
  const d = el('details', { class: `strip ${tone}` }, el('summary', {}, ...summary), el('div', { class: 'strip-body' }, ...children)) as HTMLDetailsElement
  d.open = state.open[id]
  d.addEventListener('toggle', () => (state.open[id] = d.open))
  return d
}

function problems(r: Report): HTMLElement | null {
  const { errors, warnings, infos } = r.summary
  if (!errors && !warnings) return null
  const groups = (['error', 'warning', 'info'] as const).map((sev) => r.findings.filter((f) => f.severity === sev))
  const names = { error: 'Errors', warning: 'Warnings', info: 'Notes' }
  return strip(
    'problems',
    errors ? 'danger' : 'warning',
    [
      el('span', { class: 'grow' }, [errors && `✕ ${errors} ${errors === 1 ? 'error' : 'errors'}`, warnings && `⚠ ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`].filter(Boolean).join('  ')),
      el('span', { class: 'muted' }, infos ? `${infos} notes` : '')
    ],
    el('div', { class: 'row' }, el('button', { class: 'primary', onclick: () => fix([]), disabled: !!state.busy }, `Fix all ${errors + warnings} with agent`)),
    ...groups.map((list, i) => {
      const sev = (['error', 'warning', 'info'] as const)[i]
      if (!list.length) return null
      return el(
        'div',
        {},
        el('h4', {}, `${names[sev]} · ${list.length}`),
        ...list.map((f) =>
          el(
            'div',
            { class: 'finding' },
            el('span', { class: `sev ${sev}`, 'aria-label': sev }, sev === 'error' ? '✕' : sev === 'warning' ? '⚠' : 'i'),
            el('div', {}, f.message, (f.path || f.rule) && el('span', { class: 'where mono' }, [f.path, f.rule].filter(Boolean).join(' · '))),
            sev !== 'info' && el('button', { onclick: () => fix([f]), disabled: !!state.busy, title: 'Fix with agent' }, 'Fix')
          )
        )
      )
    })
  )
}

const css = (hex: string) => (/^#[0-9a-f]{3,8}$/i.test(hex) ? hex : 'transparent')
// Font names go into CSS as one quoted family; anything that could break out of it is dropped.
const family = (f: string | null) => (f ? `"${f.replace(/["\\;{}<>]/g, '')}", var(--orca-font-sans)` : undefined)
const length = (v: string | null) => (v && /^-?[\d.]+(px|rem|em|%)?$/.test(v) ? v : undefined)

function section(id: string, title: string, count: number, ...children: Child[]): HTMLElement {
  return el('section', { id: `t-${id}`, class: 'tok' }, el('h3', {}, el('span', {}, title), el('span', { class: 'count' }, String(count))), ...children)
}

function colors(t: Tokens): HTMLElement {
  const byName = new Map(t.colors.map((c) => [c.name, c]))
  // `on-x` is the text color for `x`: show it on its swatch, as Material pairs them.
  const ink = (name: string, lum: number) => byName.get(name.replace(/(^|\.)([^.]+)$/, '$1on-$2'))?.hex ?? (lum > 0.4 ? '#000000' : '#ffffff')
  const groups = new Map<string, typeof t.colors>()
  for (const c of t.colors) {
    const g = c.name.includes('.') ? c.name.slice(0, c.name.lastIndexOf('.')) : ''
    groups.set(g, [...(groups.get(g) ?? []), c])
  }
  return section(
    'colors',
    'Colors',
    t.colors.length,
    ...[...groups].map(([g, list]) =>
      el(
        'div',
        { class: 'group' },
        g && el('div', { class: 'group-name mono' }, g),
        el(
          'div',
          { class: 'swatches' },
          ...list.map((c) => {
            const short = g ? c.name.slice(g.length + 1) : c.name
            return el(
              'div',
              { class: 'swatch', title: `${c.name} ${c.hex}` },
              el('div', { class: 'chip' }, el('span', { style: { background: css(c.hex), color: css(ink(c.name, c.luminance)) } }, 'Aa')),
              el('div', { class: 'label' }, el('div', { class: 'name' }, short), el('div', { class: 'mono muted' }, c.hex.toUpperCase()))
            )
          })
        )
      )
    )
  )
}

function typography(t: Tokens): HTMLElement {
  return section(
    'type',
    'Typography',
    t.typography.length,
    el('div', { class: 'hint muted' }, 'Fonts not installed on this computer show in Orca’s own.'),
    el(
      'div',
      { class: 'types' },
      ...t.typography.map((s) => {
        const style = { fontFamily: family(s.fontFamily), fontWeight: s.fontWeight ? String(s.fontWeight) : undefined, letterSpacing: length(s.letterSpacing) }
        return el(
          'div',
          { class: 'type' },
          el('div', { class: 'aa', style }, 'Aa'),
          el(
            'div',
            { class: 'grow' },
            el('div', { class: 'row-between' }, el('span', { class: 'name' }, s.name), el('span', { class: 'mono muted' }, [s.fontSize, s.fontWeight, s.lineHeight && `/ ${s.lineHeight}`].filter(Boolean).join(' · '))),
            el('div', { class: 'sample', style: { ...style, fontSize: length(s.fontSize), lineHeight: length(s.lineHeight) } }, 'The quick brown fox jumps over the lazy dog'),
            s.fontFamily && el('div', { class: 'muted family' }, s.fontFamily)
          )
        )
      })
    )
  )
}

function spacing(items: Dimension[]): HTMLElement | null {
  if (!items.length) return null
  const max = Math.max(...items.map((d) => d.px ?? 0), 1)
  return section(
    'spacing',
    'Spacing',
    items.length,
    el(
      'div',
      { class: 'scale-list' },
      ...items.map((d) =>
        el(
          'div',
          { class: 'scale' },
          el('span', { class: 'name', title: d.name }, d.name),
          el('div', { class: 'track' }, el('div', { class: 'bar', style: { width: d.px === null ? '0' : `${Math.max((d.px / max) * 100, 3)}%` } })),
          el('span', { class: 'value mono muted' }, d.value)
        )
      )
    )
  )
}

function rounded(items: Dimension[]): HTMLElement | null {
  if (!items.length) return null
  return section(
    'rounded',
    'Rounded',
    items.length,
    el(
      'div',
      { class: 'radii' },
      ...items.map((d) =>
        el(
          'div',
          { class: 'radius', title: `${d.name} ${d.value}` },
          el('div', { class: 'shape', style: { borderRadius: d.px === null ? '0' : `${Math.min(d.px, 24)}px` } }),
          el('div', { class: 'name' }, d.name),
          el('div', { class: 'mono muted' }, d.value)
        )
      )
    )
  )
}

const COLOR_PROPS = new Set(['backgroundColor', 'textColor'])
function component(c: Component): HTMLElement {
  const t = c.typography
  const preview = el(
    'div',
    {
      class: `preview${c.background ? '' : ' bare'}`,
      style: {
        background: c.background ? css(c.background) : undefined,
        color: c.text ? css(c.text) : undefined,
        borderRadius: c.radius === null ? undefined : `${Math.min(c.radius, 999)}px`,
        padding: c.padding && /^[\d.]+(px|rem|em)$/.test(c.padding) ? c.padding : '8px 12px',
        fontFamily: family(t?.fontFamily ?? null),
        fontWeight: t?.fontWeight ? String(t.fontWeight) : undefined,
        fontSize: length(t?.fontSize ?? null),
        letterSpacing: length(t?.letterSpacing ?? null)
      }
    },
    c.name.replace(/[-_]/g, ' ')
  )
  const ratio = c.contrast
  return el(
    'div',
    { class: 'component' },
    el(
      'div',
      { class: 'stage' },
      ratio !== null && el('span', { class: `pill ${ratio >= 4.5 ? 'ok' : 'error'}`, title: `WCAG contrast of text on background: ${ratio.toFixed(2)}:1; AA needs 4.5:1` }, `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1 ${ratio >= 4.5 ? 'AA' : '✕'}`),
      preview
    ),
    el(
      'div',
      { class: 'body' },
      el('span', { class: 'name mono', title: c.name }, c.name),
      c.unresolved.length > 0 && el('div', { class: 'warn' }, `Unresolved: ${c.unresolved.join(', ')}`),
      el(
        'div',
        { class: 'props' },
        ...Object.entries(c.props).map(([k, v]) =>
          el('span', { class: 'prop', title: `${k}: ${v}` }, COLOR_PROPS.has(k) && el('i', { style: { background: css(v) } }), el('span', { class: 'muted' }, k.replace(/Color$/, '')), ' ', el('span', { class: 'mono' }, v))
        )
      )
    )
  )
}

function motion(t: Tokens): HTMLElement | null {
  if (!t.motion.length) return null
  return section(
    'motion',
    'Motion',
    t.motion.length,
    el('div', { class: 'hint muted' }, 'Hover a row to play it.'),
    ...t.motion.map((m) =>
      el(
        'div',
        { class: 'motion', tabindex: '0' },
        el('div', { class: 'row-between' }, el('span', { class: 'name' }, m.name), el('span', { class: 'mono muted' }, [m.duration, m.easing, m.delay && `+${m.delay}`].filter(Boolean).join(' · ') || m.text)),
        m.duration && el('div', { class: 'lane' }, el('span', { class: 'dot', style: { animationDuration: m.duration, animationTimingFunction: m.easing ?? 'ease', animationDelay: m.delay ?? '0s' } }))
      )
    )
  )
}

function tokens(t: Tokens | null): HTMLElement[] {
  if (!t) return []
  const parts: [string, string, number][] = [
    ['colors', 'Colors', t.colors.length],
    ['type', 'Type', t.typography.length],
    ['spacing', 'Spacing', t.spacing.length],
    ['rounded', 'Rounded', t.rounded.length],
    ['components', 'Components', t.components.length],
    ['motion', 'Motion', t.motion.length]
  ]
  const present = parts.filter(([, , n]) => n)
  if (!present.length) return [el('div', { class: 'empty' }, 'No tokens yet.')]
  const out: Child[] = [
    t.description && el('p', { class: 'lede' }, t.description),
    present.length > 1 &&
      el(
        'nav',
        { class: 'jump', 'aria-label': 'Token groups' },
        ...present.map(([id, label, n]) => el('button', { onclick: () => document.getElementById(`t-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, label, el('span', { class: 'count' }, String(n))))
      ),
    t.colors.length > 0 && colors(t),
    t.typography.length > 0 && typography(t),
    spacing(t.spacing),
    rounded(t.rounded),
    t.components.length > 0 && section('components', 'Components', t.components.length, el('div', { class: 'components' }, ...t.components.map(component))),
    motion(t)
  ]
  return out.filter((x): x is HTMLElement => x instanceof HTMLElement)
}

function changes(c: Changes | null): HTMLElement | null {
  if (!c) return null
  const total = c.groups.reduce((n, g) => n + g.added.length + g.removed.length + g.modified.length, 0)
  if (!total && !c.regression) return null
  const sign = (n: number) => `${n >= 0 ? '+' : ''}${n}`
  const before = new Map(c.colors.map((x) => [x.name, x]))
  return strip(
    'changes',
    c.regression ? 'danger' : 'neutral',
    [
      el('span', { class: 'grow' }, c.isNew ? `New file · ${total} tokens` : `${total} ${total === 1 ? 'token' : 'tokens'} changed since HEAD`),
      c.regression && el('span', { class: 'pill error', title: 'More errors or warnings than in the last commit' }, '↑ worse')
    ],
    !c.isNew && el('div', { class: c.regression ? 'warn' : 'muted' }, `Findings against HEAD: ${sign(c.delta.errors)} errors, ${sign(c.delta.warnings)} warnings.`),
    ...c.groups
      .filter((g) => g.added.length + g.removed.length + g.modified.length)
      .map((g) =>
        el(
          'div',
          {},
          el('h4', {}, g.group),
          ...([
            ['added', '+', g.added],
            ['removed', '−', g.removed],
            ['modified', '~', g.modified]
          ] as const).flatMap(([kind, mark, names]) =>
            names.map((n) => {
              const col = g.group === 'colors' && kind === 'modified' ? before.get(n) : undefined
              return el(
                'div',
                { class: 'change' },
                el('span', { class: `mark ${kind}`, 'aria-label': kind }, mark),
                el(
                  'span',
                  { class: 'mono' },
                  col && el('span', { class: 'pair', title: `${col.before} → ${col.after}` }, el('span', { style: { background: css(col.before) } }), el('span', { style: { background: css(col.after) } })),
                  n,
                  col && el('span', { class: 'muted' }, ` ${col.before} → ${col.after}`)
                )
              )
            })
          )
        )
      )
  )
}

function exporter(): HTMLElement[] {
  const p = state.plan
  const preview = () => act('plan', async () => (state.plan = await orca.plugin.request('designmd.planExport', { format: state.exportFormat, path: state.exportPath })))
  const write = () =>
    act('write', async () => {
      const { written } = await orca.plugin.request('designmd.applyExport', { format: state.exportFormat, path: state.exportPath })
      state.plan = null
      state.notice = { tone: 'info', text: `Wrote ${written}.` }
    })
  return [
    el(
      'section',
      { class: 'stack' },
      el('h3', {}, 'Export tokens', el('button', { onclick: () => ((state.view = 'tokens'), (state.plan = null), draw()) }, 'Back to tokens')),
      el(
        'label',
        { class: 'stack' },
        el('span', { class: 'muted' }, 'Format'),
        el(
          'select',
          {
            onchange: (e: Event) => {
              const next = (e.target as HTMLSelectElement).value as ExportFormat
              // Follow the format's default name unless the person typed their own.
              if (state.exportPath === EXPORT_PATH[state.exportFormat]) state.exportPath = EXPORT_PATH[next]
              state.exportFormat = next
              state.plan = null
              draw()
            }
          },
          ...FORMATS.map(([v, label]) => {
            const o = el('option', { value: v }, label) as HTMLOptionElement
            o.selected = v === state.exportFormat
            return o
          })
        )
      ),
      el(
        'label',
        { class: 'stack' },
        el('span', { class: 'muted' }, 'File, in this workspace'),
        el('input', {
          class: 'mono',
          value: state.exportPath,
          spellcheck: 'false',
          oninput: (e: Event) => ((state.exportPath = (e.target as HTMLInputElement).value), (state.plan = null))
        })
      ),
      el('div', { class: 'row' }, el('button', { onclick: preview, disabled: !!state.busy || !state.exportPath.trim() }, 'Preview'))
    ),
    p &&
      el(
        'section',
        { class: 'stack' },
        el('h3', {}, p.exists ? (p.unchanged ? `${p.path} · up to date` : `${p.path} · changes`) : `${p.path} · new file`),
        !p.unchanged &&
          el(
            'pre',
            { class: 'diff' },
            ...p.removed.map((l) => el('div', { class: 'del' }, `- ${l}`)),
            ...p.added.map((l) => el('div', { class: 'add' }, `+ ${l}`))
          ),
        p.blocked && el('div', { class: 'callout danger' }, p.blocked),
        !p.unchanged && !p.blocked && el('div', { class: 'row' }, el('button', { class: 'primary', onclick: write, disabled: !!state.busy }, p.exists ? `Overwrite ${p.path}` : `Write ${p.path}`))
      )
  ].filter((x): x is HTMLElement => !!x)
}

function body(r: Report): HTMLElement[] {
  if (r.error) return [el('div', { class: 'callout danger' }, r.error)]
  if (r.missing) {
    const use = (file: string) =>
      act('path', async () => {
        state.report = await orca.plugin.request('designmd.setFile', { file })
        state.files = null
        state.filter = ''
      })
    return [
      el(
        'div',
        { class: 'empty' },
        el('strong', {}, 'No DESIGN.md in this workspace'),
        el('div', { class: 'muted' }, r.file === 'DESIGN.md' ? 'Looked at the root and in every docs/ folder.' : `Looked for ${r.file}.`),
        r.file !== 'DESIGN.md' && el('button', { onclick: () => use(''), disabled: !!state.busy }, 'Search the root and docs/ again'),
        el('div', { class: 'muted' }, 'A DESIGN.md tells coding agents your colors, type, spacing and components. An agent can write one from the styles this project already uses.'),
        el('button', { class: 'primary', onclick: () => act('agent', async () => agentNotice(await orca.plugin.request('designmd.createWithAgent'))), disabled: !!state.busy }, 'Create DESIGN.md with agent')
      ),
      picker(use)
    ]
  }
  if (state.view === 'export') return exporter()
  return [problems(r), changes(r.changes), ...tokens(r.tokens)].filter((x): x is HTMLElement => !!x)
}

function picker(use: (file: string) => unknown): HTMLElement {
  if (!state.files) {
    state.files = []
    void orca.plugin.request('designmd.listFiles').then(
      ({ files }) => ((state.files = files), draw()),
      () => ((state.files = []), draw())
    )
  }
  const files = state.files
  const list = el('div', { class: 'picker', role: 'listbox', 'aria-label': 'Markdown files in this workspace' })
  // Filters in place: a redraw would move the caret out of the search box.
  const fill = (q: string) => {
    const shown = files.filter((f) => f.toLowerCase().includes(q.toLowerCase())).slice(0, 200)
    list.replaceChildren(
      ...(shown.length
        ? shown.map((f) =>
            el('button', { role: 'option', class: 'mono', title: f, onclick: () => use(f), disabled: !!state.busy }, el('span', {}, dirnameOf(f)), basenameOf(f))
          )
        : [el('div', { class: 'muted', style: { padding: '6px' } }, files.length ? 'No file matches.' : 'No Markdown files found.')])
    )
  }
  fill(state.filter)
  return el(
    'section',
    { class: 'stack' },
    el('h3', {}, 'Or pick the file', state.busy === 'path' && el('span', { class: 'muted' }, 'Linting…')),
    el('input', {
      type: 'search',
      class: 'mono',
      'aria-label': 'Filter files',
      placeholder: 'Filter .md files',
      value: state.filter,
      spellcheck: 'false',
      oninput: (e: Event) => fill((state.filter = (e.target as HTMLInputElement).value))
    }),
    list
  )
}
const dirnameOf = (f: string) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '')
const basenameOf = (f: string) => f.slice(f.lastIndexOf('/') + 1)

function draw() {
  const r = state.report
  if (!r) {
    root.replaceChildren(el('div', { class: 'empty muted', role: 'status' }, 'Linting…'))
    return
  }
  const focus = document.activeElement as HTMLElement | null
  const focusKey = focus?.getAttribute('aria-label') ?? focus?.textContent ?? null
  root.replaceChildren(
    header(r),
    el(
      'main',
      {},
      state.notice && el('div', { class: `callout ${state.notice.tone === 'danger' ? 'danger' : ''}`, role: state.notice.tone === 'danger' ? 'alert' : 'status' }, state.notice.text),
      ...body(r)
    ),
    r.linter ? el('footer', { class: 'muted' }, `@google/design.md ${r.linter.version}${r.linter.source === 'project' ? ' · from this project' : ''}`) : ''
  )
  // Redraws replace the DOM: put keyboard focus back on the same control.
  if (focusKey && focus !== document.body) {
    const again = [...root.querySelectorAll<HTMLElement>('button,select,input')].find((n) => (n.getAttribute('aria-label') ?? n.textContent) === focusKey)
    again?.focus()
  }
  // The token jump bar sticks just under the header, whose height follows its content.
  const head = root.querySelector('header')
  if (head) document.documentElement.style.setProperty('--header-h', `${head.offsetHeight}px`)
}

orca.plugin.on('designmd.updated', (r) => {
  state.report = r
  state.plan = null
  // Files may have come or gone; the picker asks again next time it shows.
  state.files = null
  draw()
})

async function start() {
  draw()
  try {
    const [r, t] = await Promise.all([orca.plugin.request('designmd.last'), orca.plugin.request('designmd.exportTarget').catch(() => null)])
    state.report = r
    if (t) ((state.exportFormat = t.format), (state.exportPath = t.path))
  } catch (e) {
    state.notice = { tone: 'danger', text: (e as Error).message }
  }
  state.exportPath ||= EXPORT_PATH[state.exportFormat]
  draw()
}
void start()
