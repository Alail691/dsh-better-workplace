/**
 * Contract test for the browser half.
 *
 * The bundle cannot be mounted here: it registers a component into the real
 * sidebar through the client module system. What CAN be checked without a
 * browser is the wire contract the host and the sidebar rely on — the factory
 * wrapper, the exported inject list, the slot it claims, and the CSS that
 * removes the card's own relative stamp.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const bundlePath = join(here, '..', 'lib', 'client.js');

/** Minimal React: enough for a mount that never runs effects. */
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
};

let failures = 0;

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// ── Load the bundle the way the client module system does ──────────

const source = readFileSync(bundlePath, 'utf-8');
check('bundle wrapper', source.includes('window.__ModuleLoader__.load({'), 'factory registration');

let registration;
/** @type {any[]} */
const styleNodes = [];

/** Every request the bundle made, so the token header can be checked. */
const fetchCalls = [];

const sandbox = {
  window: {
    __ModuleLoader__: {
      load: (entry) => { registration = entry; },
    },
  },
  document: {
    baseURI: 'http://127.0.0.1:55591/',
    getElementById: () => null,
    createElement: (tag) => ({ tag, id: '', textContent: '' }),
    head: { appendChild: (node) => { styleNodes.push(node); } },
  },
  URL,
  fetch: (url, init) => {
    fetchCalls.push({ url: String(url), init: init ?? {} });
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ sessions: { 'sess-tok': { name: '20260101000000', at: 1767225600000 } } }) });
  },
  Promise,
  Date,
  Math,
  Number,
  Object,
  String,
  RegExp,
  Error,
  console,
};
sandbox.globalThis = sandbox;

vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: 'lib/client.js' });

check('factory registered', Boolean(registration), registration?.id);
check('bundle id', registration?.id === 'dsh-better-workplace', registration?.id);

const moduleShim = { exports: {} };
const exported = registration.factory((request) => {
  if (request === 'react') return { default: fakeReact };
  throw new Error(`unexpected require: ${request}`);
});

check('exports apply', typeof exported.apply === 'function');
check('exports inject', Array.isArray(exported.inject) && exported.inject.includes('slots'), JSON.stringify(exported.inject));

// ── Mount against a fake client context ───────────────────────────

/** @type {any[]} */
const injected = [];
/** @type {{options: any, component: any} | undefined} */
let entry;

const ctx = {
  slots: {
    inject: (name, callback) => {
      injected.push(name);
      const disposer = callback();
      return typeof disposer === 'function' ? disposer : () => {};
    },
    register: (options, component) => {
      entry = { options, component };
      return () => {};
    },
  },
  get: () => undefined,
};

exported.apply(ctx);

check('claims the hover slot', injected[0] === 'sidebar.session.row.hover', injected[0]);
check('entry name', entry?.options?.name === 'sidebar.session.row.hover');
check('entry id', entry?.options?.id === 'better-workplace-stamp', entry?.options?.id);
check('entry registrant', entry?.options?.registrant === 'dsh-better-workplace');
check('entry order is numeric', typeof entry?.options?.order === 'number', String(entry?.options?.order));

const props = entry.options.inject({ sessionId: 'sess-1' });
check('inject forwards the session id', props?.sessionId === 'sess-1', JSON.stringify(props));

const bare = entry.options.inject(undefined);
check('inject tolerates missing props', bare !== null && typeof bare === 'object');

// ── The component degrades to nothing without host data ───────────

const rendered = entry.component({ sessionId: 'sess-unknown' });
check('renders nothing before the map arrives', rendered === null || rendered === undefined, String(rendered));

// ── The stylesheet removes only the session card's own stamp ──────

const style = styleNodes[0];
check('style injected once', styleNodes.length === 1);
const css = style?.textContent ?? '';
check('appends into head with an id', style?.id === 'dsh-better-workplace-hover-stamp', style?.id);
check('hides the status-carrying card stamp', css.includes('[class*="hoverContent"]:has([class*="hoverStatus"]) > [class*="hoverTime"]'));
check('hides the archived card stamp', css.includes('[class*="hoverContent"]:has([class*="hoverArchived"]) > [class*="hoverTime"]'));

// Every rule that hides something must be scoped to a session-only marker, so
// the Workspace card (no status block, no archived row) keeps its wording.
const hidingRules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
  .filter(([, , body]) => body.includes('display: none'))
  .map(([, selector]) => selector.replace(/\s+/g, ' ').trim());
check(
  'every hidden rule is session-scoped',
  hidingRules.length > 0 && hidingRules.every((selector) => selector.includes('hoverStatus') || selector.includes('hoverArchived')),
  hidingRules.join(' | '),
);
check('styles the replacement line', css.includes('.bwp-hover-stamp'));
check('uses tabular figures', css.includes('tabular-nums'));

// ── The stamp itself ───────────────────────────────────────────────

const internals = exported._internals ?? {};
const { folderName, formatFolder, formatStamp } = internals;

check('exposes the formatters for this test', typeof formatFolder === 'function');

check('takes the last path segment', folderName('C:\\work\\20261130151958') === '20261130151958');
check('takes the last segment of a posix path', folderName('/work/20261130151958/') === '20261130151958');
check('returns null for a non-string path', folderName(undefined) === null);

check(
  'regroups the folder digits without a Date round-trip',
  formatFolder('20261130151958') === '2026-11-30 15:19:58',
  formatFolder('20261130151958'),
);
check(
  'ignores the collision suffix',
  formatFolder('20261130151958-2') === '2026-11-30 15:19:58',
  formatFolder('20261130151958-2'),
);
check('rejects a semantic folder name', formatFolder('python-web-scraper') === null);
check('rejects a bare hash', formatFolder('2026-11-30-a3f19c') === null);

// Local-time construction keeps the assertion independent of the host zone.
const local = new Date(2026, 2, 4, 5, 6, 7).getTime();
check('formats a timestamp as YYYY-MM-DD HH:mm:ss', formatStamp(local) === '2026-03-04 05:06:07', formatStamp(local));
check('zero-pads every field', formatStamp(new Date(2026, 0, 1, 0, 0, 0).getTime()) === '2026-01-01 00:00:00');
check('returns null for a missing timestamp', formatStamp(undefined) === null);

check(
  'requests the absolute host route',
  internals.SESSION_ROUTE === '/better-workplace/api/sessions',
  internals.SESSION_ROUTE,
);

// ── A map row may be a bare path or { dir, at } ────────────────────

const { resolveStamp } = internals;
const began = new Date(2026, 2, 4, 5, 6, 7).getTime();

check('reads the instant the host published', resolveStamp({ dir: 'C:\\w\\build-a-scraper', at: began }) === '2026-03-04 05:06:07', resolveStamp({ dir: 'C:\\w\\build-a-scraper', at: began }));
check('falls back to the folder name when no instant', resolveStamp({ dir: 'C:\\w\\20261130150441' }) === '2026-11-30 15:04:41');
check('accepts a bare path row', resolveStamp('C:\\w\\20261130150441') === '2026-11-30 15:04:41');
check('gives up on a semantic name without an instant', resolveStamp({ dir: 'C:\\w\\build-a-scraper' }) === null);
check('gives up on an empty row', resolveStamp(null) === null);

// ── A blank conversation is stamped with the moment it is read ────

const { summaryStamp } = internals;
const blankCtx = {
  slots: { inject: () => () => {}, register: () => () => {} },
  get: (name) => (name === 'sessions'
    ? {
        list: {
          getSnapshot: () => ({
            byId: {
              'sess-blank': { blank: true, updatedAt: 1764540300000 },
              'sess-chat': { blank: false, updatedAt: 1764540300000 },
            },
          }),
        },
      }
    : undefined),
};
exported.apply(blankCtx);

const blankStamp = summaryStamp('sess-blank');
const chatStamp = summaryStamp('sess-chat');
const today = new Date();
const pad = (n) => String(n).padStart(2, '0');
const todayPrefix = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;

check('a blank conversation is not dated by updatedAt', blankStamp !== '2025-12-01 05:25:00', String(blankStamp));
check('a blank conversation carries the current date', typeof blankStamp === 'string' && blankStamp.startsWith(todayPrefix), String(blankStamp));
check('a real conversation still uses its updatedAt', chatStamp === formatStamp(1764540300000), String(chatStamp));
check('an unknown session yields nothing', summaryStamp('sess-nope') === null);

// ── The map route is authenticated ────────────────────────────────

{
  const loadMap = exported._internals.loadMap;
  check('the map loader is inspectable', typeof loadMap === 'function');

  // No injected token: the page predates the plugin, so it must not even
  // ask — an unauthenticated request would only earn a 401.
  await loadMap();
  check('a page without a token asks the host for nothing', fetchCalls.length === 0, String(fetchCalls.length));

  sandbox.__BWP__ = { token: 'token-from-the-host' };
  const map = await loadMap();
  check('a page holding a token reads the map', Boolean(map['sess-tok']), JSON.stringify(map));
  check('the map is fetched from the plugin route', fetchCalls.length === 1 && String(fetchCalls[0].url).endsWith('/better-workplace/api/sessions'), String(fetchCalls[0]?.url));
  check('the token travels in a header', fetchCalls[0]?.init?.headers?.['x-bwp-token'] === 'token-from-the-host', JSON.stringify(fetchCalls[0]?.init?.headers));
  check('the row carries a folder name, not a path', map['sess-tok'].name === '20260101000000', JSON.stringify(map['sess-tok']));
}
// ── Result ─────────────────────────────────────────────────────────

if (failures > 0) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nclient contract: all checks passed');