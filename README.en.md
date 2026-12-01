# dsh-better-workplace

> Per-session isolated workspace subdirectories for DeepSeek Harness (DSH).
> Every chat gets its own organized folder — no more cluttered workplace root.

**[简体中文](README.md) | English**

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)
[![release](https://img.shields.io/github/v/release/Alail691/dsh-better-workplace)](https://github.com/Alail691/dsh-better-workplace/releases)
[![npm](https://img.shields.io/npm/v/dsh-better-workplace.svg)](https://www.npmjs.com/package/dsh-better-workplace)

![Workspace layout: a cluttered root before, one timestamped folder per conversation after](assets/en/overview.png)

> **This is soft isolation, not a sandbox.** The plugin persuades the model at the prompt and the tool-argument level, which stops accidents; redirections inside `ops_bash` / `pwsh`, `git`, and any command that never passes through a write tool go straight past it. The real boundary is the DSH file policy (for example `workspace-write`). See [SECURITY.md](SECURITY.md).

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

Every conversation gets one folder named after the second its first message
arrived (`YYYYMMDDHHmmss`), and everything that conversation produces goes
inside it, sorted by kind:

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

Opening a new conversation does **not** create anything: the folder appears with
the first message, so a window you opened by mistake and closed leaves nothing
behind — no stray folder, and no later conversation inheriting its timestamp.

Hovering that conversation in the sidebar then shows the same instant in a
readable form — `2026-11-30 14:54:30` instead of the card's usual "3 分钟前" —
so the card and the folder always agree.

![Sidebar session card: the relative distance replaced by an absolute instant](assets/en/hover-card.png)

## How It Works

Three parts: two enforce, one informs — and the browser half makes the folder
name legible in the one place you look for a conversation's age.

| Layer | Mechanism | What it catches |
|-------|-----------|-----------------|
| 1 | `tools.guard()` | Every `write` / `edit` / `ops_write_file` / `apply_patch` call whose target lands on the bare workspace root or inside a sibling session's directory |
| 2 | `systemPrompt.context()` | Not enforcement — it tells *this* agent, on every assembly, exactly which directory is its own and which category folder each kind of file belongs in |
| 3 | Browser half (`lib/client.js`) | The sidebar's session hover card: the folder's `YYYYMMDDHHmmss` instant is rendered as `YYYY-MM-DD HH:mm:ss`, replacing the relative distance the card normally shows |

A folder lives exactly as long as a conversation does. `session/created` and
`agent/created` only *park* a session: it is remembered as pending and told the
folder is not there yet. The first `user/message` allocates it, and that
event's own `time` — not `header.createdAt` — names it, so a window left open
for an hour is not named an hour in the past. A pending session that goes away
allocates nothing at all. If a sidecar row still points at the empty shell of a
draft (an abandoned window, a DSH restart mid-draft), it is recycled on
adoption, on disposal, or at the next assembly: a folder holding only empty
category directories is deleted, while a folder with any real file in it is
never touched.

![Folder lifecycle](assets/en/lifecycle.png)

The guard resolves relative paths against the workplace root (the session's
`cwd`), not against the DSH process cwd, and normalizes Windows drive-letter
casing and separators before comparing. Shell commands are not parsed: path
literals inside `ops_bash` / `pwsh` strings are out of reach at this layer, and
this DSH build exposes no veto hook on the filesystem itself.

The hover card's own stamp is a relative distance ("3 分钟前") built from the
client's session summary, which carries no creation time. The absolute instant
therefore travels from the host: `/better-workplace/api/sessions` publishes
`sessionId → { name, at }`, where `name` is the folder's own name — never the absolute path — and `at` is the session's `header.createdAt`, and
the browser half renders `at` as `YYYY-MM-DD HH:mm:ss`. The folder name alone is
not enough — a `semantic` directory carries no digits at all — so the instant is
published alongside it instead of being re-parsed from it. Three sources feed
`at`, in order: the sidecar row, `header.createdAt` read at assembly, and DSH's
own `session_projcache` for a row that predates the field. The card's relative
line is hidden for session cards only — the Workspace card has no session folder
and keeps its wording.

A conversation you have not written in yet has no folder, and DSH reports its
`updatedAt` as `Math.max(header.createdAt, lastPromptAt ?? 0)` — for a blank
session that is the moment the window was *first* opened, because DSH hands the
same blank session back until a prompt is sent. Printing it would date a
conversation opened today in the past, so a blank session is stamped with the
moment the card is read, which is also the instant its folder will be named
after once the first message lands.

## Installation

This is a standard DSH plugin bundle (its `package.json` declares `dsh.bundle.patch`), and it is published on npm. Pick whichever route suits you.

### 1. From the DSH panel (least work)

1. Open the plugin panel in the sidebar and pick **Add plugin**
2. Enter the package name:

   ```
   dsh-better-workplace
   ```

3. Confirm, and DSH installs the bundle into the current profile and enables it.

If this profile cannot install npm packages (see "Make sure the profile can install anything at all" below), paste the GitHub address instead — the result is the same:

```
github:Alail691/dsh-better-workplace
```

### 2. From the command line

The name after `--profile` must be **the profile your app actually boots**. The desktop build boots `desktop`; `web`, `tui` and `headless` are command-line template names. A name that does not exist yet is **created** (`dsh plugin --profile <name>` initialises it on first use), so the plugin lands in that fresh profile and the window you are looking at never sees it — the usual reason an install "does nothing".

```bash
# what profiles does this machine have?
ls ~/.dsh/profiles

# install into the profile the desktop build actually boots
dsh plugin --profile desktop add dsh-better-workplace
```

> If `dsh` is not on your PATH, call the launcher by its full path: `<app>\resources\runtime\cli\bin\dsh.cmd`. `dsh --version` succeeding means it is reachable.

Everything after `add` is handed straight to pnpm, so these all work:

```bash
# pin a version
dsh plugin --profile desktop add dsh-better-workplace@1.4.5

# straight from the repository
dsh plugin --profile desktop add github:Alail691/dsh-better-workplace

# from the tarball attached to a release (no git needed; `latest/download/` still wants the exact file name, so this pins one version)
dsh plugin --profile desktop add https://github.com/Alail691/dsh-better-workplace/releases/download/v1.4.5/dsh-better-workplace-1.4.5.tgz

# from a local checkout
dsh plugin --profile desktop add /path/to/dsh-better-workplace
```

### 3. Mount the checkout by hand (fully offline)

```bash
git clone https://github.com/Alail691/dsh-better-workplace.git
```

Point the profile's `node_modules` at it — no copy needed:

```powershell
# Windows
cmd /c mklink /J "%USERPROFILE%\.dsh\profiles\web\node_modules\dsh-better-workplace" "path\to\dsh-better-workplace"
```

```bash
# macOS / Linux
ln -s /path/to/dsh-better-workplace ~/.dsh/profiles/desktop/node_modules/dsh-better-workplace
```

Then name the package in the profile's `package.json`:

```jsonc
{
  "dsh": {
    "profile": {
      "bundles": [
        // …the other bundles
        "dsh-better-workplace"
      ]
    }
  }
}
```

Every [release](https://github.com/Alail691/dsh-better-workplace/releases) ships three files, so the download can be checked before it is installed:

| File | Purpose |
| --- | --- |
| `dsh-better-workplace-<version>.tgz` | the npm artifact, installable by pnpm or `dsh plugin add` |
| `dsh-better-workplace-<version>.zip` | the source archive, for reading or diffing |
| `SHA256SUMS` | SHA-256 of both files above |

```bash
sha256sum -c SHA256SUMS     # expect OK for both files
```

### Make sure the profile can install anything at all

When a profile pins a version that no longer exists on the registry, pnpm fails during resolution and no plugin can be installed. The usual culprit:

```
ERR_PNPM_NO_MATCHING_VERSION  No matching version found for dsh-purge@^1.2.1
(that package now publishes 0.0.0-stage only)
```

Repair or drop that dependency first, then install this plugin.

### Uninstalling

```bash
dsh plugin --profile desktop remove dsh-better-workplace
```

pnpm removes the package but never touches the bundle list: open the profile's `package.json` and delete the `"dsh-better-workplace"` line from `dsh.profile.bundles`, then restart DSH. Folders already created for past conversations, and `.dsh-better-workplace.json`, are left alone.

### After installing

Restart DSH (or let it hot-reload). Open a **new** conversation: its directory appears when the first message arrives, named after that moment. Existing conversations are untouched — their directory was fixed when it was created.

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

Category folders are created **on demand**: a folder appears the first time
something is written into it. A conversation that only produces code has only
`src/`; unused categories leave no empty folder behind.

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
├── index.js              # Host entry: name, inject, apply(ctx, config)
├── lib/
│   ├── dir-namer.js      # datetime (default), semantic slug, timestamp hash
│   ├── path-utils.js     # Path extraction, resolution, containment checks
│   ├── session-store.js  # Persistent SessionId → dirPath mapping (sidecar)
│   └── client.js         # Browser half: session hover card stamp (web bundle)
├── test/
│   ├── harness.mjs       # 87 assertions, no DSH needed: node test/harness.mjs
│   └── client.mjs        # 46 assertions on the bundle, no browser: node test/client.mjs
├── locale/
│   ├── en.json           # Plugin metadata (title, description)
│   └── zh.json           # Chinese metadata
├── assets/
│   ├── zh/               # Chinese illustrations (README.md)
│   ├── en/               # English illustrations (this file)
│   ├── render.py         # renders all six (zh/en × 3)
│   ├── check.py          # overlap and edge audit
│   └── verify_glyphs.py  # per-glyph missing-glyph audit (.notdef boxes)
├── cordis.patch.yml      # Plugin registration with default config
├── package.json          # DSH bundle + dsh.client declarations
├── icon.svg              # Plugin icon
├── SECURITY.md           # Threat model and disclosure channel
├── CHANGELOG.md          # Release notes
├── LICENSE               # MIT licence
├── README.md             # Simplified Chinese (default, GitHub landing page)
├── README.en.md          # English
└── .github/workflows/    # builds a release on every tag
```

### Flow

```
New conversation opened
    │
    ▼
session/created → adopt() → parked: no folder, prompt says "not created yet"
    │  (a sidecar row pointing at an empty shell is recycled here)
    │
    ▼
first user/message → its own event.time T names the folder
    │
    ▼
mkdir workplace/T/            # category folders appear on first write
    │
    ▼
(namingStrategy: semantic only) the same message renames it once to a slug
    │  "帮我用 python 写个网页爬虫" → "python-web-scraper"
    │  datetime folders are final and never renamed
    │
    ▼
draft closed without a message → folder removed, sidecar row dropped
    │
    ▼
every prompt assembly → systemPrompt.context() names THIS session's folder
    │
    ▼
Model writes file → tools.guard() checks the resolved target
    │  write(file_path="output.txt")   → workplace/output.txt      → DENY
    │  write(file_path="src/main.py")  → workplace/<own>/src/...   → ALLOW
    │  write(file_path="my-repo/x.md") → workplace/my-repo/x.md    → ALLOW
    │  write(file_path="<other-session>/x.md")                     → DENY
    │
    ▼
sidebar session hover card → host route /better-workplace/api/sessions
    │  sessionId → { dir: "20261130145430", at: <epoch ms> }
    ▼
lib/client.js → slot 'sidebar.session.row.hover' → "2026-11-30 14:54:30"
    │  (CSS hides the card's own relative line for session cards only)
```

Shell redirection is **not** intercepted: this DSH build offers no veto hook on
the filesystem layer (`fs/write-intent` carries an optimistic-concurrency
version, not a decision), so the prompt rules cover `echo x > file` instead.

## Known Limitations

1. **Session cwd is immutable.** DSH's `SessionHeader.cwd` is set at creation and cannot change. This plugin does NOT change cwd — it uses soft isolation (prompt + guards). Shell tools (`ops_bash`, `pwsh`) still default to the workplace root; the prompt rules guide the model to `cd` into the session directory.

2. **A directory name is fixed when the first message arrives.** With the
   default `datetime` strategy the folder is named for the second that message
   was recorded; nothing renames it later, so a path you saw at any point still
   works. `semantic` mode is the only one that renames, and only once, at that
   same moment.

3. **No cross-session file sharing.** Sessions cannot write into each other's directories. Pre-existing directories in the root (a checkout, a notes folder) stay writable — only the shallow root surface and sibling session directories are policed.

4. **`.dsh-better-workplace.json` sidecar file.** The session→directory mapping persists in this file. It is stored in the workplace root (the one file the plugin is allowed to write there). Deleting it loses the mapping for restored sessions; they then get a fresh directory.

5. **Only the root surface is policed.** Writes are blocked when they land directly in the workplace root (`workplace/output.csv`) or inside another session's directory. Anything nested deeper in a pre-existing project folder passes through, so keeping a repo in the workspace keeps working. Writes outside the workplace root are never touched.

6. **The hover stamp degrades without an HTTP host.** The absolute time comes from the host over `/better-workplace/api/sessions` as `{ name, at }` — the folder's own name only, never the absolute path. The route is registered from a `ctx.inject(['webServer'], …)` child fiber — not from this plugin's own `inject`, which would take the guard down on a carrier without HTTP, and not with a `ctx.get('webServer')` probe, which returns `undefined` at apply time because the service materializes later. A host with no `webServer` keeps the guard and the prompt context and registers no route; the card then falls back to the session's `updatedAt`, which is the last activity, not the creation instant.

7. **The hover stamp matches on generated class substrings.** DSH emits CSS-module names with a hash prefix (`wnFoaW_hoverTime`), so the replacement line is scoped with `[class*="hoverTime"]` plus `:has([class*="hoverStatus"])` / `:has([class*="hoverArchived"])` to leave the Workspace card untouched. A future DSH release that renames those classes drops the stamp back to the native relative wording instead of breaking the sidebar.

8. **Shell redirection is unchecked.** `echo x > file`, `python script.py --out out.csv` and similar paths are invisible to the tool guard. The injected prompt rules ask the model to `cd` into its session directory first; that is the only defence at this layer.

9. **Folder recycling only ever removes empty folders.** A folder is deleted only when it holds nothing but empty category directories — the shell an unused draft leaves behind. One real file anywhere inside it, at any depth, protects the whole folder. Nothing else is ever deleted.
10. **A blank conversation shows the time you hover it, not a stored time.** DSH keeps one blank session alive and reuses it until you send a prompt, so the session has no meaningful timestamp of its own — its `updatedAt` is the moment that window was first opened, however long ago. The card is therefore stamped with the current instant until the first message arrives; from then on it shows the folder's exact instant, and both agree with the folder name character for character.

## Security

- **Not a sandbox.** The tool guard inspects write-tool arguments only; it cannot see `ops_bash` / `pwsh` redirection or scripts. DSH's own file policy is the isolation boundary — rely on that.
- **Only the plugin's own empty scaffolding is ever deleted.** Removal requires the folder's parent to be a workplace root this process mounted *and* its contents to be empty or nothing but the empty category folders the plugin created. A folder you added, or an empty folder of your own, keeps the directory alive.
- **Suspicious rows in the map file are dropped.** A row naming a directory outside the workplace is neither deleted nor broadcast — it is simply removed from the map.
- **The read-only route discloses no disk layout.** It answers with the folder name and the instant, never the absolute path, under `cache-control: no-store`.
- **The read-only route wants a token.** DSH's `webServer` offers no authentication, so the plugin issues its own: the token rides `webserver/index-inject` into the authenticated page and must come back as `x-bwp-token` (constant-time compare). `Host` must be loopback plus the live port — that is what stops DNS rebinding — a request carrying `Origin` must be same-origin, and anything other than `GET`/`HEAD` gets 405. A tokenless response carries a status code and no session data.
- **The map file is off limits to tools.** It is the plugin's control plane, so `write`/`edit` cannot touch it; a single write would otherwise point a session at any directory on the disk. Rows are validated too: the session id must be a single safe segment, the folder name must have the plugin's shape, and the parent must already be mounted.
- **Deletion never recurses.** It is a per-category `rmdir` plus a final empty-directory `rmdir`, so anything that appears between the check and the call can only make it fail.
- **Zero runtime dependencies**, no `postinstall`; npm releases carry provenance, CI actions are pinned by commit SHA, and the full test suite runs before anything is packed.

The complete threat model, the private reporting channel and how to switch the plugin off are in [SECURITY.md](SECURITY.md).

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
| `ctx.get(name)` | optional service lookup (`workingDirectory`, `webServer`) |
| `ctx.effect()` | `effect(() => () => void): Disposable<Promise<void>>` |
| `webServer.register()` | `register({ kind: 'exact' \| 'prefix', path: string, handler: (req, res) => void }): () => void` |
| `slots.inject()` | `inject(slot: string, fn: () => Disposable): () => void` |
| `slots.register()` | `register({ name, id, order, registrant, inject: (props) => object }, Component): () => void` |
| `__ModuleLoader__.load()` | `load({ id: string, factory: (require) => { apply, inject } }): void` |

Two details worth keeping in mind when extending this plugin:

- `AssembleContext` is built by `assembleContextFor(agent)` as `{ agent, scope: agent }`, so a context provider reads the live `Agent` — and therefore the `SessionId` — from `ac.agent`. That is how the prompt names the right directory per session.
- `SessionHeader` has **no `title` field** in this build (`{ version, id, createdAt, cwd?, parentSession?, isSeeded, origin?, delegationDepth?, agentPreset? }`), so the directory name comes from the first user message, never from a session title.
- `SessionEvent` carries its own `time: number` (`{ type, seq, time, data, ignorable? }`), so the first `user/message` answers "when did this conversation actually begin" without trusting `header.createdAt`, which is the moment the window was opened.
- `SessionSummary` — the only per-session object the client half can read — has **no creation time** either (`{ agentAvailable, formatStatus?, sessionId, updatedAt, running, blank, parentSessionId?, origin?, cwd?, projections? }`). That is why the hover stamp is delivered from the host side over HTTP rather than computed in the browser.

## Compatible DSH Versions

- DSH desktop ≥ 0.9 (verified on the `deepseek-v4.1-flash-1017` desktop build)
- No `@deepseek-ai/*` runtime imports: the host half only uses the injected
  `tools` and `systemPrompt` services plus optional `ctx.get('workingDirectory')`
  and a `ctx.inject(['webServer'], …)` child fiber for the map route; the
  browser half only touches `slots` and the
  global `__ModuleLoader__` / `react` provided by the shell.
- `engines.node >= 22` (ESM, `import.meta.dirname`)

## Listing statement

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

本项目授权 DSH Plugin（https://dsh-plugin.org/）收录本仓库，并在该站展示插件信息。

- Package name: `dsh-better-workplace`, published to npm
- One-step install: `dsh plugin --profile desktop add dsh-better-workplace`
- From source: `dsh plugin --profile desktop add github:Alail691/dsh-better-workplace`
- The plugin exports `apply(ctx)` and the repository root carries a `package.json`, as the DeepSeek Harness Plugin convention requires
- Category: **Sessions & Messages** — it changes where each conversation puts its own files
- One-line value: after installing, every chat writes into its own `YYYYMMDDHHmmss/` folder and the workspace root stops collecting loose files
- Permissions and external services: it only reads and writes the local session directories — **no network calls, no uploads, no telemetry**; it contributes one prompt context, one write guard, one read-only local route and one cell in the sidebar hover card
- Compatibility: DSH 0.2.x, Node ≥ 22, with no third-party runtime dependencies
- Screenshots: the workspace comparison, hover card and lifecycle images above

This plugin is maintained independently by the community. It is not affiliated with, endorsed by, or connected to DeepSeek AI.

## License

[MIT](LICENSE) © 2026 Alail691

Free to use, modify, and redistribute, including commercially, as long as the
copyright and permission notice above stay in all copies. Provided as is,
without warranty of any kind.


