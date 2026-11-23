// Turns @google/design.md's resolved model (Maps of typed values) into the plain JSON the panel draws.
import type { Changes, Color, Component, Dimension, Finding, TokenGroup, Tokens, Typography } from './protocol'

type Resolved = { type?: string; hex?: string; a?: number; luminance?: number; value?: number; unit?: string; [k: string]: unknown }
export type Model = {
  name?: string
  description?: string
  colors: Map<string, Resolved>
  typography: Map<string, Resolved>
  rounded: Map<string, Resolved>
  spacing: Map<string, Resolved>
  components: Map<string, { properties: Map<string, unknown>; unresolvedRefs: string[] }>
  unknownKeyValues?: Record<string, unknown>
}
export type LintReport = { designSystem: Model; findings: { severity: Finding['severity']; rule?: string; path?: string; message: string }[] }

const dim = (d: unknown) => {
  const r = d as Resolved | undefined
  return r?.type === 'dimension' ? `${r.value}${r.unit}` : typeof d === 'string' || typeof d === 'number' ? String(d) : null
}
// rem/em at the browser default of 16px, enough to draw a scale.
const px = (d: unknown) => {
  const r = d as Resolved | undefined
  if (r?.type !== 'dimension' || typeof r.value !== 'number') return null
  return r.unit === 'px' ? r.value : r.unit === 'rem' || r.unit === 'em' ? r.value * 16 : null
}
const text = (v: unknown): string => {
  const r = v as Resolved
  if (r && typeof r === 'object') {
    if (r.type === 'color') return String(r.hex)
    if (r.type === 'dimension') return `${r.value}${r.unit}`
    if (r.type === 'typography') return [r.fontFamily, dim(r.fontSize), r.fontWeight].filter(Boolean).join(' ')
    return JSON.stringify(v)
  }
  return String(v)
}

const typo = (name: string, t: Resolved): Typography => ({
  name,
  fontFamily: (t.fontFamily as string) ?? null,
  fontSize: dim(t.fontSize),
  fontWeight: (t.fontWeight as number) ?? null,
  lineHeight: dim(t.lineHeight),
  letterSpacing: dim(t.letterSpacing)
})

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
// Easing keywords and functions only: the value goes into an inline style.
const EASING = /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|cubic-bezier\(\s*-?[\d.]+\s*(,\s*-?[\d.]+\s*){3}\)|steps\(\s*\d+\s*(,\s*[a-z-]+\s*)?\))$/

export function tokensOf(m: Model): Tokens {
  const color = (v: unknown) => ((v as Resolved)?.type === 'color' ? (v as Resolved) : null)
  const components: Component[] = [...m.components].map(([name, c]) => {
    const p = c.properties
    const bg = color(p.get('backgroundColor'))
    const fg = color(p.get('textColor'))
    const t = p.get('typography') as Resolved | undefined
    return {
      name,
      props: Object.fromEntries([...p].map(([k, v]) => [k, text(v)])),
      background: bg ? String(bg.hex) : null,
      text: fg ? String(fg.hex) : null,
      radius: px(p.get('rounded')),
      padding: dim(p.get('padding')),
      typography: t?.type === 'typography' ? typo('', t) : null,
      contrast: bg && fg ? Math.round(contrast(bg.luminance ?? luminance(String(bg.hex)), fg.luminance ?? luminance(String(fg.hex))) * 100) / 100 : null,
      unresolved: c.unresolvedRefs
    }
  })
  const motion = m.unknownKeyValues?.motion
  return {
    name: m.name ?? null,
    description: m.description ?? null,
    colors: [...m.colors].map(([name, c]): Color => ({ name, hex: String(c.hex), alpha: c.a ?? 1, luminance: c.luminance ?? luminance(String(c.hex)) })),
    typography: [...m.typography].map(([name, t]) => typo(name, t)),
    rounded: [...m.rounded].map(([name, d]): Dimension => ({ name, value: dim(d) ?? '', px: px(d) })),
    spacing: [...m.spacing].map(([name, d]): Dimension => ({ name, value: dim(d) ?? '', px: px(d) })),
    components,
    motion:
      motion && typeof motion === 'object'
        ? Object.entries(motion).map(([name, v]) => {
            const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
            const ms = (x: unknown) => (typeof x === 'string' && /^\d+(\.\d+)?m?s$/.test(x.trim()) ? x.trim() : null)
            const ease = typeof o.timingFunction === 'string' && EASING.test(o.timingFunction.trim()) ? o.timingFunction.trim() : null
            return {
              name,
              text: v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k} ${x}`).join(' · ') : String(v),
              duration: ms(o.duration),
              easing: ease,
              delay: ms(o.delay)
            }
          })
        : []
  }
}

export const findingsOf = (r: LintReport): Finding[] =>
  r.findings.map((f) => ({ severity: f.severity, rule: f.rule ?? null, path: f.path ?? null, message: f.message }))

export const summaryOf = (f: Finding[]) => ({
  errors: f.filter((x) => x.severity === 'error').length,
  warnings: f.filter((x) => x.severity === 'warning').length,
  infos: f.filter((x) => x.severity === 'info').length
})

const GROUPS: TokenGroup[] = ['colors', 'typography', 'rounded', 'spacing', 'components']
const flat = (m: Model, g: TokenGroup) =>
  new Map([...(m[g] as Map<string, unknown>)].map(([k, v]) => [k, JSON.stringify(g === 'components' ? Object.fromEntries((v as { properties: Map<string, unknown> }).properties) : v)]))

/** What `design.md diff` reports, from the two lint reports: it compares the same resolved maps. */
export function changesOf(before: LintReport | null, after: LintReport): Changes {
  const empty: Model = { colors: new Map(), typography: new Map(), rounded: new Map(), spacing: new Map(), components: new Map() }
  const b = before?.designSystem ?? empty
  const a = after.designSystem
  const groups = GROUPS.map((group) => {
    const x = flat(b, group)
    const y = flat(a, group)
    return {
      group,
      added: [...y.keys()].filter((k) => !x.has(k)),
      removed: [...x.keys()].filter((k) => !y.has(k)),
      modified: [...y.keys()].filter((k) => x.has(k) && x.get(k) !== y.get(k))
    }
  })
  const sb = summaryOf(before ? findingsOf(before) : [])
  const sa = summaryOf(findingsOf(after))
  const delta = { errors: sa.errors - sb.errors, warnings: sa.warnings - sb.warnings }
  return {
    isNew: !before,
    groups,
    colors: groups[0].modified.map((name) => ({ name, before: String(b.colors.get(name)?.hex), after: String(a.colors.get(name)?.hex) })),
    delta,
    // A file new in this commit has nothing to regress from.
    regression: !!before && (delta.errors > 0 || delta.warnings > 0)
  }
}
