/**
 * dsh-better-workplace — per-session workspace subdirectories for DSH.
 *
 * PROBLEM
 *   A DSH agent writes every generated file into the workplace root, so after a
 *   few dozen conversations the root is an unnavigable pile of scripts, CSVs and
 *   screenshots with no link back to the conversation that produced them.
 *
 * SOLUTION
 *   Each session gets its own subdirectory inside the workplace root, with
 *   category folders (docs/src/data/assets/tmp). Four cooperating layers:
 *
 *     1. session/created        — create the session directory + categories
 *     2. session/event          — (semantic strategy only) rename to a slug as
 *                                 soon as the first user message exists; with
 *                                 the default datetime strategy the name is
 *                                 final at creation and nothing renames it
 *     3. systemPrompt.context   — tell this specific agent where its directory
 *                                 is, on every assembly
 *     4. tools.guard            — reject stray root-level writes and any write
 *                                 into a sibling session's directory
 *
 * WHY NOT CHANGE THE WORKING DIRECTORY
 *   `SessionHeader.cwd` is immutable once a session is created, so a plugin
 *   cannot move a live session into its subdirectory. `workingDirectory.set()`
 *   would only change the model-visible cwd, not the header, and it would break
 *   the user's own expectation that the conversation edits the workspace they
 *   opened. The spec therefore asks for *soft* isolation — prompt plus tool
 *   layer — and that is what this plugin does.
 *
 * WHY NOT fs/write-intent
 *   `fs/write-intent` is an optimistic-concurrency slot: it carries the expected
 *   `FsVersion` into `writeText()`. Returning there cannot veto a write, so a
 *   filesystem-layer backstop is not expressible in this DSH build. Shell
 *   redirection therefore stays unguarded by design; the prompt rules cover it.
 *
 * VERIFIED API SURFACE (DSH desktop build, cordis-inspect + app.asar sources)
 *   'session/created'  (this: Scoped<Session>, session: Session): void
 *   'session/event'    (this: Scoped<Session>, session: Session, event: SessionEvent): void
 *   'agent/created'    ({ agent: Agent, source: SessionStartSource, signal? }): void | Promise<void>
 *   'session/disposed' (this: Scoped<Session>, session: Session): void
 *   Session.header: SessionHeader { id, createdAt, cwd?, parentSession?, origin?, ... }
 *   Agent         { id: SessionId, session: Session, ... }
 *   systemPrompt.context({ name, order, text: (ctx: AssembleContext) => string })
 *   tools.guard((execution: ToolExecution) => string | { reason } | undefined)
 *   AssembleContext is built by `assembleContextFor(agent) => { agent, scope: agent }`
 *
 * NOTE ON NAMING
 *   `SessionHeader` carries no `title` field in this build, so the directory name
 *   is derived from the first user message; the creation-time directory is the
 *   `YYYY-MM-DD-hash6` fallback and is renamed once that message arrives.
 */

import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
import { generateDirName, slugify } from './lib/dir-namer.js';
import {
  extractWritePath,
  resolveTargetPath,
  normalizePath,
  isInside,
  isInsideAnyOf,
  relativeDisplay,
} from './lib/path-utils.js';
import * as store from './lib/session-store.js';

/** Plugin identity used by the Loader row (`- id: better-workplace`). */
export const name = 'dsh-better-workplace';

/**
 * Services this plugin needs before it can mount.
 *
 * Cordis normalizes `inject` as a name→config map (an array shorthand for
 * `{ name: null }`), so there is no separate "optional" list: `workingDirectory`
 * and `sessions` are read through `ctx.get()` instead, which keeps the plugin
 * mountable in a composition that omits either of them.
 */
export const inject = ['tools', 'systemPrompt'];

/** Sidecar filename placed in the workplace root. */
const SIDECAR = '.dsh-better-workplace.json';

/**
 * Creation instant of one session, read from DSH's own projection cache.
 *
 * `SessionHeader.createdAt` is authoritative, but a sidecar row written by an
 * older version carries no `at`, and a restored session may never reach the
 * event that would backfill it. DSH already persists the same instant as
 * `record.identity.createdAt` under
 * `<DSH_HOME>/storages/session_projcache/sessions/<id>.json`, so an unknown row
 * costs exactly one small file read on a route the browser polls every few
 * seconds.
 *
 * @param {string} sessionId
 * @returns {Promise<number | undefined>}
 */
async function persistedCreatedAt(sessionId) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const file = join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
  try {
    const data = JSON.parse(await readFile(file, 'utf-8'));
    const value = Number(data?.record?.identity?.createdAt);
    if (Number.isFinite(value) && value > 0) return value;
  } catch {
    // A missing or half-written cache is normal; the card falls back instead.
  }
  return undefined;
}

/** Read-only route the browser half reads the session→folder map from. */
const SESSION_ROUTE = '/better-workplace/api/sessions';

/** Defaults mirroring `cordis.patch.yml`. */
const DEFAULTS = {
  guardEnabled: true,
  categoryDirs: ['docs', 'src', 'data', 'assets', 'tmp'],
  // `datetime` is the default on purpose: a conversation directory is
  // identified by WHEN it started (YYYYMMDDHHmmss), which is stable for the
  // whole session, needs no slug or transliteration, and never embeds a path
  // fragment. `semantic` is opt-in for users who want readable names.
  namingStrategy: 'datetime',
  namingScript: 'auto',
  workplaceRoot: '',
  allowRootFiles: [],
  locale: 'zh',
  verbose: false,
};

/** Accepted values for `namingStrategy`. */
const NAMING_STRATEGIES = new Set(['datetime', 'semantic', 'timestamp']);

/** Human-readable purpose of each category folder. */
const CATEGORY_TEXT = {
  zh: {
    docs: '文档、报告、说明、方案',
    src: '代码、脚本、可执行产物',
    data: '数据、CSV、JSON、中间结果',
    assets: '图片、音视频、静态资源',
    tmp: '临时文件、日志、草稿',
  },
  en: {
    docs: 'documents, reports, notes, plans',
    src: 'source code, scripts, build output',
    data: 'datasets, CSV, JSON, intermediate results',
    assets: 'images, audio/video, static assets',
    tmp: 'temporary files, logs, scratch work',
  },
};

/**
 * Mount the plugin.
 *
 * @param {import('cordis').Context} ctx
 * @param {object} [rawConfig] row config from `cordis.patch.yml`
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig);

  const categories = config.categoryDirs.length > 0 ? config.categoryDirs : DEFAULTS.categoryDirs;
  const locale = config.locale === 'en' ? 'en' : 'zh';
  const text = CATEGORY_TEXT[locale];

  // ── Workplace root ────────────────────────────────────────────────
  //
  // Two roots matter. `defaultRoot` is the deployment-wide default from the
  // working-directory owner; it anchors the sidecar file and acts as the base
  // for sessions whose header carries no cwd. Each session may still declare
  // its own cwd, and that per-session root wins.

  const defaultRoot = resolve(
    config.workplaceRoot
      || ctx.get('workingDirectory')?.defaultDirectory
      || process.cwd(),
  );

  // One sidecar per workplace root: the mapping is a property of that root, and
  // a single global file would land wherever the DSH process happens to boot
  // from (observed writing into the profile directory) instead of next to the
  // sessions it describes.
  /** @type {Map<string, string>} normalized root → sidecar path */
  const sidecars = new Map();
  /** @type {Map<string, ReturnType<typeof setTimeout>>} normalized root → timer */
  const saveTimers = new Map();

  /**
   * Sidecar path for a root, loading the previous run's mapping on first use.
   *
   * @param {string} root absolute workplace root
   * @returns {string} absolute sidecar path
   */
  function sidecarFor(root) {
    const key = normalizePath(root);
    const known = sidecars.get(key);
    if (known) return known;
    const file = join(root, SIDECAR);
    sidecars.set(key, file);
    // Merge: several roots may be live in one process, and each contributes its
    // own rows to the shared in-memory map.
    store.loadSync(file, true);
    return file;
  }

  /** Debounced sidecar flush — session churn must not write per event. */
  function scheduleSave(root = defaultRoot) {
    const target = root;
    const key = normalizePath(target);
    const pending = saveTimers.get(key);
    if (pending) clearTimeout(pending);
    saveTimers.set(key, setTimeout(() => {
      saveTimers.delete(key);
      store.save(sidecarFor(target), target).catch((error) => {
        warn(ctx, `sidecar write failed: ${messageOf(error)}`);
      });
    }, 1500));
  }

  /**
   * Effective workplace root for one session.
   *
   * @param {{ header?: { cwd?: string } } | undefined} session
   * @returns {string} absolute path
   */
  function rootFor(session) {
    const cwd = session?.header?.cwd;
    return typeof cwd === 'string' && cwd.length > 0 ? resolve(cwd) : defaultRoot;
  }

  // Restore the previous run's mapping before any session event can fire.
  // Synchronous: a restored session must reuse its old directory, and
  // `session/created` cannot await this.
  store.loadSync(sidecarFor(defaultRoot), true);

  /**
   * Read the plain text of a message's content blocks.
   *
   * @param {{ content?: readonly { type?: string, text?: string }[] } | undefined} message
   * @returns {string}
   */
  function textOfMessage(message) {
    const content = message?.content;
    if (!Array.isArray(content)) return '';
    return content
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim();
  }

  /**
   * The first real user message of a session, read back from its log.
   *
   * Needed for restored sessions: they never see `session/created`, and the
   * message that should have named the directory was logged in a previous DSH
   * run. Without this a reopened conversation loses the text its semantic name
   * should be built from.
   *
   * @param {object} session live Session
   * @returns {string} message text, or '' when the session has none yet
   */
  function firstUserText(session) {
    const isUserAuthored = (source) => !source || source.kind === 'user';

    try {
      const messages = session?.deriveMessages?.();
      if (Array.isArray(messages)) {
        for (const message of messages) {
          if (message?.role !== 'user') continue;
          if (!isUserAuthored(message.source)) continue;
          const body = textOfMessage(message);
          if (body.length > 0) return body;
        }
      }
    } catch {}

    try {
      const events = session?.snapshotEvents?.();
      if (Array.isArray(events)) {
        for (const event of events) {
          if (event?.type !== 'user/message') continue;
          if (!isUserAuthored(event.data?.source)) continue;
          const body = textOfMessage(event.data);
          if (body.length > 0) return body;
        }
      }
    } catch {}

    return '';
  }

  /**
   * Strings that must never become part of a directory name: the workspace
   * folder itself (a message naming it describes the layout, not the topic)
   * and the category names.
   *
   * @param {string} root absolute workplace root
   * @returns {Set<string>}
   */
  function namingIgnore(root) {
    const ignore = new Set();
    for (const category of config.categoryDirs) ignore.add(category.toLowerCase());
    const base = root.split(/[\\/]/).filter(Boolean).pop() ?? '';
    if (base.length > 0) {
      ignore.add(base.toLowerCase());
      const trimmed = base.replace(/[0-9]+$/, '');
      if (trimmed.length > 0) ignore.add(trimmed.toLowerCase());
    }
    return ignore;
  }

  /**
   * Whether a directory path is already taken by a different session.
   *
   * @param {string} candidate absolute path
   * @param {string} sessionId
   * @returns {boolean}
   */
  function takenByOther(candidate, sessionId) {
    const needle = normalizePath(candidate);
    for (const [id, entry] of store.allEntries()) {
      if (id === sessionId) continue;
      if (normalizePath(entry.dir) === needle) return true;
    }
    return false;
  }

  /**
   * Create (or reuse) the workspace for a session and its category folders.
   *
   * A subagent inherits the directory of its parent session instead of getting
   * its own: subagent work belongs to the conversation that spawned it.
   *
   * @param {object} session live Session
   * @param {string} [hintText] title or first message, when known
   * @returns {Promise<string>} absolute workspace directory
   */
  async function ensureWorkspace(session, hintText) {
    const sessionId = String(session?.id ?? '');
    if (sessionId.length === 0) throw new Error('session has no id');

    const existing = store.get(sessionId);
    if (existing) {
      // A sidecar row can outlive its directory (manual cleanup, a workspace
      // moved between disks). Recreate rather than point the prompt at a path
      // that does not exist.
      const alive = await stat(existing.dir)
        .then((info) => info.isDirectory())
        .catch(() => false);
      if (alive) {
        // Rows written by an older version carry no `at`. Backfill it so the
        // hover card can print an absolute stamp for a semantic directory name,
        // which holds no digits of its own.
        const created = Number(session?.header?.createdAt);
        if (store.stamp(sessionId, created)) scheduleSave(rootFor(session));
        return existing.dir;
      }
      store.remove(sessionId);
    }

    // Subagents share their parent's workspace.
    const parentId = session?.header?.parentSession;
    if (parentId !== undefined && parentId !== null) {
      const parentDir = store.dirOf(String(parentId));
      if (parentDir) {
        store.set(sessionId, parentDir, false, Number(session?.header?.createdAt));
        scheduleSave();
        return parentDir;
      }
    }

    const root = rootFor(session);
    const createdAt = Number(session?.header?.createdAt) || Date.now();
    const { dirName, semantic } = generateDirName({
      text: hintText ?? firstUserText(session),
      createdAt,
      strategy: config.namingStrategy,
      script: config.namingScript,
      ignore: namingIgnore(root),
      fallbackKey: sessionId,
    });

    let candidate = join(root, dirName);
    if (takenByOther(candidate, sessionId)) {
      // Two conversations can start inside the same second (a script opening
      // several sessions). Keep the readable form and add the smallest free
      // ordinal: 20261130145430, 20261130145430-2, ...
      for (let ordinal = 2; ordinal < 100; ordinal += 1) {
        const next = join(root, `${dirName}-${ordinal}`);
        if (takenByOther(next, sessionId)) continue;
        candidate = next;
        break;
      }
    }

    store.set(sessionId, candidate, !semantic, createdAt);
    scheduleSave(root);

    await mkdir(candidate, { recursive: true });
    await Promise.all(
      categories.map((category) => mkdir(join(candidate, category), { recursive: true })),
    );

    // Flush once immediately: a restart inside the debounce window would
    // otherwise lose the mapping and hand a restored session a second
    // directory under a new name.
    await store.save(sidecarFor(root), root).catch((error) => {
      warn(ctx, `sidecar write failed: ${messageOf(error)}`);
    });

    return candidate;
  }

  /**
   * Rename a session workspace to the semantic slug of its first message.
   *
   * Runs once per session, when the first user message supplies the text. A
   * failed rename (target exists, permissions) silently keeps the old name —
   * the mapping is corrected first so the prompt never advertises a path that
   * was not created.
   *
   * @param {object} session
   * @param {string} bodyText first user message text
   */
  async function upgradeName(session, bodyText) {
    // Only the `semantic` strategy renames. A datetime/timestamp directory is
    // already final: renaming it would break the invariant that the name is the
    // moment the conversation started.
    if (config.namingStrategy !== 'semantic') return;

    const sessionId = String(session.id);
    const entry = store.get(sessionId);
    if (!entry || !entry.auto) return;

    const root = rootFor(session);
    const slug = slugify(bodyText, {
      script: config.namingScript,
      ignore: namingIgnore(root),
    });
    if (slug.length === 0) return;

    const previous = entry.dir;

    let target = join(root, slug);
    if (normalizePath(target) === normalizePath(previous)) {
      store.set(sessionId, previous, false, entry.at);
      scheduleSave();
      return;
    }
    if (takenByOther(target, sessionId)) {
      target = join(root, `${slug}-${sessionId.slice(-4)}`);
    }

    store.set(sessionId, target, false, entry.at);
    scheduleSave();

    try {
      const info = await stat(target).catch(() => null);
      if (info) throw Object.assign(new Error('target exists'), { code: 'EEXIST' });
      await rename(previous, target);
      if (config.verbose) info_(ctx, `renamed ${previous} -> ${target}`);
    } catch (error) {
      // Roll the mapping back so the model keeps writing into a real directory.
      store.set(sessionId, previous, false, entry.at);
      scheduleSave();
      warn(ctx, `rename failed (${messageOf(error)}), keeping ${previous}`);
    }
  }

  // ── 1. Session lifecycle ──────────────────────────────────────────

  ctx.on('session/created', (session) => {
    ensureWorkspace(session).catch((error) => {
      warn(ctx, `workspace creation failed for ${String(session?.id)}: ${messageOf(error)}`);
    });
  });

  // Agents reach this after factory setup; restored sessions arrive with no
  // `session/created` dispatch, so this is where their directory gets ensured.
  ctx.on('agent/created', (payload) => {
    const agent = payload?.agent;
    if (!agent?.session) return;
    ensureWorkspace(agent.session).catch((error) => {
      warn(ctx, `workspace creation failed for ${String(agent.id)}: ${messageOf(error)}`);
    });
  });

  // The first user-authored message decides the semantic name.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message') return;
    const source = event.data?.source;
    // Skip messages another plugin injected on the model's behalf.
    if (source && source.kind !== 'user') return;
    const body = textOfMessage(event.data);
    if (body.length === 0) return;
    upgradeName(session, body).catch(() => {});
  });

  ctx.on('session/disposed', (session) => {
    const sessionId = String(session?.id ?? '');
    if (sessionId.length === 0) return;
    store.remove(sessionId);
    scheduleSave();
  });

  // ── 2. Prompt: where this session writes ──────────────────────────
  //
  // A dynamic context provider, not a static section: the text must name THIS
  // session's directory. `AssembleContext` is built by
  // `assembleContextFor(agent)` as `{ agent, scope: agent }`, so the provider
  // can recover the SessionId from either field.

  ctx.systemPrompt.context({
    name: 'better-workplace:session-workspace',
    order: 125,
    // Operational, so it survives a composition that trims optional runtime
    // context — the model must always know where its files belong.
    required: true,
    text: (context) => {
      const agent = context?.agent ?? context?.scope;
      const sessionId = agent?.id === undefined ? '' : String(agent.id);
      // Restored sessions may reach neither `session/created` nor
      // `agent/created`, so a sidecar row from an older version keeps `at`
      // undefined forever and the hover card falls back to `updatedAt`. This
      // provider runs on every assembly and is the one place guaranteed to hold
      // the live header, so the instant is backfilled here too.
      const live = agent?.session;
      const created = Number(live?.header?.createdAt);
      if (sessionId.length > 0 && Number.isFinite(created) && created > 0
        && store.stamp(sessionId, created)) {
        scheduleSave(rootFor(live));
      }

      const dir = sessionId.length > 0 ? store.dirOf(sessionId) : undefined;

      const categoryLines = categories
        .map((category) => `- \`${category}/\` — ${text[category] ?? 'other files'}`)
        .join('\n');

      if (!dir) {
        return [
          '## 会话工作目录',
          '本会话的专属子目录正在创建中。在它可用之前，请勿在工作区根目录新建文件。',
          '分类子目录：',
          categoryLines,
        ].join('\n');
      }

      const session = agent?.session;
      const root = rootFor(session);
      const rel = relativeDisplay(root, dir);
      const guardNote = config.guardEnabled
        ? '写入工作区根目录会被工具层直接拒绝，因此下列路径不是建议而是要求。'
        : '当前未启用工具层拦截，请依靠下面的路径规则自行约束。';

      return [
        '## 会话工作目录',
        '',
        `本会话的产出目录是工作区下的 \`${rel}/\`（只写这个名字，不要拼绝对路径）。`,
        '',
        '目录内已预建分类子目录：',
        categoryLines,
        '',
        '规则：',
        `1. 所有新建文件都写进 \`${rel}/\`，不要留在工作区根目录。`,
        '2. 按内容选择分类子目录，例如脚本放 `src/`、数据放 `data/`、文档放 `docs/`。',
        '3. 引用文件时用目录名开头的相对路径，例如 `' + rel + '/src/main.py`。',
        '4. 一次性草稿放 `tmp/`。',
        '4. 一次性草稿放 `tmp/`，不要留在根目录。',
        '',
        guardNote,
      ].join('\n');
    },
  });

  // ── 3. Tool guard: keep writes inside the session directory ───────

  if (config.guardEnabled) {
    ctx.tools.guard((execution) => {
      const rawPath = extractWritePath(execution);
      if (rawPath === null) return undefined;

      const agent = execution.agent;
      const session = agent?.session;
      const sessionId = agent?.id === undefined ? '' : String(agent.id);
      const root = rootFor(session);
      const target = normalizePath(resolveTargetPath(rawPath, root));

      // Outside the workplace entirely: another project, a temp dir, a mount.
      if (!isInside(target, normalizePath(root))) return undefined;

      // Inside the session's own directory: exactly what we want.
      const own = sessionId.length > 0 ? store.dirOf(sessionId) : undefined;
      if (own && isInside(target, normalizePath(own))) return undefined;

      // Inside a sibling session's directory is still a root escape: sessions
      // must not write into each other's outputs.
      const allDirs = store.allDirs();
      if (isInsideAnyOf(target, allDirs)) {
        return {
          reason: [
            '[better-workplace] 该路径属于另一个会话的产出目录。',
            own
              ? `本会话目录：\`${relativeDisplay(root, own)}/\``
              : '本会话目录正在创建中。',
            '请改为写入本会话自己的目录。',
          ].join('\n'),
        };
      }

      // Root-level bookkeeping files the plugin and DSH itself create.
      const base = target.slice(normalizePath(root).length).replace(/^\/+/, '');
      if (base === SIDECAR.toLowerCase() || base.startsWith('.')) return undefined;
      if (config.allowRootFiles.some((name) => base === name.toLowerCase())) return undefined;

      // Nested inside a pre-existing directory under the root — a repo, a
      // notes folder, a checkout that was there before this session. That is
      // the workspace's own structure, not a stray root file, so writes there
      // stay allowed; only the shallow, root-level surface is policed.
      if (base.split('/').length > 1) return undefined;

      // A directory the user asked for explicitly is still a root entry; only
      // files are blocked so `mkdir assets` style work stays possible.
      if (rawPath.endsWith('/') || rawPath.endsWith('\\')) return undefined;

      const rel = own ? relativeDisplay(root, own) : null;
      const categoryList = categories.map((category) => `\`${category}/\``).join(', ');

      return {
        reason: [
          '[better-workplace] 不允许把文件直接写在工作区根目录。',
          rel
            ? `本会话产出目录：\`${rel}/\`。请把目标路径改为 \`${rel}/<分类>/<文件名>\`。`
            : '本会话产出目录正在创建中，请稍后重试。',
          `可用分类：${categoryList}。`,
          '若该文件确实必须位于根目录，请在插件配置的 allowRootFiles 中加入其文件名。',
        ].join('\n'),
      };
    });
  }

  // ── Session → folder map for the browser half ─────────────────────
  //
  // The sidebar's session hover card prints a relative stamp ("3 分钟前") built
  // from the client's own session summary, and that summary carries no
  // creation time — so the folder name is the only place the absolute instant
  // survives. The client half needs `sessionId → folder`, which only this half
  // knows, so publish it over one read-only route.
  //
  // `webServer` cannot go into this plugin's `inject` array: a carrier without
  // an HTTP surface must still get the guard and the prompt context, and a
  // missing required service would take the whole plugin down with it. Nor can
  // it be probed with `ctx.get()` at apply time — the webserver service
  // materializes after plugin apply, so the probe returns undefined and the
  // route is silently never registered. `ctx.inject()` is the correct shape: it
  // starts a child fiber once the service exists and leaves the parent running
  // either way.

  ctx.inject(['webServer'], (inner) => {
    const webServer = inner.webServer;
    if (!webServer || typeof webServer.register !== 'function') return;
    inner.effect(() => webServer.register({
      kind: 'exact',
      path: SESSION_ROUTE,
      handler: async (request, response) => {
        try {
          /** @type {Record<string, { dir: string, at: number | null }>} */
          const sessions = {};
          /** @type {Set<string>} sidecars that gained an instant */
          const touched = new Set();
          for (const [id, entry] of store.allEntries()) {
            const at = entry.at ?? await persistedCreatedAt(id);
            if (at !== undefined && at !== null && entry.at !== at) {
              store.stamp(id, at);
              // Persist what was recovered: the next request is then
              // memory-only, and a restart does not depend on the cache file
              // still being there.
              touched.add(dirname(entry.dir));
            }
            sessions[id] = { dir: entry.dir, at: at ?? null };
          }
          for (const root of touched) scheduleSave(root);
          const body = JSON.stringify({ sessions });
          response.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          response.end(body);
        } catch (error) {
          warn(inner, `session map route failed: ${messageOf(error)}`);
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          response.end('{"sessions":{}}');
        }
      },
    }), 'better-workplace: session map route');
  });

  // ── Teardown ──────────────────────────────────────────────────────
  //
  // `ctx.on` effects are disposed with the fiber; only the pending sidecar
  // timer needs an explicit owner.

  ctx.effect(() => () => {
    for (const timer of saveTimers.values()) clearTimeout(timer);
    saveTimers.clear();
  });
}

// ═══════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════

/**
 * Merge raw row config over the defaults, dropping malformed values.
 *
 * @param {unknown} raw
 * @returns {typeof DEFAULTS}
 */
function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const categoryDirs = Array.isArray(input.categoryDirs)
    ? input.categoryDirs.filter((value) => typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value))
    : DEFAULTS.categoryDirs;
  const allowRootFiles = Array.isArray(input.allowRootFiles)
    ? input.allowRootFiles.filter((value) => typeof value === 'string' && value.length > 0)
    : [];

  return {
    guardEnabled: input.guardEnabled !== false,
    categoryDirs,
    namingStrategy: NAMING_STRATEGIES.has(input.namingStrategy)
      ? /** @type {'datetime'|'semantic'|'timestamp'} */ (input.namingStrategy)
      : DEFAULTS.namingStrategy,
    namingScript: input.namingScript === 'zh' || input.namingScript === 'en'
      ? input.namingScript
      : DEFAULTS.namingScript,
    workplaceRoot: typeof input.workplaceRoot === 'string' ? input.workplaceRoot : '',
    allowRootFiles,
    locale: input.locale === 'en' ? 'en' : 'zh',
    verbose: input.verbose === true,
  };
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = /** @type {{ message?: unknown }} */ (error).message;
    if (typeof message === 'string') return message;
  }
  return String(error);
}

/**
 * @param {object} ctx
 * @param {string} line
 */
function warn(ctx, line) {
  try {
    if (typeof ctx.logger?.warn === 'function') {
      ctx.logger.warn(`[better-workplace] ${line}`);
      return;
    }
  } catch {}
  try { console.warn(`[better-workplace] ${line}`); } catch {}
}

/**
 * @param {object} ctx
 * @param {string} line
 */
function info_(ctx, line) {
  try {
    if (typeof ctx.logger?.info === 'function') {
      ctx.logger.info(`[better-workplace] ${line}`);
      return;
    }
  } catch {}
  try { console.log(`[better-workplace] ${line}`); } catch {}
}