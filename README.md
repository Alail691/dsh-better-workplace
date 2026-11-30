# dsh-better-workplace

> Per-session isolated workspace subdirectories for DeepSeek Harness (DSH).
> Every chat gets its own organized folder — no more cluttered workplace root.

## Problem

DSH agents dump every generated file into the workplace root directory, creating a flat, unmanageable mess:

```
workplace/                     # Before
├── script.py
├── output.csv
├── data.json
├── report.md
├── image.png
├── temp.log
├── test.py
├── result.txt
└── ... (dozens more)
```

## Solution

This plugin gives each session its own subdirectory with categorized folders:

```
workplace/                     # After
├── 2026-11-28-python-scraper/
│   ├── docs/
│   ├── src/
│   ├── data/
│   ├── assets/
│   └── tmp/
├── 2026-11-28-excel-cleanup/
│   ├── docs/
│   ├── src/
│   └── data/
└── .dsh-better-workplace.json  # Session→directory mapping
```

## How It Works

Two enforcement layers plus one information layer:

| Layer | Mechanism | What it catches |
|-------|-----------|-----------------|
| 1 | `tools.guard()` | Every `write` / `edit` / `ops_write_file` / `apply_patch` call whose target lands on the bare workspace root or inside a sibling session's directory |
| 2 | `systemPrompt.context()` | Not enforcement — it tells *this* agent, on every assembly, exactly which directory is its own and which category folder each kind of file belongs in |

The guard resolves relative paths against the workplace root (the session's
`cwd`), not against the DSH process cwd, and normalizes Windows drive-letter
casing and separators before comparing. Shell commands are not parsed: path
literals inside `ops_bash` / `pwsh` strings are out of reach at this layer, and
this DSH build exposes no veto hook on the filesystem itself.

## Installation

```bash
# From GitHub
dsh plugin add Alail691/dsh-better-workplace

# From local path  
dsh plugin add ./dsh-better-workplace
```

Then restart DSH or reload plugins. New sessions will automatically get workspace subdirectories.

## Configuration

Add to your profile's `cordis.patch.yml`:

```yaml
- id: better-workplace
  config:
    guardEnabled: true          # Enable tool-layer + filesystem interception
    namingStrategy: semantic    # 'semantic' or 'timestamp'
    categoryDirs:               # Subdirectory categories
      - docs
      - src
      - data
      - assets
      - tmp
    # workplaceRoot: /custom/path  # Optional: override workplace root
```

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `guardEnabled` | `boolean` | `true` | Enable all guard layers (tool guard + fs intent). Set `false` for prompt-only mode. |
| `categoryDirs` | `string[]` | `['docs','src','data','assets','tmp']` | Subdirectory categories inside each session workspace. |
| `namingStrategy` | `'semantic' \| 'timestamp'` | `'semantic'` | `semantic`: extract English keywords from session title; `timestamp`: `YYYY-MM-DD-hash` format. |
| `workplaceRoot` | `string` | auto-detected | Override the workplace root. Leave empty for auto-detection. |

## Directory Naming

### `semantic` strategy (default)

Extracts English keywords from the session title. Falls back to timestamp when no English keywords are found.

- "Build a Python web scraper" → `python-web-scraper`
- "Clean up Excel spreadsheet data" → `excel-spreadsheet-data`

### `timestamp` strategy

Always uses `YYYY-MM-DD-hash6` format:

- `2026-11-28-a1b2c3`

> **TODO**: Chinese pinyin transliteration. Currently Chinese-only titles degrade to timestamp naming. A future version may transliterate keywords to pinyin.

## Category Subdirectories

| Directory | Purpose |
|-----------|---------|
| `docs/` | Documentation, reports, markdown, text files |
| `src/` | Source code, scripts, executables |
| `data/` | Datasets, CSVs, JSON, data files |
| `assets/` | Images, media, static assets |
| `tmp/` | Temporary files, logs, scratch work |

## Architecture

```
dsh-better-workplace/
├── index.js              # Entry: name, inject, apply(ctx, config)
├── lib/
│   ├── dir-namer.js      # Chinese-aware semantic slug + timestamp fallback
│   ├── path-utils.js     # Path extraction, resolution, containment checks
│   └── session-store.js  # Persistent SessionId → dirPath mapping (sidecar)
├── test/
│   └── harness.mjs       # 26 assertions, no DSH needed: node test/harness.mjs
├── locale/
│   ├── en.json           # Plugin metadata (title, description)
│   └── zh.json           # Chinese metadata
├── cordis.patch.yml      # Plugin registration with default config
├── package.json          # DSH bundle declaration
├── icon.svg              # Plugin icon
└── README.md
```

### Flow

```
Session created
    │
    ▼
session/created → generateDirName() → "2026-11-30-a3f19c" (timestamp fallback)
    │
    ▼
mkdir workplace/2026-11-30-a3f19c/{docs,src,data,assets,tmp}/
    │
    ▼
first user message → session/event(user/message) → rename to semantic slug
    │  "帮我用 python 写个网页爬虫" → "python-web-scraper-scrape"
    │
    ▼
every prompt assembly → systemPrompt.context() names THIS session's directory
    │
    ▼
Model writes file → tools.guard() checks the resolved target
    │  write(file_path="output.txt")   → workplace/output.txt      → DENY
    │  write(file_path="src/main.py")  → workplace/<own>/src/...   → ALLOW
    │  write(file_path="my-repo/x.md") → workplace/my-repo/x.md    → ALLOW
    │  write(file_path="<other-session>/x.md")                     → DENY
```

Shell redirection is **not** intercepted: this DSH build offers no veto hook on
the filesystem layer (`fs/write-intent` carries an optimistic-concurrency
version, not a decision), so the prompt rules cover `echo x > file` instead.

## Known Limitations

1. **Session cwd is immutable.** DSH's `SessionHeader.cwd` is set at creation and cannot change. This plugin does NOT change cwd — it uses soft isolation (prompt + guards). Shell tools (`ops_bash`, `pwsh`) still default to the workplace root; the prompt rules guide the model to `cd` into the session directory.

2. **Chinese title → pinyin not implemented.** Chinese-only session titles produce timestamp-named directories. See TODO in `lib/dir-namer.js`.

3. **No cross-session file sharing.** Sessions cannot write into each other's directories. Pre-existing directories in the root (a checkout, a notes folder) stay writable — only the shallow root surface and sibling session directories are policed.

4. **`.dsh-better-workplace.json` sidecar file.** The session→directory mapping persists in this file. It is stored in the workplace root (the one file the plugin is allowed to write there). Deleting it loses the mapping for restored sessions; they then get a fresh directory.

5. **Only the root surface is policed.** Writes are blocked when they land directly in the workplace root (`workplace/output.csv`) or inside another session's directory. Anything nested deeper in a pre-existing project folder passes through, so keeping a repo in the workspace keeps working. Writes outside the workplace root are never touched.

6. **Shell redirection is unchecked.** `echo x > file`, `python script.py --out out.csv` and similar paths are invisible to the tool guard. The injected prompt rules ask the model to `cd` into its session directory first; that is the only defence at this layer.

## DSH API Signatures Used

All of these were verified against the running desktop build (`app.asar` sources
plus `cordis_inspect_query`), not inferred from older docs.

| API | Signature |
|-----|-----------|
| `session/created` | `(this: Scoped<Session>, session: Session): void` |
| `session/event` | `(this: Scoped<Session>, session: Session, event: SessionEvent): void` |
| `agent/created` | `({ agent, source, signal? }): void \| Promise<void>` |
| `session/disposed` | `(this: Scoped<Session>, session: Session): void` |
| `systemPrompt.context()` | `context({ name, order, text: string \| ((ac: AssembleContext) => string), required? }): () => void` |
| `tools.guard()` | `guard(fn: (execution: Readonly<ToolExecution>) => string \| { reason, info? } \| undefined): () => void` |
| `ctx.get(name)` | optional service lookup (`workingDirectory`) |
| `ctx.effect()` | `effect(() => () => void): Disposable<Promise<void>>` |

Two details worth keeping in mind when extending this plugin:

- `AssembleContext` is built by `assembleContextFor(agent)` as `{ agent, scope: agent }`, so a context provider reads the live `Agent` — and therefore the `SessionId` — from `ac.agent`. That is how the prompt names the right directory per session.
- `SessionHeader` has **no `title` field** in this build (`{ version, id, createdAt, cwd?, parentSession?, isSeeded, origin?, delegationDepth?, agentPreset? }`), so the directory name comes from the first user message, never from a session title.

## Compatible DSH Versions

- DSH desktop ≥ 0.9 (verified on the `deepseek-v4.1-flash-1017` desktop build)
- No `@deepseek-ai/*` runtime imports: the plugin only uses the injected
  `tools` and `systemPrompt` services plus `ctx.get('workingDirectory')`.
- `engines.node >= 22` (ESM, `import.meta.dirname`)

## License

MIT