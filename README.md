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

Every conversation gets one folder named after the second it started
(`YYYYMMDDHHmmss`), and everything that conversation produces goes inside it,
sorted by kind:

```
workplace/                          # After
├── 20261130145430/                 # conversation started 14:54:30
│   ├── docs/                       # reports, notes, plans
│   ├── src/                        # code, scripts
│   ├── data/                       # CSV, JSON, datasets
│   ├── assets/                     # images, media
│   └── tmp/                        # scratch, logs
├── 20261130150712/
│   ├── docs/
│   └── src/
└── .dsh-better-workplace.json      # SessionId → folder mapping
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
    guardEnabled: true          # reject writes into the workplace root
    namingStrategy: datetime    # datetime | semantic | timestamp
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
| `guardEnabled` | `boolean` | `true` | Reject file writes that land in the workplace root or in another session's directory. Set `false` for prompt-only mode. |
| `categoryDirs` | `string[]` | `['docs','src','data','assets','tmp']` | Subdirectory categories inside each session workspace. |
| `namingStrategy` | `'datetime' \| 'semantic' \| 'timestamp'` | `'datetime'` | `datetime`: `YYYYMMDDHHmmss` at session start; `semantic`: slug from the first user message; `timestamp`: `YYYY-MM-DD-hash6`. |
| `namingScript` | `'auto' \| 'zh' \| 'en'` | `'auto'` | Alphabet allowed in a `semantic` name. |
| `allowRootFiles` | `string[]` | `[]` | Filenames still allowed at the root, e.g. `[README.md]`. Dotfiles and the sidecar are always allowed. |
| `locale` | `'zh' \| 'en'` | `'zh'` | Language of the injected prompt text. |
| `workplaceRoot` | `string` | auto-detected | Override the workplace root. Leave empty for auto-detection. |
| `verbose` | `boolean` | `false` | Log directory renames. |

## Directory Naming

### `datetime` strategy (default)

The folder is named after the **moment the conversation started**, to the
second: `YYYYMMDDHHmmss`, local time.

- session started 2026-11-30 14:54:30 → `20261130145430/`

Properties:

- stable for the whole session — nothing is renamed later, so paths you saw
  earlier keep working;
- no slug, no transliteration, no path fragment, no random hash;
- sorts chronologically in any file manager;
- if two conversations start inside the same second (a script opening several
  sessions), the second gets `-2`, the third `-3`, and so on.

### `semantic` strategy

Opt-in. Builds a readable slug from the first user message and renames the
timestamp folder once that message arrives.

- "Build a Python web scraper for product data" → `build-python-scraper-product`
- 中文消息优先取中文关键词（`namingScript: zh`），英文消息取英文词

### `timestamp` strategy

`YYYY-MM-DD-hash6`, stable, e.g. `2026-11-28-a1b2c3`.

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
│   ├── dir-namer.js      # datetime (default), semantic slug, timestamp hash
│   ├── path-utils.js     # Path extraction, resolution, containment checks
│   └── session-store.js  # Persistent SessionId → dirPath mapping (sidecar)
├── test/
│   └── harness.mjs       # 32 assertions, no DSH needed: node test/harness.mjs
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
session/created → generateDirName() → "20261130145430" (datetime = start time)
    │
    ▼
mkdir workplace/20261130145430/{docs,src,data,assets,tmp}/
    │
    ▼
(namingStrategy: semantic only) first user message → rename once to a slug
    │  "帮我用 python 写个网页爬虫" → "python-web-scraper"
    │  datetime directories are final and never renamed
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

2. **A directory name is fixed at creation.** With the default `datetime`
   strategy the folder is the second the conversation started; nothing renames
   it later, so a path you saw at any point still works. `semantic` mode is the
   only one that renames, and only once, when the first message arrives.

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