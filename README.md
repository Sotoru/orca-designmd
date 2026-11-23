# DESIGN.md for Orca

A sidebar panel for [Orca](https://www.onorca.dev) that lints the focused workspace's
[DESIGN.md](https://github.com/google-labs-code/design.md) with Google's own linter and shows what
it describes.

- **Tokens**, the main view: color swatches with their `on-` color, type samples in their own
  font, spacing and corner scales, components drawn with their colors, radius and padding in a
  two-column grid with their WCAG contrast, and motion tokens you can play. A bar jumps to each
  group.
- **Problems**, folded at the top when there are errors or warnings: each finding with its token
  path and rule. "Fix" starts an agent on one finding, "Fix all" on every error and warning.
- **Changes**, folded at the top when tokens changed since the last commit (`HEAD`): added,
  removed and changed tokens, changed colors side by side, and a warning when the file has more
  findings than the committed one.
- **Export**, next to Open: Tailwind v4 (`@theme` CSS), Tailwind v3 (`theme.extend` JSON) or DTCG
  tokens, previewed as a diff before writing. It overwrites only files Git can restore.
- **No DESIGN.md yet**: one button starts an agent that writes it from the styles the project
  already uses, or pick an existing Markdown file of the workspace.
- **Status bar**: `✕ errors ⚠ warnings`, and `↑` when that is worse than the last commit.

It lints again by itself when the file changes on disk (an agent's edit included) and when you
switch workspace.

## Install

```sh
orca plugin install Sotoru/orca-designmd
```

Orca asks you to approve it first. It needs:

- **Its own Node.js process** (`trusted-worker`): to run the linter, read the file and talk to Git.
- **`workspace:read` / `workspace:write`**: to find the focused workspace and open the file.
- **`agent:launch`**, **`terminal:read`**, **`terminal:send`**: only for the agent buttons. Orca can
  drop a launch prompt before the agent is ready, so the plugin waits for the agent's input box
  and types the prompt itself.
- **`storage:own`**, **`settings:own`**: the last lint, the export target, the file path and which
  agent to start.

## Settings

- **DESIGN.md path**: relative to the workspace. Empty (the default) finds it: `DESIGN.md` at the
  root, else `docs/DESIGN.md` in any folder, the shallowest first (skipping `node_modules`,
  `dist`, `build` and dot-folders). The panel's "No DESIGN.md" screen has a picker of the
  workspace's Markdown files that sets it.
- **Agent**: which agent CLI the agent buttons start.

## How it runs the linter

The project's own `node_modules/@google/design.md` when there is one; otherwise
`@google/design.md@0.4.0`, which it installs once into `~/.cache/orca-designmd`. It calls the
linter as a library, so one parse gives the findings and the resolved tokens.

Agents get a short prompt and the format spec written to `.orca/designmd/spec.md` in the
workspace (with its own `.gitignore`), because a terminal prompt holds at most 4096 characters.

## Limits

- Local workspaces only.
- Panels have no network: a font not installed on this computer shows in Orca's own font.
- `motion` tokens show as text: the linter does not resolve them yet.
- Tailwind v4 export refuses grouped token names such as `light.surface`; the panel shows the
  linter's message.

## Develop

```sh
orca plugin dev watch . --json
orca plugin test . --json
orca plugin validate .
```

`node --experimental-strip-types preview/build.mjs preview/sample.md <dir>` draws the panel
outside Orca with a fake host and a real lint of `preview/sample.md`; serve `<dir>` and open
`index.html` to look at it in a browser.
