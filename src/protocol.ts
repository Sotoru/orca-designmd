// The panel <-> worker contract, declared once: src/panel.ts and src/worker.ts both read it.

export type Severity = 'error' | 'warning' | 'info'

/** One lint finding, as @google/design.md reports it. */
export type Finding = { severity: Severity; rule: string | null; path: string | null; message: string }

export type Color = { name: string; hex: string; alpha: number; luminance: number }
export type Typography = {
  name: string
  fontFamily: string | null
  fontSize: string | null
  fontWeight: number | null
  lineHeight: string | null
  letterSpacing: string | null
}
/** A rounded or spacing step; `px` is its size on screen when the unit allows (px, rem, em). */
export type Dimension = { name: string; value: string; px: number | null }
export type Component = {
  name: string
  /** Every property as the file resolves it, for the detail line. */
  props: Record<string, string>
  background: string | null
  text: string | null
  radius: number | null
  padding: string | null
  typography: Typography | null
  /** WCAG contrast of text on background, when both are colors. */
  contrast: number | null
  unresolved: string[]
}

export type Tokens = {
  name: string | null
  description: string | null
  colors: Color[]
  typography: Typography[]
  rounded: Dimension[]
  spacing: Dimension[]
  components: Component[]
  /** Not a schema key yet in the linter: shown as written, and played when duration and easing are valid CSS. */
  motion: { name: string; text: string; duration: string | null; easing: string | null; delay: string | null }[]
}

export type TokenGroup = 'colors' | 'typography' | 'rounded' | 'spacing' | 'components'

/** The DESIGN.md against its committed version (HEAD). */
export type Changes = {
  /** The file is not in HEAD: everything is new. */
  isNew: boolean
  groups: { group: TokenGroup; added: string[]; removed: string[]; modified: string[] }[]
  colors: { name: string; before: string; after: string }[]
  delta: { errors: number; warnings: number }
  regression: boolean
}

export type Summary = { errors: number; warnings: number; infos: number }

export type Report = {
  /** Workspace folder; null when none is focused. */
  root: string | null
  /** The design file, relative to the workspace. */
  file: string
  ranAt: number | null
  /** The file does not exist: the panel offers to create it. */
  missing: boolean
  findings: Finding[]
  summary: Summary
  tokens: Tokens | null
  changes: Changes | null
  /** The linter version, and whether it is the project's own or the plugin's copy. */
  linter: { version: string; source: 'project' | 'plugin' } | null
  error?: string
}

export type ExportFormat = 'css-tailwind' | 'json-tailwind' | 'dtcg'

export type ExportPlan = {
  format: ExportFormat
  path: string
  content: string
  /** Lines the export removes and adds, when the file exists. */
  removed: string[]
  added: string[]
  exists: boolean
  unchanged: boolean
  /** Why it cannot be written: Git could not restore the file. */
  blocked?: string
}

export type AgentStart = { started: boolean; focused: boolean; sent: boolean }

declare module 'orca' {
  interface PluginRequests {
    /** The last report for the focused workspace, linting first when there is none. */
    'designmd.last': { output: Report }
    'designmd.lint': { output: Report }
    'designmd.open': { output: { opened: boolean } }
    /** The workspace's Markdown files, DESIGN.md ones first, for the file picker. */
    'designmd.listFiles': { output: { files: string[] } }
    /** Saves the DESIGN.md path setting, refused outside the workspace, then lints that file. */
    'designmd.setFile': { input: { file: string }; output: Report }
    /** The format and path last exported to in this workspace, or the defaults. */
    'designmd.exportTarget': { output: { format: ExportFormat; path: string } }
    'designmd.planExport': { input: { format: ExportFormat; path: string }; output: ExportPlan }
    'designmd.applyExport': { input: { format: ExportFormat; path: string }; output: { written: string } }
    /** `findings` empty means every error and warning of the last report. */
    'designmd.fixWithAgent': { input: { findings: Finding[] }; output: AgentStart }
    'designmd.createWithAgent': { output: AgentStart }
  }
  interface PluginPanelEvents {
    'designmd.updated': Report
  }
}
