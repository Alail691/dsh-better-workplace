/**
 * Browser half of dsh-better-workplace.
 *
 * The sidebar's session hover card prints a relative distance ("3 分钟前")
 * built from the client's own session summary — and that summary carries no
 * creation time. The folder this plugin creates for the session is named after
 * the exact instant it started (`YYYYMMDDHHmmss`), so the absolute stamp the
 * card should show already exists; it just lives on the host half.
 *
 * This bundle therefore does two things:
 *
 *   1. reads the host's read-only session→folder map and renders the folder
 *      name as `YYYY-MM-DD HH:mm:ss` inside the hover card;
 *   2. hides the card's own relative stamp for session cards only, so the
 *      Workspace card (which has no session folder) keeps its wording.
 *
 * The bundle is written by hand instead of built: it registers one tiny
 * component, and the packaging contract only requires the
 * `window.__ModuleLoader__.load` factory wrapper.
 */
window.__ModuleLoader__.load({
  id: 'dsh-better-workplace',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const ReactNS = require('react');
    const React = ReactNS && ReactNS.default ? ReactNS.default : ReactNS;

    /** Matches the host half's `SESSION_ROUTE`; absolute so a mounted base path cannot shift it. */
    const SESSION_ROUTE = '/better-workplace/api/sessions';

    /** `<style>` element id, so a re-materialized bundle reuses one node. */
    const STYLE_ID = 'dsh-better-workplace-hover-stamp';

    /** Host route answers are reused for this long before a refetch. */
    const MAP_TTL_MS = 5000;

    /** @type {{ map: Record<string, string> | null, inFlight: Promise<Record<string, string>> | null, at: number }} */
    const state = { map: null, inFlight: null, at: 0 };

    /** Client context, kept for the summary fallback. */
    let clientContext;

    /**
     * Folder name out of an absolute directory path.
     *
     * @param {unknown} dir absolute directory the host reported
     * @returns {string | null}
     */
    function folderName(dir) {
      if (typeof dir !== 'string' || dir.length === 0) return null;
      const trimmed = dir.replace(/[\\/]+$/, '');
      const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
      return cut === -1 ? trimmed : trimmed.slice(cut + 1);
    }

    /**
     * Render a `YYYYMMDDHHmmss` folder name as `YYYY-MM-DD HH:mm:ss`.
     *
     * The folder name is already local time, so the digits are regrouped
     * instead of being parsed: a Date round-trip would reintroduce the timezone
     * and double-shift it.
     *
     * @param {string | null} name
     * @returns {string | null}
     */
    function formatFolder(name) {
      if (typeof name !== 'string') return null;
      const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:-\d+)?$/.exec(name);
      if (!match) return null;
      return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
    }

    /**
     * Render an epoch millisecond value as local `YYYY-MM-DD HH:mm:ss`.
     *
     * @param {unknown} value
     * @returns {string | null}
     */
    function formatStamp(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      const at = new Date(value);
      if (Number.isNaN(at.getTime())) return null;
      const pad = (part) => String(part).padStart(2, '0');
      return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
        + ` ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
    }

    /**
     * @param {Record<string, unknown> | null | undefined} map
     * @param {string} sessionId
     * @returns {boolean}
     */
    function hasRow(map, sessionId) {
      return Boolean(map) && Object.prototype.hasOwnProperty.call(map, sessionId);
    }

    /**
     * Turn one map row into the stamp the card shows.
     *
     * The host publishes `{ dir, at }`. `at` is the session's creation instant
     * and is authoritative -- a `semantic` folder name carries no digits, so
     * the name alone cannot yield a time. Rows from an older host are bare
     * strings, and those still parse when the name is the datetime form.
     *
     * @param {unknown} value
     * @returns {string | null}
     */
    function resolveStamp(value) {
      if (value && typeof value === 'object') {
        const at = Number(value.at);
        if (Number.isFinite(at) && at > 0) return formatStamp(at);
        // `name` is what a current host sends: the folder's own name only, so
        // the route never discloses where on disk the workspace lives. `dir`
        // stays supported for hosts from before that change.
        if (typeof value.name === 'string') return formatFolder(value.name);
        return formatFolder(folderName(value.dir));
      }
      return formatFolder(folderName(value));
    }

    /**
     * Fetch the session→folder map from the host half.
     *
     * @returns {Promise<Record<string, string>>}
     */
    function loadMap() {
      if (state.map && Date.now() - state.at < MAP_TTL_MS) return Promise.resolve(state.map);
      if (state.inFlight) return state.inFlight;
      // The host route is not open: it wants the token DSH injected into this
      // authenticated page. No token means this page was loaded before the
      // plugin started, and the card falls back to its own data instead of
      // fetching something the server would refuse anyway. Nothing is cached on
      // this path, so the map is fetched as soon as the token shows up.
      const token = globalThis.__BWP__ && typeof globalThis.__BWP__.token === 'string'
        ? globalThis.__BWP__.token
        : '';
      if (token === '') return Promise.resolve(state.map || {});
      state.inFlight = (async () => {
        try {
          const url = new URL(SESSION_ROUTE, document.baseURI);
          const response = await fetch(url, {
            headers: { accept: 'application/json', 'x-bwp-token': token },
          });
          if (!response.ok) throw new Error(String(response.status));
          const body = await response.json();
          const sessions = body && typeof body.sessions === 'object' && body.sessions ? body.sessions : {};
          state.map = sessions;
        } catch {
          state.map = state.map || {};
        } finally {
          state.at = Date.now();
          state.inFlight = null;
        }
        return state.map;
      })();
      return state.inFlight;
    }

    /**
     * The untouched fallback: the client's own summary update time, which is
     * what the card showed before — only reformatted as an absolute stamp.
     *
     * @param {string} sessionId
     * @returns {string | null}
     */
    function summaryOf(sessionId) {
      try {
        const sessions = clientContext ? clientContext.get('sessions') : undefined;
        const snapshot = sessions && sessions.list && sessions.list.getSnapshot
          ? sessions.list.getSnapshot()
          : undefined;
        return snapshot && snapshot.byId ? snapshot.byId[sessionId] : undefined;
      } catch {
        return undefined;
      }
    }

    /**
     * The stamp for a session the host map does not know yet.
     *
     * DSH reuses one blank Session until a prompt is sent, so a conversation
     * opened now can still carry the `updatedAt` of the window that was first
     * opened days ago. Printing that would date the new conversation in the
     * past, so a blank session is stamped with the moment the card is read —
     * which is also the instant its folder will be named after once the first
     * message arrives.
     *
     * @param {string} sessionId
     * @returns {string | null}
     */
    function summaryStamp(sessionId) {
      const summary = summaryOf(sessionId);
      if (!summary) return null;
      if (summary.blank === true) return formatStamp(Date.now());
      return formatStamp(summary.updatedAt);
    }

    /**
     * One line inside the session hover card: the folder's absolute instant.
     *
     * @param {{ sessionId?: string }} props
     */
    function HoverStamp(props) {
      const sessionId = props && props.sessionId ? String(props.sessionId) : '';
      const [stamp, setStamp] = React.useState(null);

      React.useEffect(() => {
        if (!sessionId) return undefined;
        let alive = true;
        // A blank conversation is one DSH has not turned into a chat yet, and
        // DSH hands the same blank session back until one is sent. Its
        // `updatedAt` therefore belongs to whenever that window was first
        // opened, so the card is stamped with the moment you are reading it.
        const summary = summaryOf(sessionId);
        if (summary && summary.blank === true) {
          setStamp(formatStamp(Date.now()));
          return () => { alive = false; };
        }
        const cached = hasRow(state.map, sessionId) ? resolveStamp(state.map[sessionId]) : null;
        if (cached) {
          setStamp(cached);
          return () => { alive = false; };
        }
        loadMap().then((map) => {
          if (!alive) return;
          const value = hasRow(map, sessionId) ? resolveStamp(map[sessionId]) : null;
          setStamp(value || summaryStamp(sessionId));
        });
        return () => { alive = false; };
      }, [sessionId]);

      if (!stamp) return null;
      return React.createElement('div', { className: 'bwp-hover-stamp' }, stamp);
    }

    /**
     * Hide the card's own relative stamp — session cards only.
     *
     * Both card variants share `hoverTime`, so the rule keys off what only a
     * session card carries: the status block, or the archived row. The
     * Workspace card has neither and keeps its wording untouched.
     */
    function injectStyle() {
      if (typeof document === 'undefined') return;
      if (document.getElementById(STYLE_ID)) return;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = [
        '[class*="hoverContent"]:has([class*="hoverStatus"]) > [class*="hoverTime"],',
        '[class*="hoverContent"]:has([class*="hoverArchived"]) > [class*="hoverTime"] {',
        '  display: none !important;',
        '}',
        '.bwp-hover-stamp {',
        '  color: var(--dsw-alias-hovercard-label-secondary);',
        '  font-size: 12px;',
        '  line-height: 16px;',
        '  font-variant-numeric: tabular-nums;',
        '  white-space: nowrap;',
        '}',
      ].join('\n');
      document.head.appendChild(style);
    }

    /**
     * Client plugin body.
     *
     * @param {import('cordis').Context} ctx
     */
    function apply(ctx) {
      clientContext = ctx;
      injectStyle();
      // `slots.inject` tolerates a late declaration: the sidebar owns the row
      // and may not have registered its seat yet when this bundle materializes.
      ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
        name: 'sidebar.session.row.hover',
        id: 'better-workplace-stamp',
        order: 10,
        registrant: 'dsh-better-workplace',
        inject: (props) => ({ sessionId: props && props.sessionId ? props.sessionId : props }),
      }, HoverStamp));
    }

    exports.apply = apply;
    exports.inject = ['slots'];
    /** Exposed for the contract test only; nothing in the shell reads it. */
    exports._internals = { folderName, formatFolder, formatStamp, resolveStamp, summaryOf, summaryStamp, loadMap, SESSION_ROUTE };
    return module.exports;
  },
});