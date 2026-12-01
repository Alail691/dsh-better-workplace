/**
 * Harness for the plugin, without DSH.
 *
 * A minimal Context stand-in mounts the real plugin and drives the same events
 * DSH dispatches, so directory creation, renaming, prompt rendering and guard
 * decisions can be asserted in milliseconds instead of restarting the app.
 *
 * Run: node test/harness.mjs
 */

import { mkdtemp, rm, mkdir, writeFile, readdir, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const pluginUrl = pathToFileURL(join(import.meta.dirname, '..', 'index.js')).href;

/** @type {string[]} */
const results = [];

/** Listening port the fake web server reports. */
const TEST_PORT = 53995;

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

/**
 * Build a fake Context exposing exactly the surface the plugin touches.
 *
 * @param {string} root workplace root the plugin should adopt
 * @param {{ webServer?: boolean }} [options] `webServer: false` models a carrier
 *   with no HTTP surface: the service never materializes, so `ctx.inject()`
 *   must simply never call its callback.
 */
function makeContext(root, options = {}) {
  const hasWebServer = options.webServer !== false;
  /** @type {Map<string, Function[]>} */
  const handlers = new Map();
  /** @type {Map<string, Function>} */
  const contexts = new Map();
  /** @type {Array<Function>} */
  const guards = [];
  /** @type {Array<Function>} */
  const effects = [];
  /** @type {Array<{ kind: string, path: string, handler: Function }>} */
  const routes = [];

  /**
   * The token currently offered to the page, read the host's way.
   *
   * @returns {string}
   */
  function indexToken() {
    const table = [];
    for (const handler of handlers.get('webserver/index-inject') ?? []) handler(table, undefined);
    const row = table.find((entry) => entry.kind === 'global' && entry.name === '__BWP__');
    return typeof row?.value?.token === 'string' ? row.value.token : '';
  }

  const ctx = {
    /** Used by `fetchRoute` to model the legitimate caller. */
    __token: indexToken,
    logger: { warn() {}, info() {} },
    /** Cordis service lookup, used for the optional dependencies. */
    get(name) {
      if (name === 'workingDirectory') return { defaultDirectory: root, get: () => root };
      // The real service is not on `ctx` at apply time: probing must fail so
      // the plugin is forced to use `ctx.inject()`, exactly like DSH does.
      return undefined;
    },
    /**
     * Cordis `ctx.inject()`: start a child plugin once the dependencies exist.
     * Here the child receives a scope that actually carries the service.
     */
    inject(inject, callback) {
      const names = Array.isArray(inject) ? inject : Object.keys(inject ?? {});
      if (!hasWebServer || !names.includes('webServer')) return () => {};
      const inner = {
        ...ctx,
        webServer: {
          // The listening port the route compares `Host` against.
          port: TEST_PORT,
          register(route) {
            routes.push(route);
            return () => {};
          },
        },
      };
      callback(inner);
      return () => {};
    },
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    systemPrompt: {
      context(spec) {
        contexts.set(spec.name, spec.text);
        return () => {};
      },
      section() { return () => {}; },
    },
    tools: {
      guard(fn) {
        guards.push(fn);
        return () => {};
      },
    },
    effect(fn) {
      const disposer = fn();
      effects.push(disposer);
      return () => {};
    },
  };

  return {
    ctx,
    /** Emit like DSH: every listener runs, errors are the plugin's problem. */
    async emit(event, ...args) {
      if (event === 'session/event' && args[1]?.type === 'user/message') {
        args[0]?.__log?.push(args[1].data);
      }
      for (const handler of handlers.get(event) ?? []) {
        await handler(...args);
      }
    },
    /** Render the plugin's context contribution for one agent. */
    renderContext(agent) {
      const text = contexts.get('better-workplace:session-workspace');
      return typeof text === 'function' ? text({ agent, scope: agent }) : String(text ?? '');
    },
    /** Ask every guard, first denial wins (mirrors tools.guard semantics). */
    guard(execution) {
      for (const fn of guards) {
        const verdict = fn(execution);
        if (verdict !== undefined && verdict !== null) {
          return typeof verdict === 'string' ? { reason: verdict } : verdict;
        }
      }
      return undefined;
    },
    /** Registered HTTP routes, for the browser half's map. */
    routes,
    /**
     * The token the plugin hands to the authenticated page.
     *
     * Collected exactly the way the host does it: emit `webserver/index-inject`
     * with a table and read back the global row.
     *
     * @returns {string}
     */
    indexToken() {
      return indexToken();
    },
    /**
     * Call one registered route and collect its JSON body.
     *
     * Defaults model the legitimate caller: GET from the page DSH served, with
     * the injected token. Tests override `headers` or `method` to model an
     * attacker.
     *
     * @param {string} path
     * @param {{ method?: string, headers?: Record<string, string> }} [options]
     * @returns {Promise<any>}
     */
    async fetchRoute(path, options = {}) {
      const route = routes.find((entry) => entry.path === path);
      if (!route) throw new Error(`no route ${path}`);
      const method = options.method ?? 'GET';
      const headers = options.headers ?? { host: `127.0.0.1:${TEST_PORT}`, 'x-bwp-token': ctx.__token() };
      return new Promise((resolve, reject) => {
        let status = 0;
        const sent = [];
        const chunks = [];
        const response = {
          writeHead(code) { status = code; return this; },
          end(chunk) {
            if (chunk) chunks.push(String(chunk));
            try {
              const text = chunks.join('') || '{}';
              let body;
              try { body = JSON.parse(text); } catch { body = text; }
              resolve({ status, body, headers: sent });
            } catch (error) {
              reject(error);
            }
          },
        };
        Promise.resolve(route.handler({ method, url: path, headers }, response))
          .catch(reject);
      });
    },
  };
}

/**
 * @param {string} id
 * @param {{ cwd?: string, createdAt?: number, parentSession?: string, spoken?: number }} [header]
 */
function makeSession(id, header = {}) {
  const { spoken = 0, ...rest } = header;
  const log = Array.from({ length: spoken }, (_, at) => ({ source: { kind: 'user' }, content: [{ type: 'text', text: `msg ${at}` }] }));
  return {
    id,
    header: { id, createdAt: Date.now(), ...rest },
    deriveMessages() {
      return log;
    },
    snapshotEvents() {
      return log.map((message) => ({ type: 'user/message', data: message }));
    },
    __log: log,
  };
}

/**
 * @param {object} session
 * @param {string} text
 */
function userMessageEvent(session, text, at) {
  return {
    type: 'user/message',
    // DSH stamps every event with its own `time`; that instant is what names
    // the directory, so a case can pin it.
    time: Number(at) || Number(session?.header?.createdAt) || Date.now(),
    data: {
      id: 'msg-1',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    },
  };
}

/** @param {string} dir */
async function listDirs(dir) {
  const names = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return names.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

async function main() {
  const sandbox = await mkdtemp(join(tmpdir(), 'bwp-'));

  try {
    // ── Case 1: the first message is what allocates the directory ──────
    {
      const root = join(sandbox, 'case1');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { guardEnabled: true });

      // Local-time construction keeps the expectation timezone-independent.
      const opened = new Date(2026, 2, 4, 5, 6, 7).getTime();
      const spoke = new Date(2026, 2, 4, 8, 9, 10).getTime();
      const session = makeSession('sess-alpha', { cwd: root, createdAt: opened });

      await harness.emit('session/created', session);
      await new Promise((r) => setTimeout(r, 50));

      const drafted = await listDirs(root);
      check('an opened draft allocates no directory', drafted.length === 0, drafted.join(','));
      const waiting = harness.renderContext({ id: 'sess-alpha', session });
      check('an opened draft is told the directory is not there yet', waiting.includes('还没有产出目录'), '');

      await harness.emit('session/event', session, userMessageEvent(session, '帮我写一个 Python 爬虫抓取商品数据', spoke));
      await new Promise((r) => setTimeout(r, 80));

      const afterCreate = await listDirs(root);
      check('the first message allocates exactly one directory', afterCreate.length === 1, afterCreate.join(','));
      check(
        'the directory is named after the message, not the draft',
        afterCreate[0] === '20260304080910',
        afterCreate[0],
      );

      const categories = await listDirs(join(root, afterCreate[0]));
      check('no category folders are created up front', categories.length === 0, categories.join(','));

      await harness.emit('session/event', session, userMessageEvent(session, '再补一个导出 CSV 的功能', spoke + 60000));
      await new Promise((r) => setTimeout(r, 80));
      const afterSecond = await listDirs(root);
      check(
        'a later message does not rename the directory',
        afterSecond.length === 1 && afterSecond[0] === afterCreate[0],
        afterSecond.join(','),
      );

      const prompt = harness.renderContext({ id: 'sess-alpha', session });
      check('prompt names the session directory', prompt.includes(afterCreate[0]), '');
      check('prompt does not leak the absolute path', !prompt.includes(root), '');
      check('prompt lists the categories', prompt.includes('src/') && prompt.includes('docs/'), '');
      check('the draft rule is stated once', prompt.split('一次性草稿放').length === 2, '');
    }

    /**
     * Identity of a directory, the way the plugin records it.
     *
     * Recycling only removes a folder whose row still proves it names the
     * directory the plugin created, so a fixture that expects recycling has to
     * carry one — exactly as a real row does after creation.
     *
     * @param {string} dir
     */
    async function seedIdent(dir) {
      const { identityOf } = await import('../lib/session-store.js');
      const { stat } = await import('node:fs/promises');
      return identityOf(await stat(dir));
    }

    // ── Case 1a: an empty folder left by an abandoned draft is recycled ──
    {
      const root = join(sandbox, 'case1a');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);

      // A stale row plus an empty folder, exactly what an earlier version left
      // behind when a draft was opened and never used.
      const stale = join(root, '20260101000000');
      await Promise.all(['docs', 'src', 'data', 'assets', 'tmp'].map((c) => mkdir(join(stale, c), { recursive: true })));
      await writeFile(
        join(root, '.dsh-better-workplace.json'),
        JSON.stringify({
          'sess-stale': {
            dir: stale,
            auto: true,
            at: new Date(2026, 0, 1).getTime(),
            ident: await seedIdent(stale),
          },
        }),
        'utf-8',
      );

      const harness = makeContext(root);
      plugin.apply(harness.ctx, { guardEnabled: true });
      const spoke = new Date(2026, 2, 4, 9, 30, 0).getTime();
      const session = makeSession('sess-stale', { cwd: root, createdAt: new Date(2026, 0, 1).getTime() });

      // The abandoned draft is handed back by DSH; adoption must drop the shell
      // before the first message decides the name.
      await harness.emit('session/created', session);
      await new Promise((r) => setTimeout(r, 100));
      const afterAdopt = await listDirs(root);
      check('adopting a draft recycles its empty shell', !afterAdopt.includes('20260101000000'), afterAdopt.join(','));

      await harness.emit('session/event', session, userMessageEvent(session, '开始真正的工作', spoke));
      await new Promise((r) => setTimeout(r, 100));

      const dirs = await listDirs(root);
      check('the abandoned folder is gone', !dirs.includes('20260101000000'), dirs.join(','));
      check('the real message names a fresh folder', dirs.includes('20260304093000'), dirs.join(','));

      const { dirOf } = await import('../lib/session-store.js');
      check('the mapping points at the fresh folder', dirOf('sess-stale')?.endsWith('20260304093000'), dirOf('sess-stale'));
    }

    // ── Case 1g: a row that cannot prove ownership keeps its folder ─────
    {
      const root = join(sandbox, 'case1g');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);

      // Shaped exactly like a plugin row, but with no identity: a hand-edited
      // sidecar, or a row carried over from another machine. Empty and correctly
      // named, so only the ownership check can tell it apart from a draft shell.
      const foreign = join(root, '20260101000000');
      await Promise.all(
        ['docs', 'src', 'data', 'assets', 'tmp'].map((c) => mkdir(join(foreign, c), { recursive: true })),
      );
      await writeFile(
        join(root, '.dsh-better-workplace.json'),
        JSON.stringify({ 'sess-foreign': { dir: foreign, auto: true, at: new Date(2026, 0, 1).getTime() } }),
        'utf-8',
      );

      const harness = makeContext(root);
      plugin.apply(harness.ctx, { guardEnabled: true });
      const session = makeSession('sess-foreign', { cwd: root, createdAt: new Date(2026, 0, 1).getTime() });
      await harness.emit('session/created', session);
      await new Promise((r) => setTimeout(r, 120));

      const dirs = await listDirs(root);
      check('an unproven folder is left on disk', dirs.includes('20260101000000'), dirs.join(','));
      const { get } = await import('../lib/session-store.js');
      check('an unproven row is dropped from the map', get('sess-foreign') === undefined);
    }

    // ── Case 1b: a folder with real files is never recycled ─────────────
    {
      const root = join(sandbox, 'case1c');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);

      const kept = join(root, '20260101000000');
      await mkdir(join(kept, 'src'), { recursive: true });
      await writeFile(join(kept, 'src', 'work.py'), 'print(1)', 'utf-8');
      await writeFile(
        join(root, '.dsh-better-workplace.json'),
        JSON.stringify({ 'sess-keep': { dir: kept, auto: true, at: new Date(2026, 0, 1).getTime() } }),
        'utf-8',
      );

      const harness = makeContext(root);
      plugin.apply(harness.ctx, { guardEnabled: true });
      const session = makeSession('sess-keep', { cwd: root, createdAt: new Date(2026, 0, 1).getTime() });
      await harness.emit('session/event', session, userMessageEvent(session, '继续之前的工作', new Date(2026, 2, 4, 10, 0, 0).getTime()));
      await new Promise((r) => setTimeout(r, 100));

      const dirs = await listDirs(root);
      check('a folder holding files survives', dirs.includes('20260101000000'), dirs.join(','));
      check('no second folder is allocated', dirs.length === 1, dirs.join(','));
    }

    // ── Case 1d: closing an unused draft removes its folder ─────────────
    {
      const root = join(sandbox, 'case1d');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);

      const shell = join(root, '20260101000000');
      await Promise.all(['docs', 'src'].map((c) => mkdir(join(shell, c), { recursive: true })));
      await writeFile(
        join(root, '.dsh-better-workplace.json'),
        JSON.stringify({
          'sess-gone': {
            dir: shell,
            auto: true,
            at: new Date(2026, 0, 1).getTime(),
            ident: await seedIdent(shell),
          },
        }),
        'utf-8',
      );

      const harness = makeContext(root);
      plugin.apply(harness.ctx, { guardEnabled: true });
      const session = makeSession('sess-gone', { cwd: root, createdAt: new Date(2026, 0, 1).getTime() });

      await harness.emit('session/created', session);
      await new Promise((r) => setTimeout(r, 80));
      await harness.emit('session/disposed', session);
      await new Promise((r) => setTimeout(r, 80));

      const left = await listDirs(root);
      check('a draft closed without a message leaves no folder', left.length === 0, left.join(','));
    }

    // ── Case 1e: a closed draft that was spoken to keeps its folder ─────
    {
      const root = join(sandbox, 'case1e');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);
      const harness = makeContext(root);
      plugin.apply(harness.ctx, { guardEnabled: true });
      const spoke = new Date(2026, 2, 4, 12, 0, 0).getTime();
      const session = makeSession('sess-used', { cwd: root, createdAt: new Date(2026, 0, 1).getTime() });

      await harness.emit('session/created', session);
      await harness.emit('session/event', session, userMessageEvent(session, '做点正事', spoke));
      await new Promise((r) => setTimeout(r, 100));
      await harness.emit('session/disposed', session);
      await new Promise((r) => setTimeout(r, 80));

      const left = await listDirs(root);
      check('a used folder survives disposal', left.includes('20260304120000'), left.join(','));
    }

    // ── Case 1f: a restored draft never visits the creation events ──────
    {
      const root = join(sandbox, 'case1f');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);

      const shell = join(root, '20260101000000');
      await mkdir(join(shell, 'docs'), { recursive: true });
      await writeFile(
        join(root, '.dsh-better-workplace.json'),
        JSON.stringify({
          'sess-ghost': {
            dir: shell,
            auto: true,
            at: new Date(2026, 0, 1).getTime(),
            ident: await seedIdent(shell),
          },
        }),
        'utf-8',
      );

      const harness = makeContext(root);
      plugin.apply(harness.ctx, { guardEnabled: true });
      const session = makeSession('sess-ghost', { cwd: root, createdAt: new Date(2026, 0, 1).getTime() });

      // No session/created, no agent/created — only an assembly, which is what
      // a resumed conversation produces.
      const text = harness.renderContext({ id: 'sess-ghost', session });
      check('a resumed draft is not told about the old folder', text.includes('还没有产出目录'), '');
      await new Promise((r) => setTimeout(r, 120));
      const left = await listDirs(root);
      check('assembling a draft clears the stale folder', left.length === 0, left.join(','));
    }

    // ── Case 1b: semantic strategy is still available on request ────────
    {
      const root = join(sandbox, 'case1b');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { namingStrategy: 'semantic', namingScript: 'en' });

      const session = makeSession('sess-slug', { cwd: root });
      await harness.emit('session/created', session);
      await new Promise((r) => setTimeout(r, 40));
      const whileDraft = await listDirs(root);
      check('semantic mode allocates nothing for a draft', whileDraft.length === 0, whileDraft.join(','));

      await harness.emit('session/event', session, userMessageEvent(session, 'Build a python scraper for product data'));
      await new Promise((r) => setTimeout(r, 80));
      const afterRename = (await listDirs(root))[0];

      check('semantic mode names the folder with the message', afterRename !== undefined, String(afterRename));
      check('semantic name is an ascii kebab slug', /^[a-z0-9]+(-[a-z0-9]+)*$/.test(afterRename ?? ''), afterRename);
      const renamedCategories = await listDirs(join(root, afterRename));
      check('a renamed directory starts with no category folders', renamedCategories.length === 0, renamedCategories.join(','));
    }

    // ── Case 2: guard decisions ────────────────────────────────────────
    {
      const root = join(sandbox, 'case2');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { guardEnabled: true });

      const session = makeSession('sess-beta', { cwd: root });
      await harness.emit('session/created', session);
      await harness.emit('session/event', session, userMessageEvent(session, '整理一下笔记'));
      await new Promise((r) => setTimeout(r, 50));
      const dir = (await listDirs(root))[0];
      const agent = { id: 'sess-beta', session };

      const rootWrite = harness.guard({ name: 'write', arguments: { file_path: 'notes.md', content: 'x' }, agent });
      check('root write is denied', rootWrite !== undefined, rootWrite?.reason?.split('\n')[0]);

      const absRootWrite = harness.guard({ name: 'ops_write_file', arguments: { path: join(root, 'a.txt'), content: 'x' }, agent });
      check('absolute root write is denied', absRootWrite !== undefined);

      const insideWrite = harness.guard({ name: 'write', arguments: { file_path: join(dir, 'src', 'main.py'), content: 'x' }, agent });
      check('write inside own directory is allowed', insideWrite === undefined);

      // Category folders are created by the write that needs them — and only
      // that one. A conversation that never produced a document keeps no empty
      // `docs/` behind.
      const afterGuard = await listDirs(join(root, dir));
      check('the category folder of the write exists now', afterGuard.includes('src'), afterGuard.join(','));
      check('no other category folder was created', afterGuard.length === 1, afterGuard.join(','));

      const relInside = harness.guard({ name: 'write', arguments: { file_path: `${dir}/data/t.csv`, content: 'x' }, agent });
      check('relative-style path inside own directory is allowed', relInside === undefined);
      const secondCategory = await listDirs(join(root, dir));
      check(
        'the second category appears only when written to',
        secondCategory.sort().join(',') === 'data,src',
        secondCategory.join(','),
      );

      // A path that names the category folder itself creates nothing extra, and
      // a file directly in the session directory belongs to no category.
      harness.guard({ name: 'write', arguments: { file_path: join(dir, 'tmp', 'note.txt'), content: 'x' }, agent });
      harness.guard({ name: 'write', arguments: { file_path: join(dir, 'loose.txt'), content: 'x' }, agent });
      const thirdCategory = await listDirs(join(root, dir));
      check(
        'only categories that were written into exist',
        thirdCategory.sort().join(',') === 'data,src,tmp',
        thirdCategory.join(','),
      );

      const outsideRoot = harness.guard({ name: 'write', arguments: { file_path: 'C:/Temp/other.txt', content: 'x' }, agent });
      check('write outside the workplace is allowed', outsideRoot === undefined);

      // The sidecar is this plugin's own control plane: a tool that could rewrite
      // it could point a session at any directory on the disk.
      const sidecar = harness.guard({ name: 'write', arguments: { file_path: '.dsh-better-workplace.json', content: '{}' }, agent });
      check('the sidecar cannot be rewritten through the tools', sidecar !== undefined);

      const readOnly = harness.guard({ name: 'read', arguments: { file_path: 'notes.md' }, agent });
      check('read of root is allowed', readOnly === undefined);

      const bash = harness.guard({ name: 'ops_bash', arguments: { command: 'echo hi > a.txt' }, agent });
      check('shell tool is not intercepted', bash === undefined);

      // The workspace usually contains directories that predate the plugin —
      // a checkout, a notes folder. Those are the user's own structure and must
      // stay writable; only the shallow root surface is policed.
      const preexisting = harness.guard({
        name: 'write',
        arguments: { file_path: join(root, 'my-project', 'notes.md'), content: 'x' },
        agent,
      });
      check('write inside a pre-existing project directory is allowed', preexisting === undefined);
    }

    // ── Case 3: sibling-session directory is protected ─────────────────
    {
      const root = join(sandbox, 'case3');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { guardEnabled: true });

      const one = makeSession('sess-one', { cwd: root });
      const two = makeSession('sess-two', { cwd: root });
      await harness.emit('session/created', one);
      await harness.emit('session/created', two);
      await harness.emit('session/event', one, userMessageEvent(one, 'first task', new Date(2026, 2, 4, 11, 0, 0).getTime()));
      await harness.emit('session/event', two, userMessageEvent(two, 'second task', new Date(2026, 2, 4, 11, 0, 1).getTime()));
      await new Promise((r) => setTimeout(r, 60));

      const dirs = await listDirs(root);
      check('two sessions get two directories', dirs.length === 2, dirs.join(','));

      // Ask the store which directory belongs to which session: readdir order
      // is not the creation order, and guessing would make this case flaky.
      const { dirOf } = await import('../lib/session-store.js');
      const ownOne = dirOf('sess-one');
      const ownTwo = dirOf('sess-two');
      check('both sessions have distinct mappings', Boolean(ownOne && ownTwo && ownOne !== ownTwo));

      const intoSibling = harness.guard({
        name: 'write',
        arguments: { file_path: join(ownTwo, 'src', 'x.py'), content: 'x' },
        agent: { id: 'sess-one', session: one },
      });
      check('writing into another session directory is denied', intoSibling !== undefined);
    }

    // ── Case 4: subagent shares the parent directory ───────────────────
    {
      const root = join(sandbox, 'case4');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { guardEnabled: true });

      const parent = makeSession('sess-parent', { cwd: root });
      await harness.emit('session/created', parent);
      await harness.emit('session/event', parent, userMessageEvent(parent, 'delegate the work'));
      await new Promise((r) => setTimeout(r, 50));
      const parentDir = (await listDirs(root))[0];

      const child = makeSession('sess-child', { cwd: root, parentSession: 'sess-parent' });
      await harness.emit('agent/created', { agent: { id: 'sess-child', session: child }, source: 'subagent' });
      await new Promise((r) => setTimeout(r, 50));

      const dirs = await listDirs(root);
      check('subagent does not create a second directory', dirs.length === 1, dirs.join(','));
      const childWrite = harness.guard({
        name: 'write',
        arguments: { file_path: join(root, parentDir, 'src', 'child.py'), content: 'x' },
        agent: { id: 'sess-child', session: child },
      });
      check('subagent may write in the shared directory', childWrite === undefined);
    }

    // ── Case 5: guard disabled ────────────────────────────────────────
    {
      const root = join(sandbox, 'case5');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { guardEnabled: false });

      const session = makeSession('sess-off', { cwd: root });
      await harness.emit('session/created', session);
      await harness.emit('session/event', session, userMessageEvent(session, 'anything'));
      await new Promise((r) => setTimeout(r, 40));
      const verdict = harness.guard({ name: 'write', arguments: { file_path: 'x.md' }, agent: { id: 'sess-off', session } });
      check('guardEnabled:false installs no guard', verdict === undefined);
      check('directory still created with guard off', (await listDirs(root)).length === 1);
    }

    // ── Case 6: sidecar round-trip ────────────────────────────────────
    {
      const root = join(sandbox, 'case6');
      await mkdir(root, { recursive: true });
      const first = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(first.ctx, {});
      const session = makeSession('sess-restore', { cwd: root });
      await first.emit('session/created', session);
      await first.emit('session/event', session, userMessageEvent(session, 'remember this folder'));
      await new Promise((r) => setTimeout(r, 1800)); // let the debounced save flush

      const sidecarRaw = await stat(join(root, '.dsh-better-workplace.json')).then(() => true).catch(() => false);
      check('sidecar written', sidecarRaw);

      // Second mount in the same process re-reads the sidecar synchronously.
      const before = await listDirs(root);
      const second = makeContext(root);
      plugin.apply(second.ctx, {});
      const again = makeSession('sess-restore', { cwd: root, spoken: 1 });
      await second.emit('session/created', again);
      await new Promise((r) => setTimeout(r, 60));
      const after = await listDirs(root);
      check('restored session reuses its directory', before.length === after.length, after.join(','));
    }

    // ── Case 7: two workplace roots keep separate sidecars ────────────
    {
      const rootA = join(sandbox, 'case7a');
      const rootB = join(sandbox, 'case7b');
      await mkdir(rootA, { recursive: true });
      await mkdir(rootB, { recursive: true });
      const plugin = await import(pluginUrl);

      const mountA = makeContext(rootA);
      plugin.apply(mountA.ctx, { workplaceRoot: rootA });
      const sessionA = makeSession('sess-root-a', { cwd: rootA });
      await mountA.emit('session/created', sessionA);
      await mountA.emit('session/event', sessionA, userMessageEvent(sessionA, 'root a work'));
      await new Promise((r) => setTimeout(r, 80));

      // Mounting the second root re-reads its own sidecar; the merge must not
      // wipe the rows root A already registered.
      const mountB = makeContext(rootB);
      plugin.apply(mountB.ctx, { workplaceRoot: rootB });
      const sessionB = makeSession('sess-root-b', { cwd: rootB });
      await mountB.emit('session/created', sessionB);
      await mountB.emit('session/event', sessionB, userMessageEvent(sessionB, 'root b work'));
      await new Promise((r) => setTimeout(r, 80));

      const sidecarA = JSON.parse(await readFile(join(rootA, '.dsh-better-workplace.json'), 'utf-8'));
      const sidecarB = JSON.parse(await readFile(join(rootB, '.dsh-better-workplace.json'), 'utf-8'));
      check('root A sidecar keeps its session', 'sess-root-a' in sidecarA, Object.keys(sidecarA).join(','));
      check('root A sidecar excludes the other root', !('sess-root-b' in sidecarA), Object.keys(sidecarA).join(','));
      check('root B sidecar keeps its session', 'sess-root-b' in sidecarB, Object.keys(sidecarB).join(','));
      check('root B sidecar excludes the other root', !('sess-root-a' in sidecarB), Object.keys(sidecarB).join(','));
    }

    // ── Case 8: the browser half's session→folder route ───────────────
    {
      const root = join(sandbox, 'case8');
      await mkdir(root, { recursive: true });
      const plugin = await import(pluginUrl);

      const mount = makeContext(root);
      plugin.apply(mount.ctx, { workplaceRoot: root });

      const route = mount.routes.find((entry) => entry.path === '/better-workplace/api/sessions');
      check('registers the session map route', Boolean(route), route?.path);
      check('route is exact', route?.kind === 'exact', route?.kind);

      const began = new Date(2026, 2, 4, 5, 6, 7).getTime();
      const hoverSession = makeSession('sess-hover', { cwd: root, createdAt: began });
      await mount.emit('session/created', hoverSession);
      await mount.emit('session/event', hoverSession, userMessageEvent(hoverSession, 'show me the time', began));
      const answered = await mount.fetchRoute('/better-workplace/api/sessions');
      const row = answered.body?.sessions?.['sess-hover'];
      const name = row?.name;
      check('route answers 200', answered.status === 200, String(answered.status));
      check('route reports the session folder', typeof name === 'string' && name.length > 0, name);
      check('route folder name is the datetime form', name === '20260304050607', name);
      // The answer crosses an HTTP surface, so it must not carry the directory
      // the folder lives in — that path is the user's own disk layout.
      check(
        'route does not disclose the absolute path',
        !JSON.stringify(answered.body).includes(root),
        JSON.stringify(answered.body).slice(0, 120),
      );
      // The instant travels with the path: a semantic name has no digits, so the
      // client cannot recover the time from the folder name alone.
      check('route publishes the creation instant', row?.at === began, String(row?.at));

      // ── Case 8b: a semantic folder still gets an absolute stamp ─────
      const semanticRoot = join(sandbox, 'case8b');
      await mkdir(semanticRoot, { recursive: true });
      const semanticMount = makeContext(semanticRoot);
      plugin.apply(semanticMount.ctx, { workplaceRoot: semanticRoot, namingStrategy: 'semantic', namingScript: 'en' });
      const semanticStart = new Date(2026, 2, 4, 5, 6, 7).getTime();
      const slugSession = makeSession('sess-slug-route', { cwd: semanticRoot, createdAt: semanticStart });
      await semanticMount.emit('session/created', slugSession);
      await semanticMount.emit('session/event', slugSession, userMessageEvent(slugSession, 'build a python scraper', semanticStart));
      const semanticAnswer = await semanticMount.fetchRoute('/better-workplace/api/sessions');
      const semanticRow = semanticAnswer.body?.sessions?.['sess-slug-route'];
      check('semantic folder keeps its instant', semanticRow?.at === semanticStart, String(semanticRow?.at));
      check(
        'semantic folder name is the slug, not digits',
        !/^\d{14}$/.test(semanticRow?.name ?? ''),
        semanticRow?.name,
      );

      // ── Case 8c: a row written by an older version recovers its instant ──
      // Restored sessions never visit the events that would backfill `at`, so
      // the route reads DSH's own projection cache for the sessions it does not
      // know the instant of.
      const legacyRoot = join(sandbox, 'case8c');
      const legacyDir = join(legacyRoot, '2026-11-30-abc123');
      await mkdir(legacyDir, { recursive: true });
      const legacyAt = new Date(2026, 10, 30, 14, 44, 6).getTime();
      const fakeHome = join(sandbox, 'dshhome');
      const cacheDir = join(fakeHome, 'storages', 'session_projcache', 'sessions');
      await mkdir(cacheDir, { recursive: true });
      await writeFile(
        join(cacheDir, 'sess-legacy.json'),
        JSON.stringify({ version: 1, record: { identity: { formatVersion: 1, createdAt: legacyAt, cwd: legacyRoot, isSeeded: false, inheritedEventCount: 0 }, rows: {} } }),
        'utf-8',
      );
      await writeFile(
        join(legacyRoot, '.dsh-better-workplace.json'),
        JSON.stringify({ 'sess-legacy': { dir: legacyDir, auto: false } }),
        'utf-8',
      );
      const previousHome = process.env.DSH_HOME;
      process.env.DSH_HOME = fakeHome;
      const legacyMount = makeContext(legacyRoot);
      plugin.apply(legacyMount.ctx, { workplaceRoot: legacyRoot });
      const legacyAnswer = await legacyMount.fetchRoute('/better-workplace/api/sessions');
      if (previousHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previousHome;
      const legacyRow = legacyAnswer.body?.sessions?.['sess-legacy'];
      check('a legacy row recovers its instant from the DSH cache', legacyRow?.at === legacyAt, String(legacyRow?.at));

      // The recovered instant is written back, so a restart no longer depends
      // on the projection cache still holding that row.
      await new Promise((r) => setTimeout(r, 1700));
      const legacySidecar = JSON.parse(await readFile(join(legacyRoot, '.dsh-better-workplace.json'), 'utf-8'));
      check('the recovered instant is persisted', legacySidecar['sess-legacy']?.at === legacyAt, String(legacySidecar['sess-legacy']?.at));

      // A host without an HTTP surface must still mount: the route is probed,
      // never injected, so a missing webServer leaves the guard intact.
      const noServer = makeContext(root, { webServer: false });
      plugin.apply(noServer.ctx, { workplaceRoot: root, guardEnabled: true });
      check('mounts without a webServer', noServer.guard({ name: 'write', arguments: { file_path: join(root, 'stray.txt') } }) !== undefined);
      check('registers no route without a webServer', noServer.routes.length === 0, String(noServer.routes.length));

      // ── Case 9: deletion and disclosure are both fenced ─────────────
      // The plugin removes folders, writes a sidecar, and answers one HTTP
      // route. Each of those is bounded so a hostile first message, a hand
      // edited sidecar, or an unrelated client cannot reach past the workplace.

      // 9a: a message engineered to look like a path never becomes one.
      const hostileRoot = join(sandbox, 'case9a');
      await mkdir(hostileRoot, { recursive: true });
      const hostileMount = makeContext(hostileRoot);
      plugin.apply(hostileMount.ctx, { workplaceRoot: hostileRoot, namingStrategy: 'semantic', namingScript: 'en' });
      const hostileAt = new Date(2026, 2, 4, 10, 0, 0).getTime();
      const hostileSession = makeSession('sess-hostile', { cwd: hostileRoot, createdAt: hostileAt });
      await hostileMount.emit('session/created', hostileSession);
      await hostileMount.emit(
        'session/event',
        hostileSession,
        userMessageEvent(hostileSession, '..\\..\\windows\\system32 and .. / .. /', hostileAt),
      );
      const hostileAnswer = await hostileMount.fetchRoute('/better-workplace/api/sessions');
      const hostileName = hostileAnswer.body?.sessions?.['sess-hostile']?.name;
      // Whatever survives that message must be a plain folder name: no separator,
      // no parent hop, no drive letter.
      check(
        'a path-like message never becomes a path',
        typeof hostileName === 'string' && hostileName.length > 0 && !/[\\/:*?"<>|]/.test(hostileName),
        hostileName,
      );

      // 9b: a Windows device name is not a directory either.
      const deviceSession = makeSession('sess-device', { cwd: hostileRoot, createdAt: hostileAt });
      await hostileMount.emit('session/created', deviceSession);
      await hostileMount.emit('session/event', deviceSession, userMessageEvent(deviceSession, 'con', hostileAt));
      const deviceAnswer = await hostileMount.fetchRoute('/better-workplace/api/sessions');
      const deviceName = deviceAnswer.body?.sessions?.['sess-device']?.name;
      check('a reserved device name falls back to the datetime form', /^\d{14}(-\d+)?$/.test(deviceName ?? ''), deviceName);

      // 9c: an empty folder the user made by hand is not scaffolding, so the
      // directory that holds it survives.
      const keepRoot = join(sandbox, 'case9c');
      const keepDir = join(keepRoot, '20260101000000');
      await mkdir(join(keepDir, 'notes-i-made'), { recursive: true });
      await writeFile(join(keepRoot, '.dsh-better-workplace.json'), JSON.stringify({ 'sess-keep2': { dir: keepDir, auto: true } }), 'utf-8');
      const keepMount = makeContext(keepRoot);
      plugin.apply(keepMount.ctx, { workplaceRoot: keepRoot });
      await keepMount.emit('session/created', makeSession('sess-keep2', { cwd: keepRoot, spoken: 0 }));
      await new Promise((r) => setTimeout(r, 120));
      const keepAlive = await stat(keepDir).then(() => true).catch(() => false);
      check('a folder the user extended is never recycled', keepAlive === true, String(keepAlive));

      // 9d: a sidecar row pointing outside every known root is dropped, not
      // deleted — the plugin removes only what it created.
      const outsideTarget = join(sandbox, 'outside-empty');
      await mkdir(outsideTarget, { recursive: true });
      const strayRoot = join(sandbox, 'case9d');
      await mkdir(strayRoot, { recursive: true });
      await writeFile(
        join(strayRoot, '.dsh-better-workplace.json'),
        JSON.stringify({ 'sess-stray': { dir: outsideTarget, auto: true } }),
        'utf-8',
      );
      const strayMount = makeContext(strayRoot);
      plugin.apply(strayMount.ctx, { workplaceRoot: strayRoot });
      const strayAnswer = await strayMount.fetchRoute('/better-workplace/api/sessions');
      const strayAlive = await stat(outsideTarget).then(() => true).catch(() => false);
      check('a row outside the workplace is dropped', strayAnswer.body?.sessions?.['sess-stray'] === undefined);
      check('a directory the plugin did not create is never removed', strayAlive === true, String(strayAlive));

      // 9e: the sidecar is owner-only where the platform has modes. Checked on a
// file the plugin itself wrote — a fixture written by the test carries the
// default mode and would prove nothing.
      if (process.platform !== 'win32') {
        const modeRoot = join(sandbox, 'case9e');
        await mkdir(modeRoot, { recursive: true });
        const modeMount = makeContext(modeRoot);
        plugin.apply(modeMount.ctx, { workplaceRoot: modeRoot });
        const modeAt = new Date(2026, 2, 4, 11, 0, 0).getTime();
        const modeSession = makeSession('sess-mode', { cwd: modeRoot, createdAt: modeAt });
        await modeMount.emit('session/created', modeSession);
        await modeMount.emit('session/event', modeSession, userMessageEvent(modeSession, 'hello there', modeAt));
        await new Promise((r) => setTimeout(r, 200));
        const mode = (await stat(join(modeRoot, '.dsh-better-workplace.json'))).mode & 0o777;
        check('the sidecar is owner-only', mode === 0o600, mode.toString(8));
      }
    }
    // ── Case 10: the map route is authenticated ────────────────────────
    {
      const root = join(sandbox, 'case10');
      await mkdir(root, { recursive: true });
      const harness = makeContext(root);
      const plugin = await import(pluginUrl);
      plugin.apply(harness.ctx, { guardEnabled: true });

      const live = makeSession('sess-ten', { cwd: root, createdAt: Date.now() });
      await harness.emit('session/created', live);
      await harness.emit('session/event', live, userMessageEvent(live, 'map me', Date.now()));
      await new Promise((r) => setTimeout(r, 200));
      const agent = { id: 'sess-ten', session: live };

      const token = harness.indexToken();
      check('the authenticated page is handed an access token', token.length >= 20, token.slice(0, 8));

      const ok = await harness.fetchRoute('/better-workplace/api/sessions');
      check(
        'a page holding the token reads the map',
        ok.status === 200 && ok.body?.sessions?.['sess-ten'] !== undefined,
        String(ok.status),
      );

      const anonymous = await harness.fetchRoute('/better-workplace/api/sessions', {
        headers: { host: `127.0.0.1:${TEST_PORT}` },
      });
      check('a request without the token is refused', anonymous.status === 401, String(anonymous.status));
      check(
        'the refused body carries no session data',
        !JSON.stringify(anonymous.body).includes('sess-ten'),
      );

      const wrongToken = await harness.fetchRoute('/better-workplace/api/sessions', {
        headers: { host: `127.0.0.1:${TEST_PORT}`, 'x-bwp-token': 'not-the-token-value' },
      });
      check('a wrong token is refused', wrongToken.status === 401, String(wrongToken.status));

      const rebound = await harness.fetchRoute('/better-workplace/api/sessions', {
        headers: { host: 'attacker.example', 'x-bwp-token': token },
      });
      check('a foreign Host header is refused', rebound.status === 403, String(rebound.status));

      const crossOrigin = await harness.fetchRoute('/better-workplace/api/sessions', {
        headers: { host: `127.0.0.1:${TEST_PORT}`, origin: 'https://attacker.example', 'x-bwp-token': token },
      });
      check('a foreign Origin is refused', crossOrigin.status === 403, String(crossOrigin.status));

      const posting = await harness.fetchRoute('/better-workplace/api/sessions', {
        method: 'POST',
        headers: { host: `127.0.0.1:${TEST_PORT}`, 'x-bwp-token': token },
      });
      check('a write method is refused', posting.status === 405, String(posting.status));

      const portless = await harness.fetchRoute('/better-workplace/api/sessions', {
        headers: { host: '127.0.0.1', 'x-bwp-token': token },
      });
      check(
        'a Host without the listening port is refused',
        portless.status === 403,
        String(portless.status),
      );

      const traversalWrite = harness.guard({
        name: 'write',
        arguments: { file_path: '20260101000000/../../escape.txt', content: 'x' },
        agent,
      });
      check('a write path containing .. is refused', traversalWrite !== undefined);

      const dotfile = harness.guard({
        name: 'write',
        arguments: { file_path: '.env', content: 'x' },
        agent,
      });
      check('a dotfile at the root is not a standing exemption', dotfile !== undefined);

      // F-04/F-05: sidecar rows are input, so a key that walks out of its own
      // directory must never become a route entry.
      const dropRoot = join(sandbox, 'case10b');
      const dropDir = join(dropRoot, '20260101000000');
      await mkdir(dropDir, { recursive: true });
      await writeFile(
        join(dropRoot, '.dsh-better-workplace.json'),
        JSON.stringify({
          '../../storages/secret': { dir: dropDir, auto: false },
          '..': { dir: dropDir, auto: false },
          'sess-ok-row': { dir: dropDir, auto: false },
        }),
        'utf-8',
      );
      const dropMount = makeContext(dropRoot);
      plugin.apply(dropMount.ctx, { workplaceRoot: dropRoot });
      const dropped = await dropMount.fetchRoute('/better-workplace/api/sessions');
      check(
        'a row keyed by a traversal is dropped',
        dropped.body?.sessions?.['../../storages/secret'] === undefined,
      );
      check('a row keyed by ".." is dropped', dropped.body?.sessions?.['..'] === undefined);
      check(
        'a well-formed row survives beside them',
        dropped.body?.sessions?.['sess-ok-row'] !== undefined,
      );

      // The map decides which directory a session may write to, so it stays
      // closed even for a workspace that lists it as an allowed root file.
      const listRoot = join(sandbox, 'case10c');
      await mkdir(listRoot, { recursive: true });
      const listMount = makeContext(listRoot);
      plugin.apply(listMount.ctx, {
        guardEnabled: true,
        allowRootFiles: ['.dsh-better-workplace.json'],
      });
      const listSession = makeSession('sess-list', { cwd: listRoot, createdAt: Date.now() });
      await listMount.emit('session/created', listSession);
      const sidecarWrite = listMount.guard({
        name: 'write',
        arguments: { file_path: '.dsh-better-workplace.json', content: '{}' },
        agent: { id: 'sess-list', session: listSession },
      });
      check('the map file stays closed even when allow-listed', sidecarWrite !== undefined);
    }
    // ── Case 11: the sidecar is never written through a link ────────────
    {
      const root = join(sandbox, 'case11');
      await mkdir(root, { recursive: true });
      const fsx = await import('node:fs/promises');
      const store = await import('../lib/session-store.js');
      const sidecar = join(root, '.dsh-better-workplace.json');
      const target = join(root, 'precious.txt');
      await writeFile(target, 'do not truncate me', 'utf-8');
      store.clear();
      store.registerRoot(root);

      if (process.platform !== 'win32') {
        // A link at the sidecar path would make an ordinary save truncate the
        // file it points at. The writer must refuse instead of following it.
        await fsx.symlink(target, sidecar);
        let refused = false;
        try {
          await store.save(sidecar, root);
        } catch {
          refused = true;
        }
        check('a symlinked sidecar is refused', refused);
        check(
          'the link target is left untouched',
          (await fsx.readFile(target, 'utf-8')) === 'do not truncate me',
        );
        await fsx.unlink(sidecar).catch(() => {});
      }

      store.clear();
      store.registerRoot(root);
      await store.save(sidecar, root);
      const written = (await fsx.readFile(sidecar, 'utf-8')).trim();
      check('an ordinary save still writes the map', written.startsWith('{') && written.endsWith('}'));
      const leftovers = (await fsx.readdir(root)).filter((name) => name.endsWith('.tmp'));
      check('the save leaves no temporary file behind', leftovers.length === 0, leftovers.join(','));
    }

  } finally {
    await rm(sandbox, { recursive: true, force: true }).catch(() => {});
  }

  console.log(results.join('\n'));
  const failed = results.filter((line) => line.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed > 0) process.exitCode = 1;
}

await main();

