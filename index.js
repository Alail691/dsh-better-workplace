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
 *     1. session/created        — create the session directory (category
 *                                 folders appear on the first write into each)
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

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, basename, resolve } from 'node:path';
import { mkdir, readdir, readFile, rename, rmdir, stat } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { generateDirName, slugify } from './lib/dir-namer.js';
import {
  extractWritePath,
  resolveTargetPath,
  normalizePath,
  isInside,
  isInsideAnyOf,
  hasParentTraversal,
  canonicalPath,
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
 * Shape of a DSH session id.
 *
 * A session id reaches the filesystem in two places — the projection-cache file
 * name and (through sidecar keys) the trust decision about which directory a
 * row may name. DSH mints them as `session-<uuid>`, so anything else is either a
 * bug or an attempt to walk out of the directory with `..`; both are refused
 * rather than sanitized.
 */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{6,80}$/;

/**
 * Shape of a folder name this plugin creates: one safe path segment.
 *
 * `dirname` of a trusted row must match this, so a hand-edited sidecar cannot
 * smuggle a separator, a drive letter or an `..` through a row.
 */
const FOLDER_NAME_RE = /^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._-]{0,60}$/;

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
  // A sidecar key is attacker-reachable input: reject anything that is not a
  // session id *before* it reaches `join`, so `../../..` cannot turn this into
  // an arbitrary `*.json` read whose value is then handed back over HTTP.
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return undefined;
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const file = join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
  if (!isInside(file, home)) return undefined;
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

/**
 * Hosts a local request may legitimately name.
 *
 * The route answers a browser page served from the same loopback surface, so a
 * `Host` outside this set is either a misconfiguration or DNS rebinding — a page
 * on `attacker.example` that resolves to 127.0.0.1 and then reads this route as
 * if it were same-origin. Checking the header is what closes that.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Split a `Host` header into name and port without trusting either.
 *
 * @param {string} host raw header value
 * @returns {{ name: string, port: string } | null}
 */
function splitHost(host) {
  const value = String(host ?? '').trim().toLowerCase();
  if (value.length === 0 || value.length > 255) return null;
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end < 0) return null;
    const rest = value.slice(end + 1);
    if (rest.length > 0 && !rest.startsWith(':')) return null;
    return { name: value.slice(0, end + 1), port: rest.replace(/^:/, '') };
  }
  const colon = value.lastIndexOf(':');
  if (colon < 0) return { name: value, port: '' };
  return { name: value.slice(0, colon), port: value.slice(colon + 1) };
}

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
   * Sessions that exist only as an opened window: no message, no directory.
   *
   * The sidebar hands out a blank session before the user types anything, and it
   * may hand the same one out again much later. Allocating a directory on
   * `session/created` would leave one orphan folder behind every draft that was
   * abandoned, so allocation waits for the first real message.
   */
  const pending = new Set();

  /**
   * Sidecar path for a root, loading the previous run's mapping on first use.
   *
   * @param {string} root absolute workplace root
   * @returns {string} absolute sidecar path
   */
  function sidecarFor(root) {
    const key = normalizePath(root);
    // Remember the root: the store refuses to delete or publish anything that
    // does not sit directly inside a workplace this process actually serves,
    // and `apply()` runs once per instance while the map is shared.
    store.registerRoot(root);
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
   * Whether a session has ever carried a user-authored message.
   *
   * This is what separates "a conversation" from "a window someone opened": the
   * sidebar's blank session carries no message until the user speaks, and DSH
   * records that state as `blank` in its own session list metadata.
   *
   * @param {object} session live Session
   * @returns {boolean}
   */
  function hasUserContent(session) {
    try {
      const messages = typeof session?.deriveMessages === 'function' ? session.deriveMessages() : [];
      for (const message of messages) {
        if (message?.source?.kind === 'user') return true;
      }
    } catch {
      // A session still loading reports nothing; treat it as empty.
    }
    return false;
  }

  /**
   * Whether a directory holds nothing a person would miss.
   *
   * A folder allocated for a draft contains only the empty category folders the
   * plugin created. Reclaiming one is safe; anything else — a file anywhere in
   * the tree — makes it a real workspace and it stays.
   *
   * @param {string} dir
   * @param {number} [depth]
   * @returns {Promise<boolean>}
   */
  async function isEmptyTree(dir, depth = 0) {
    if (depth > 4) return false;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) return false;
      if (!(await isEmptyTree(join(dir, entry.name), depth + 1))) return false;
    }
    return true;
  }

  /**
   * Whether a directory holds nothing but the category folders we created.
   *
   * Stricter than "empty tree": every entry has to be a category directory and
   * itself empty. An empty folder the user made by hand therefore keeps the
   * directory alive — deletion stays limited to the scaffolding we know we
   * wrote, never to arbitrary empty directories.
   *
   * @param {string} dir
   * @returns {Promise<boolean>}
   */
  async function isOnlyScaffold(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    // Nothing at all: category folders are allocated on demand now, so a
    // session directory that never received a file is genuinely empty.
    if (entries.length === 0) return true;
    for (const entry of entries) {
      if (!entry.isDirectory()) return false;
      if (!categories.includes(entry.name)) return false;
      let inner;
      try {
        inner = await readdir(join(dir, entry.name));
      } catch {
        return false;
      }
      if (inner.length > 0) return false;
    }
    return true;
  }

  /**
   * Decide whether an arriving session gets a directory right away.
   *
   * Three cases: a conversation that already has history (restored, reopened)
   * needs its directory immediately, a subagent works inside its parent's, and
   * anything else is an empty draft that waits for its first message.
   *
   * @param {object} session live Session
   */
  function adopt(session) {
    const sessionId = String(session?.id ?? '');
    if (sessionId.length === 0) return;
    const parent = session?.header?.parentSession;
    const shared = parent !== undefined && parent !== null;
    const known = store.get(sessionId) !== undefined;
    const content = hasUserContent(session);

    if (known && !content && !shared) {
      // The row points at a folder from a draft nobody used. Clear it and wait
      // for a real message, which then names the folder after its own instant.
      pending.add(sessionId);
      recycleEmpty(sessionId).catch((error) => {
        warn(ctx, `workspace cleanup failed for ${sessionId}: ${messageOf(error)}`);
      });
      return;
    }

    if (known || content || shared) {
      pending.delete(sessionId);
      ensureWorkspace(session).catch((error) => {
        warn(ctx, `workspace creation failed for ${sessionId}: ${messageOf(error)}`);
      });
      return;
    }
    pending.add(sessionId);
  }

  /**
   * Drop a directory that holds nothing a user would miss.
   *
   * A folder is allocated for a draft the moment the window opens. If the user
   * closes it without writing anything, the folder contains at most the empty
   * category scaffolding, and DSH hands the same session back later — which
   * would make the next conversation inherit a stale folder and a stale time.
   * Recycling on adoption and on disposal keeps "no message, no folder" true
   * for the whole lifetime of the session.
   *
   * @param {string} sessionId session owning the row
   * @returns {Promise<boolean>} whether a directory was removed
   */
  async function recycleEmpty(sessionId) {
    const entry = store.get(sessionId);
    if (!entry) return false;
    // Only a folder we allocated, directly under a root we resolved, may be
    // removed. A sidecar edited by hand, or carried over from another machine,
    // cannot point this at an unrelated directory.
    if (!store.isUnderMountedRoot(entry.dir)) {
      store.remove(sessionId);
      return false;
    }
    // The row itself must still look like one of ours: one safe segment, no
    // separators, no `..`.
    if (!FOLDER_NAME_RE.test(basename(entry.dir))) {
      store.remove(sessionId);
      scheduleSave(dirname(entry.dir));
      return false;
    }
    const stats = await stat(entry.dir).catch(() => undefined);
    if (!stats || !stats.isDirectory()) {
      store.remove(sessionId);
      scheduleSave(dirname(entry.dir));
      return false;
    }
    // Ownership, not shape. The checks above prove the row looks like one of
    // ours and that the folder is empty; neither proves this plugin created it.
    // A row that cannot prove it names the directory it was written for is
    // therefore dropped from the map and left alone on disk.
    if (!store.identMatches(entry, stats)) {
      store.remove(sessionId);
      scheduleSave(dirname(entry.dir));
      if (config.verbose) info_(ctx, `kept ${entry.dir}: ownership not confirmed`);
      return false;
    }
    // Anything a user could have written lives in here; leave it alone. This gate
    // also means the removal below can only ever touch empty category folders.
    if (!(await isOnlyScaffold(entry.dir))) return false;
    try {
      await dissolveScaffold(entry.dir);
    } catch (error) {
      // The folder resolves somewhere else — a junction swapped in between the
      // check and the call. Leave the disk alone and forget the row.
      warn(ctx, `workspace teardown skipped for ${entry.dir}: ${messageOf(error)}`);
      store.remove(sessionId);
      scheduleSave(dirname(entry.dir));
      return false;
    }
    store.remove(sessionId);
    scheduleSave(dirname(entry.dir));
    if (config.verbose) info_(ctx, `recycled unused ${entry.dir}`);
    return true;
  }

  /**
   * Remove the empty category scaffolding, one directory at a time.
   *
   * The old code called `rm -r`. Even behind the scaffold gate, a recursive
   * delete is the wrong primitive for a folder the plugin did not necessarily
   * create: it removes whatever appears between the check and the call. Removing
   * five known-empty children and then a non-recursive `rmdir` can only ever
   * succeed on a directory that is empty by the time it matters.
   *
   * @param {string} dir session directory whose categories are all empty
   */
  async function dissolveScaffold(dir) {
    // A junction at `dir` would make every child path refer to a directory
    // outside the workspace, and `isOnlyScaffold` cannot see that: it reads
    // through the link. Require the resolved directory to sit directly in the
    // resolved parent before touching anything.
    const realDir = normalizePath(canonicalPath(dir));
    const realParent = normalizePath(canonicalPath(dirname(dir)));
    if (dirname(realDir) !== realParent) {
      throw new Error(`resolves outside ${dirname(dir)}`);
    }
    for (const category of categories) {
      // `rm()` refuses a directory without `recursive`, and `recursive` is the
      // one thing this function must never use — `rmdir()` fails instead.
      await rmdir(join(dir, category)).catch(() => {});
    }
    await rmdir(dir).catch(() => {});
  }

  /**
   * Create (or reuse) the workspace for a session and its category folders.
   *
   * A subagent inherits the directory of its parent session instead of getting
   * its own: subagent work belongs to the conversation that spawned it.
   *
   * @param {object} session live Session
   * @param {string} [hintText] title or first message, when known
   * @param {number} [at] epoch ms to name the directory after; the moment the
   *   first real message arrived, which is later than the moment a draft was
   *   opened if the user walked away and came back
   * @returns {Promise<string>} absolute workspace directory
   */
  async function ensureWorkspace(session, hintText, at) {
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
      } else {
        store.remove(sessionId);
      }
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
    // The naming instant prefers the first message over the header: a draft
    // left open for an hour must not be named an hour in the past.
    const createdAt = Number(at) || Number(session?.header?.createdAt) || Date.now();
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
    // Only the session directory itself is allocated here. Category folders are
    // created on demand by `ensureCategoryFolder`, the moment a write is about
    // to land inside one, so a conversation that only ever produces code leaves
    // no empty `docs/` behind.

    // Record which directory this is, not only where it is. The row becomes
    // evidence of ownership, so a later cleanup can tell the folder this plugin
    // created from a folder a hand-edited sidecar merely names.
    await stat(candidate)
      .then((info) => store.setIdent(sessionId, info))
      .catch(() => {});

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

  // Opening a window is not a conversation: `adopt` allocates a directory only
  // for a session that already has history, and parks an empty draft instead.
  ctx.on('session/created', (session) => {
    adopt(session);
  });

  // Agents reach this after factory setup; restored sessions arrive with no
  // `session/created` dispatch, so this is the other entry point.
  ctx.on('agent/created', (payload) => {
    const agent = payload?.agent;
    if (!agent?.session) return;
    adopt(agent.session);
  });

  // The first user-authored message is what creates the directory, and its own
  // `time` is what names it: the folder then records the moment the
  // conversation really began, not the moment the draft window was opened.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message') return;
    const source = event.data?.source;
    // Skip messages another plugin injected on the model's behalf.
    if (source && source.kind !== 'user') return;
    const sessionId = String(session?.id ?? '');
    if (sessionId.length === 0) return;

    const body = textOfMessage(event.data);
    const first = store.get(sessionId) === undefined;
    const stamp = first ? Number(event.time) || Date.now() : undefined;

    ensureWorkspace(session, body.length > 0 ? body : undefined, stamp)
      .then(() => {
        pending.delete(sessionId);
        // `semantic` wants the message text; a datetime name is already final.
        return body.length > 0 ? upgradeName(session, body) : undefined;
      })
      .catch((error) => {
        warn(ctx, `workspace creation failed for ${sessionId}: ${messageOf(error)}`);
      });
  });

  ctx.on('session/disposed', (session) => {
    const sessionId = String(session?.id ?? '');
    if (sessionId.length === 0) return;
    pending.delete(sessionId);
    if (hasUserContent(session)) {
      // The conversation produced something; its folder stays.
      if (store.get(sessionId) !== undefined) scheduleSave();
      return;
    }
    recycleEmpty(sessionId).catch((error) => {
      warn(ctx, `workspace cleanup failed for ${sessionId}: ${messageOf(error)}`);
    });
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

      // Restored sessions may reach neither `session/created` nor
      // `agent/created`. If such a session comes back without a single user
      // message while the sidecar still points at a folder, that folder is the
      // unused shell of a draft: park the session and clear it, so the first
      // real message names a fresh folder at its own instant.
      if (sessionId.length > 0 && !pending.has(sessionId)
        && store.get(sessionId) !== undefined && !hasUserContent(live)) {
        pending.add(sessionId);
        recycleEmpty(sessionId).catch((error) => {
          warn(ctx, `workspace cleanup failed for ${sessionId}: ${messageOf(error)}`);
        });
      }

      // A parked draft has no directory yet, whatever the sidecar still says
      // about an older run of the same session id.
      const dir = sessionId.length > 0 && !pending.has(sessionId)
        ? store.dirOf(sessionId)
        : undefined;

      const categoryLines = categories
        .map((category) => `- \`${category}/\` — ${text[category] ?? 'other files'}`)
        .join('\n');

      if (!dir) {
        return [
          '## 会话工作目录',
          pending.has(sessionId)
            ? '本会话还没有产出目录：它在第一条消息到达时按那一刻创建。'
            : '本会话的专属子目录正在创建中。',
          '在目录可用之前，请勿在工作区根目录新建文件；写入第一个文件时它已经就绪。',
          '可用分类（第一次写入时才创建对应目录）：',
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
        '分类子目录按需创建——第一次往某一类写文件时它才出现，没有用到的类别不会留下空目录：',
        categoryLines,
        '',
        '规则：',
        `1. 所有新建文件都写进 \`${rel}/\`，不要留在工作区根目录。`,
        '2. 按内容选择分类子目录，例如脚本放 `src/`、数据放 `data/`、文档放 `docs/`。',
        '3. 引用文件时用目录名开头的相对路径，例如 `' + rel + '/src/main.py`。',
        '4. 一次性草稿放 `tmp/`，不要留在根目录。',
        '',
        guardNote,
      ].join('\n');
    },
  });

  /**
   * Create the category folder a write is about to land in.
   *
   * Category folders are not allocated up front: a conversation that only ever
   * produces code must not leave an empty `docs/` behind. The guard runs before
   * every write tool and is therefore the one place that knows both the target
   * path and the session that owns it, so it creates the single folder that
   * write needs — and nothing else.
   *
   * Failures are swallowed on purpose: a read-only or disappeared directory
   * must not turn a guard decision into an exception, and the write itself will
   * report the real problem.
   *
   * @param {string} own session directory (already canonical)
   * @param {string} target normalised target path, known to be inside `own`
   */
  function ensureCategoryFolder(own, target) {
    const relative = target.slice(normalizePath(own).length).replace(/^\/+/, '');
    const segments = relative.split('/');
    // `src/` alone names the folder itself, and a file directly in the session
    // directory belongs to no category: nothing to create either way.
    if (segments.length < 2) return;
    const category = segments[0];
    if (!categories.includes(category)) return;
    try {
      mkdirSync(join(own, category), { recursive: true });
    } catch {
      /* the write that follows reports the real error */
    }
  }

  // ── 3. Tool guard: keep writes inside the session directory ───────

  if (config.guardEnabled) {
    ctx.tools.guard((execution) => {
      const rawPath = extractWritePath(execution);
      if (rawPath === null) return undefined;

      const agent = execution.agent;
      const session = agent?.session;
      const sessionId = agent?.id === undefined ? '' : String(agent.id);
      const root = rootFor(session);

      // Walking out with `..` is refused outright. `normalize()` would resolve
      // the segments and hide the attempt behind wherever the path lands, and no
      // legitimate write into a session workspace needs one.
      if (hasParentTraversal(rawPath)) {
        return {
          reason: [
            '[better-workplace] 路径里包含 `..`，这是绕出工作区的写法。',
            '请使用相对本会话目录的路径，例如 `<会话目录>/src/file.py`。',
          ].join('\n'),
        };
      }

      // Compare real paths, not lexical ones: a junction or symlink inside the
      // workspace can point anywhere, and `normalize()` cannot see that.
      const literal = normalizePath(resolveTargetPath(rawPath, root));
      const target = normalizePath(canonicalPath(resolveTargetPath(rawPath, root)));
      const realRoot = normalizePath(canonicalPath(root));

      // The path says one thing, the filesystem another: something inside the
      // workspace is a link to a place outside it. Writing outside the root is
      // allowed when the path itself says so — that is the user's own business —
      // but a path that lies about where it lands is not.
      if (isInside(literal, realRoot) && !isInside(target, realRoot)) {
        return {
          reason: [
            '[better-workplace] 该路径经链接指向工作区之外。',
            '请在真实位置创建，或改写到本会话目录。',
          ].join('\n'),
        };
      }

      // Outside the workplace entirely: another project, a temp dir, a mount.
      // Not this plugin's business — but a log line is worth having, because a
      // model that keeps writing outside the workspace is a signal.
      if (!isInside(target, realRoot)) {
        if (config.verbose) info_(ctx, `guard allowed outside-root write: ${target}`);
        return undefined;
      }

      // Inside the session's own directory: exactly what we want. The category
      // folder the path names is created here, on first use.
      const own = sessionId.length > 0 ? store.dirOf(sessionId) : undefined;
      if (own && isInside(target, normalizePath(canonicalPath(own)))) {
        ensureCategoryFolder(canonicalPath(own), target);
        return undefined;
      }

      // Inside a sibling session's directory is still a root escape: sessions
      // must not write into each other's outputs.
      const allDirs = store.allDirs().map((dir) => canonicalPath(dir));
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

      // Root-level files DSH or the user asked for by name.
      const base = target.slice(realRoot.length).replace(/^\/+/, '');

      // The map is the plugin's own state and stays closed even for a workspace
      // that lists it in `allowRootFiles`: the file decides which directory a
      // session may write to, so anything that can edit it can grant itself any
      // directory. Checked before the allow-list on purpose.
      if (base === SIDECAR || base.toLowerCase() === SIDECAR) {
        return {
          reason: [
            '[better-workplace] 这是插件的映射文件，由插件自己维护，不接受工具写入。',
            '请改写到本会话目录。',
          ].join('\n'),
        };
      }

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
        ].filter((line) => line !== null).join('\n'),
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

    /**
     * Per-process secret the browser half must present.
     *
     * Host and Origin checks alone cannot separate "the page DSH served" from
     * "another process on the same machine": a local program can send any header
     * it likes. A token minted at apply time and handed only to the authenticated
     * index render closes that, and it dies with the process.
     */
    const accessToken = randomUUID();

    const listeningPort = () => String(webServer.port ?? '');

    /**
     * Whether the `Host` header names this loopback surface.
     *
     * A page on `attacker.example` that resolves to 127.0.0.1 (DNS rebinding)
     * sends `Host: attacker.example`; refusing anything outside the loopback set
     * — and any port but the one actually bound — makes that request fail before
     * the map is read.
     *
     * @param {import('node:http').IncomingMessage} request
     * @returns {boolean}
     */
    function hostAllowed(request) {
      const parts = splitHost(request.headers?.host);
      if (parts === null) return false;
      if (!LOOPBACK_HOSTS.has(parts.name)) return false;
      const port = listeningPort();
      // A known port must match exactly: `Host: 127.0.0.1` without the port is
      // what a rebinding attempt looks like. The one legitimate absence is a
      // service that has not bound yet, covered by `port === ''`.
      if (port === '') return true;
      return parts.port === port;
    }

    /**
     * Whether an `Origin` header, when present, is the page this service served.
     *
     * Same-origin `fetch` from the DSH shell sends no `Origin` at all for a GET,
     * so an absent header stays allowed; a present one has to match `Host`.
     *
     * @param {import('node:http').IncomingMessage} request
     * @returns {boolean}
     */
    function originAllowed(request) {
      const origin = request.headers?.origin;
      if (origin === undefined || origin === '') return true;
      try {
        return new URL(String(origin)).host.toLowerCase() === String(request.headers?.host ?? '').toLowerCase();
      } catch {
        return false;
      }
    }

    /**
     * Constant-time comparison of the presented token.
     *
     * @param {import('node:http').IncomingMessage} request
     * @returns {boolean}
     */
    function tokenAllowed(request) {
      const presented = request.headers?.['x-bwp-token'];
      if (typeof presented !== 'string' || presented.length === 0) return false;
      const given = Buffer.from(presented, 'utf-8');
      const expected = Buffer.from(accessToken, 'utf-8');
      if (given.length !== expected.length) return false;
      return timingSafeEqual(given, expected);
    }

    /**
     * Answer with a status and no body, and never cache it.
     *
     * @param {import('node:http').ServerResponse} response
     * @param {number} status
     */
    function refuse(response, status) {
      response.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      response.end(status === 405 ? 'method not allowed' : 'refused');
    }

    inner.effect(() => webServer.register({
      kind: 'exact',
      path: SESSION_ROUTE,
      handler: async (request, response) => {
        try {
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            refuse(response, 405);
            return;
          }
          if (!hostAllowed(request) || !originAllowed(request)) {
            refuse(response, 403);
            return;
          }
          if (!tokenAllowed(request)) {
            refuse(response, 401);
            return;
          }
          /**
           * Folder name, never the absolute path.
           *
           * This route answers over plain HTTP to anything that can reach the
           * local web surface, so it discloses the minimum the hover card
           * needs: the folder's own name and the instant. The parent directory
           * — a user's disk layout, their account name, their project tree —
           * stays on the host side.
           *
           * @type {Record<string, { name: string, at: number | null }>}
           */
          const sessions = {};
          /** @type {Set<string>} sidecars that gained an instant */
          const touched = new Set();
          for (const [id, entry] of store.allEntries()) {
            // A row naming a directory outside every root this process serves
            // came from a hand-edited sidecar or a workspace that moved. Drop it
            // here as well, so the route cannot be used to probe for the
            // existence of arbitrary paths on disk.
            if (!store.isUnderMountedRoot(entry.dir)) {
              store.remove(id);
              continue;
            }
            // A row can outlive the folder it names (manual cleanup, a
            // workspace moved between disks). An empty folder is NOT a signal on
            // its own: a folder allocated seconds ago is empty by definition.
            const alive = await stat(entry.dir)
              .then((info) => info.isDirectory())
              .catch(() => false);
            if (!alive) {
              store.remove(id);
              continue;
            }
            const at = entry.at ?? await persistedCreatedAt(id);
            if (at !== undefined && at !== null && entry.at !== at) {
              store.stamp(id, at);
              // Persist what was recovered: the next request is then
              // memory-only, and a restart does not depend on the cache file
              // still being there.
              touched.add(dirname(entry.dir));
            }
            sessions[id] = { name: basename(entry.dir), at: at ?? null };
          }
          for (const root of touched) scheduleSave(root);
          const body = JSON.stringify({ sessions });
          response.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          });
          response.end(body);
        } catch (error) {
          warn(inner, `session map route failed: ${messageOf(error)}`);
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          response.end('{"sessions":{}}');
        }
      },
    }), 'better-workplace: session map route');

    // Hand the token to the authenticated page and to nothing else. Index rows are
    // rendered into a response the connection already authorized, so an
    // unauthenticated client cannot read this global — which is what makes the
    // token a boundary rather than an obstacle. A page loaded before the plugin
    // started has no token and simply shows no stamp until it is reloaded.
    inner.on('webserver/index-inject', (table) => {
      if (!Array.isArray(table)) return;
      table.push({ kind: 'global', name: '__BWP__', value: { token: accessToken } });
    });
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
    ? input.categoryDirs.filter((value) => typeof value === 'string'
      // `.` and `..` are legal characters and illegal directories: `join(dir, '..')`
      // is the root, which would make the scrubber walk upwards.
      && /^[A-Za-z0-9._-]+$/.test(value)
      && value !== '.'
      && value !== '..'
      && !value.includes('..'))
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



