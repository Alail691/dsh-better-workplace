# dsh-better-workplace

> Per-session isolated workspace subdirectories for DeepSeek Harness (DSH).

Each DSH session gets its own subdirectory under the workplace root, with category subdirectories — no more cluttered root folders.

## Effect

```
workplace/                            # Before (messy)
├── script.py
├── output.csv
├── data.json
├── report.md
├── image.png
└── temp.log
```

```
workplace/                            # After (organized)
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
└── ...
```

## How It Works

Three mechanisms work together:

| Layer | Mechanism | Purpose |
|-------|-----------|---------|
| 1 | `session/created` event | Create session subdirectory + category dirs on new session |
| 2 | `systemPrompt.section()` | Tell the model where to put files |
| 3 | `tools.guard()` | **Hard intercept** — deny writes to root workplace |

The guard is the hard backstop. If the model ignores the prompt and tries `write(file_path="script.py")`, the guard denies the call and returns the correct session workspace path.

## Installation

```bash
# From GitHub
dsh plugin add Alail691/dsh-better-workplace

# From local path
dsh plugin add ./dsh-better-workplace

# From npm (when published)
dsh plugin add dsh-better-workplace
```

Then restart DSH or reload plugins.

## Configuration

Add to your profile's `cordis.patch.yml`:

```yaml
- id: better-workplace
  config:
    guardEnabled: true          # default: true  — enable tool guard
    categoryDirs:               # default: below — subdirectory categories
      - docs
      - src
      - data
      - assets
      - tmp
    namingStrategy: semantic    # default: 'semantic' — or 'timestamp'
    # workplaceRoot: /custom/path  # optional: override workplace root
```

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `guardEnabled` | `boolean` | `true` | Enable tool-level write interception. Set `false` for prompt-only mode. |
| `categoryDirs` | `string[]` | `['docs','src','data','assets','tmp']` | Subdirectory categories to create in each session workspace. |
| `namingStrategy` | `'semantic' \| 'timestamp'` | `'semantic'` | Directory naming: `semantic` extracts keywords from session title; `timestamp` always uses `YYYY-MM-DD-hash`. |
| `workplaceRoot` | `string` | auto-detected | Override the workplace root directory. |

## Directory Naming

### `semantic` strategy (default)

Extracts English keywords from the session title to produce a readable name:

- "Build a Python web scraper" → `python-web-scraper`
- "Clean up Excel spreadsheet data" → `excel-cleanup-spreadsheet`

When the title is Chinese-dominant or contains no English keywords, falls back to timestamp.

> **TODO**: Chinese pinyin transliteration. Currently Chinese-only titles degrade to timestamp naming. A future version may transliterate keywords to pinyin (e.g., "爬虫脚本" → `pachong-jiaoben`).

### `timestamp` strategy

Always uses `YYYY-MM-DD-<hash6>` format:

- `2026-11-28-a1b2c3`
- `2026-11-28-f4e5d6`

## Category Subdirectories

| Directory | Purpose |
|-----------|---------|
| `docs/` | Documentation, reports, markdown, text files |
| `src/` | Source code, scripts, executables |
| `data/` | Datasets, CSVs, JSON, data files |
| `assets/` | Images, media, static assets |
| `tmp/` | Temporary files, logs, scratch work |

## Known Limitations

1. **Session cwd is immutable.** DSH's `SessionHeader.cwd` is set at creation and cannot change mid-session. This plugin does not change the cwd — it uses soft isolation (prompt + guard) instead. Shell tools (`ops_bash`, `pwsh`) still run in the original cwd; the system prompt guides the model to `cd` into the session directory when needed.

2. **Chinese title → pinyin not implemented.** Chinese session titles produce timestamp-named directories. See TODO in `lib/dir-namer.js`.

3. **No cross-session file sharing.** Each session is fully isolated. To share files between sessions, copy them manually or use a shared directory outside the workplace root.

4. **Tool-level interception covers `write` and `edit` only.** Shell commands (`ops_bash`, `pwsh`) that write files via shell redirection or inline scripts are not intercepted at the argument level — only the prompt rules guide them.

5. **No persistent mapping.** The session→directory mapping is in-memory. After a DSH restart, restored sessions receive new directory assignments (same path as before since the timestamp is in the session header).

## Architecture

```
dsh-better-workplace/
├── index.js              # Main entry: apply(ctx, config)
├── lib/
│   ├── dir-namer.js      # Directory name generation (semantic / timestamp)
│   ├── path-utils.js     # Path extraction, validation, is-root checks
│   └── session-store.js  # In-memory SessionId → dirPath mapping
├── locale/
│   ├── en.json
│   └── zh.json
├── cordis.patch.yml      # Plugin registration patch
├── package.json          # DSH bundle declaration
├── icon.svg
└── README.md
```

### Flow

```
Session created
    │
    ▼
session/created event
    │  generateDirName(createdAt, strategy)
    │  → "2026-11-28-a1b2c3"
    │
    ▼
mkdir workspace/{dirName}/
mkdir workspace/{dirName}/docs/
mkdir workspace/{dirName}/src/
    ...
    │
    ▼
tools.guard() ──► write(file_path="root/output.txt")
    │                  │ checks: inside workplace root?
    │                  │         NOT inside any session dir?
    │                  ▼
    │               DENY → "Use your session workspace: workspace/2026-11-28-a1b2c3/"
    │
    ▼
systemPrompt.section()
    "ALWAYS use your session subdirectory..."
```

## Compatible DSH Versions

- DSH ≥ 0.9 (desktop profile)
- Tested with: `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-agents`

API signatures relied upon:
- `ctx.on('session/created', fn)` — Session passed directly to handler
- `ctx.systemPrompt.section({ name, order, text })` — global prompt section
- `ctx.tools.guard(fn)` — monotonic tool guard, runs before waterfall
- `ctx.sessions?.list()` — optional, for restored sessions

## License

MIT