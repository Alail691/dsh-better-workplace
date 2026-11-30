/**
 * dir-namer.js — Turn the first user message into a filesystem-safe directory
 * name that a human can recognise at a glance.
 *
 * Target shape (the whole point of the plugin):
 *
 *     workplace1/<conversation keyword>/src|data|docs|assets|tmp
 *
 * Name sources, in order:
 *   1. Chinese keywords — the message's own words with filler removed, so a
 *      Chinese conversation gets a Chinese folder name (`插件目录命名`) instead
 *      of a transliteration nobody asked for.
 *   2. ASCII tokens — for English messages, or when the Chinese run left
 *      nothing but filler behind.
 *   3. `YYYY-MM-DD-<hash6>` — a message that carries no keyword at all.
 *
 * Safety: a name may contain Han characters plus `[a-z0-9-]`; it never contains
 * a path separator, a Windows-reserved character, a leading/trailing hyphen, or
 * more than MAX_LEN characters.
 */

import { createHash } from 'node:crypto';

/** Hard cap for the generated slug. */
const MAX_LEN = 40;

/** Cap for the Chinese form — CJK glyphs are visually ~2 latin chars wide. */
const MAX_ZH_LEN = 20;

/** How many keyword runs a name may combine. */
const MAX_PARTS = 2;

/**
 * Words that carry no naming value. Compared lowercased.
 *
 * Kept small on purpose: an over-large list turns short, meaningful titles
 * ("fix ci") into an empty slug.
 */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'for', 'of', 'to',
  'in', 'on', 'at', 'by', 'with', 'from', 'into', 'about', 'as', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'can', 'could',
  'should', 'would', 'will', 'shall', 'may', 'might', 'must', 'have', 'has',
  'had', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'my', 'your',
  'our', 'their', 'this', 'that', 'these', 'those', 'there', 'here', 'what',
  'which', 'who', 'how', 'why', 'when', 'where', 'please', 'help', 'want',
  'need', 'let', 'make', 'using', 'use', 'used', 'some', 'any', 'all', 'just',
  'now', 'also', 'very', 'more', 'most', 'other', 'than', 'so', 'not', 'no',
  'yes', 'ok', 'okay', 'hi', 'hello', 'thanks', 'thank',
  // File-format words: a message that recites a directory template ("src or
  // data or docs") is describing a layout, not a topic.
  'src', 'source', 'data', 'docs', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'txt', 'csv', 'json', 'md',
  'file', 'files', 'folder', 'folders', 'dir', 'dirs', 'path', 'paths',
  'format', 'formats', 'type', 'types', 'etc',
]);

/**
 * Chinese filler, removed before keywords are taken. Longest-match wins, so
 * `为什么` disappears before `什么` can split it.
 *
 * Two groups: pure function words, and the "describe the request" verbs that
 * every chat message opens with. Neither names a piece of work.
 */
const ZH_STOP = [
  // pronouns / particles / conjunctions
  '我们', '你们', '他们', '她们', '它们', '咱们', '这个', '那个', '这些', '那些',
  '这样', '那样', '这里', '那里', '什么', '怎么', '如何', '为什么', '哪些', '哪个',
  '是否', '能否', '可以', '能够', '应该', '需要', '一下', '一个', '一些', '一种',
  '因为', '所以', '但是', '不过', '而且', '并且', '如果', '还是', '或者', '以及',
  '之前', '以前', '之后', '以后', '现在', '目前', '然后', '接着', '时候', '同时',
  '帮我', '帮忙', '给我', '根据', '按照', '严格', '要求', '希望', '想要', '需要',
  '生成', '文件', '格式', '目录', '路径', '方式', '方法', '功能', '效果', '作用',
  '内容', '信息', '进行', '实现', '完成', '使用', '采用', '如下', '以下', '上面',
  '下面', '问题', '东西', '方面', '情况', '样子', '如下所示', '所示',
  '请', '我', '你', '他', '她', '它', '的', '地', '得', '了', '着', '过',
  '是', '在', '有', '和', '与', '及', '或', '但', '就', '也', '都', '还',
  '又', '再', '很', '太', '更', '最', '不', '没', '没有', '别', '吧', '呢',
  '啊', '吗', '呀', '要', '想', '把', '被', '让', '使', '对', '从', '到',
  '向', '为', '以', '于', '里', '外', '前', '后', '上', '下', '中', '内',
  '给', '去', '来', '做', '用', '能', '会', '可', '并', '等', '等等',
].sort((a, b) => b.length - a.length);

/**
 * Chinese → English glossary, used only when a Chinese name is not allowed
 * (namingScript: 'en') or when the Chinese run produced nothing.
 */
const ZH_GLOSSARY = [
  ['爬虫', 'scraper'], ['抓取', 'scrape'], ['采集', 'collector'], ['数据库', 'database'],
  ['表格', 'spreadsheet'], ['报告', 'report'], ['分析', 'analysis'], ['统计', 'stats'],
  ['图表', 'chart'], ['可视化', 'visualization'], ['网页', 'web'], ['网站', 'website'],
  ['前端', 'frontend'], ['后端', 'backend'], ['接口', 'api'], ['服务', 'service'],
  ['服务器', 'server'], ['部署', 'deploy'], ['测试', 'test'], ['调试', 'debug'],
  ['修复', 'fix'], ['优化', 'optimize'], ['重构', 'refactor'], ['性能', 'performance'],
  ['脚本', 'script'], ['代码', 'code'], ['程序', 'program'], ['插件', 'plugin'],
  ['工具', 'tool'], ['系统', 'system'], ['配置', 'config'], ['设置', 'settings'],
  ['安装', 'install'], ['构建', 'build'], ['打包', 'bundle'], ['发布', 'release'],
  ['版本', 'version'], ['升级', 'upgrade'], ['迁移', 'migration'], ['备份', 'backup'],
  ['日志', 'log'], ['监控', 'monitor'], ['邮件', 'mail'], ['消息', 'message'],
  ['搜索', 'search'], ['索引', 'index'], ['查询', 'query'], ['排序', 'sort'],
  ['过滤', 'filter'], ['转换', 'convert'], ['清洗', 'cleanup'], ['合并', 'merge'],
  ['拆分', 'split'], ['导入', 'import'], ['导出', 'export'], ['下载', 'download'],
  ['上传', 'upload'], ['图片', 'image'], ['视频', 'video'], ['音频', 'audio'],
  ['识别', 'recognition'], ['翻译', 'translation'], ['摘要', 'summary'],
  ['写作', 'writing'], ['幻灯片', 'slides'], ['演示', 'presentation'],
  ['作业', 'homework'], ['论文', 'paper'], ['合同', 'contract'], ['发票', 'invoice'],
  ['财务', 'finance'], ['预算', 'budget'], ['项目', 'project'], ['管理', 'manage'],
  ['任务', 'task'], ['计划', 'plan'], ['流程', 'workflow'], ['自动化', 'automation'],
  ['机器人', 'bot'], ['客服', 'support'], ['游戏', 'game'], ['模型', 'model'],
  ['训练', 'training'], ['算法', 'algorithm'], ['神经网络', 'neural'],
  ['机器学习', 'ml'], ['人工智能', 'ai'], ['编译器', 'compiler'], ['驱动', 'driver'],
  ['内核', 'kernel'], ['安全', 'security'], ['漏洞', 'vuln'], ['加密', 'crypto'],
  ['签名', 'sign'], ['证书', 'cert'], ['网络', 'network'], ['代理', 'proxy'],
  ['路由', 'router'], ['域名', 'domain'], ['缓存', 'cache'], ['队列', 'queue'],
  ['调度', 'scheduler'], ['并发', 'concurrency'], ['线程', 'thread'],
  ['进程', 'process'], ['内存', 'memory'], ['磁盘', 'disk'], ['整理', 'organize'],
  ['重命名', 'rename'], ['批量', 'batch'], ['清理', 'purge'], ['新建', 'create'],
  ['创建', 'create'], ['删除', 'delete'], ['修改', 'modify'], ['查看', 'inspect'],
  ['检查', 'check'], ['对比', 'diff'], ['同步', 'sync'], ['微信', 'wechat'],
  ['小程序', 'miniprogram'], ['手机', 'mobile'], ['安卓', 'android'], ['苹果', 'ios'],
  ['桌面', 'desktop'], ['应用', 'app'], ['界面', 'ui'], ['页面', 'page'],
  ['组件', 'component'], ['样式', 'style'], ['主题', 'theme'], ['按钮', 'button'],
  ['表单', 'form'], ['登录', 'login'], ['权限', 'auth'], ['用户', 'user'],
  ['账号', 'account'], ['密码', 'password'], ['支付', 'payment'], ['订单', 'order'],
  ['库存', 'inventory'], ['商品', 'product'], ['价格', 'price'], ['营销', 'marketing'],
  ['学习', 'study'], ['笔记', 'notes'], ['总结', 'summary'], ['问答', 'qa'],
  ['知识库', 'knowledge'], ['对话', 'chat'], ['助手', 'assistant'],
];

/** Longest glossary keys first so 消息队列 wins over 消息. */
const GLOSSARY_KEYS = ZH_GLOSSARY.map(([zh]) => zh).sort((a, b) => b.length - a.length);
const GLOSSARY = new Map(ZH_GLOSSARY);

/**
 * Strip the parts of a message that never belong in a folder name: fenced code,
 * inline code, URLs, and markdown emphasis.
 *
 * @param {string} text
 * @returns {string}
 */
function stripNoise(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_#>]+/g, ' ');
}

/**
 * Chinese keyword runs, in first-seen order.
 *
 * Filler is removed phrase-by-phrase (longest match) and the surviving Han
 * runs are the keywords. `插件目录命名规则` survives intact; `我想要的生成文件格式
 * 如下` disappears entirely.
 *
 * @param {string} text
 * @param {Set<string>} ignore exact runs that never qualify (workspace name…)
 * @returns {string[]}
 */
export function zhKeywords(text, ignore = new Set()) {
  if (typeof text !== 'string' || text.length === 0) return [];
  let stripped = stripNoise(text);
  for (const word of ZH_STOP) {
    if (stripped.includes(word)) stripped = stripped.split(word).join('\u0000');
  }

  const out = [];
  const seen = new Set();
  for (const run of stripped.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (run.length > 12) {
      // A run this long is prose that survived the filler filter; take its head
      // rather than dropping an otherwise usable message.
      const head = run.slice(0, 8);
      if (!seen.has(head) && !ignore.has(head)) { seen.add(head); out.push(head); }
      continue;
    }
    if (ignore.has(run) || seen.has(run)) continue;
    seen.add(run);
    out.push(run);
  }
  return out;
}

/**
 * Find glossary tokens inside a Chinese run.
 *
 * @param {string} text
 * @returns {string[]} english tokens in first-seen order
 */
function matchChinese(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    let hit = null;
    for (const key of GLOSSARY_KEYS) {
      if (text.startsWith(key, i)) { hit = key; break; }
    }
    if (hit) {
      const token = GLOSSARY.get(hit);
      if (token && !out.includes(token)) out.push(token);
      i += hit.length;
      continue;
    }
    i += 1;
  }
  return out;
}

/**
 * Reduce arbitrary prose to lowercase alphanumeric tokens.
 *
 * @param {string} text
 * @returns {string[]} ascii tokens
 */
function asciiTokens(text) {
  const cleaned = stripNoise(text)
    .replace(/[@#$%^&*_+=~<>{}[\]|\\/]+/g, ' ')
    .toLowerCase();
  return cleaned.split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Device names Windows refuses to create as an ordinary directory.
 *
 * A message that happens to read `con` or `aux` would otherwise make `mkdir`
 * fail with EPERM and leave the session without a workspace, so those names are
 * rejected here and the caller falls back to the datetime form.
 */
const RESERVED_WINDOWS_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/**
 * Trim a candidate slug to the hard limit without cutting mid-token.
 *
 * @param {string} slug
 * @param {number} limit
 * @returns {string}
 */
function clampSlug(slug, limit = MAX_LEN) {
  // `..`, a trailing dot, or a device name would either escape the root or be
  // rejected by the filesystem, so nothing usable is returned for those and the
  // caller falls back to the datetime form.
  const trimmed = String(slug).replace(/[.\s]+$/, '');
  if (trimmed.length === 0) return '';
  if (/^\.+$/.test(trimmed)) return '';
  if (RESERVED_WINDOWS_NAMES.has(trimmed.toLowerCase())) return '';
  if (trimmed.length <= limit) return trimmed;
  const cut = trimmed.slice(0, limit);
  const lastHyphen = cut.lastIndexOf('-');
  return (lastHyphen > 4 ? cut.slice(0, lastHyphen) : cut).replace(/[-]+$/, '');
}

/**
 * `YYYYMMDDHHmmss` in local time — the default directory name.
 *
 * Seconds make two conversations distinguishable, and a pure numeral name is
 * unambiguous in any shell, on any filesystem, and in any locale: no slug, no
 * transliteration, no path fragment. A collision inside the same second (two
 * sessions started from one script) is resolved by the caller appending a
 * two-digit counter.
 *
 * @param {number} at epoch milliseconds
 * @returns {string} e.g. `20261130145430`
 */
export function datetimeName(at) {
  const date = new Date(Number.isFinite(at) ? at : Date.now());
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

/**
 * Deterministic `YYYY-MM-DD-xxxxxx` name, kept for the `timestamp` strategy.
 *
 * @param {number} at epoch milliseconds
 * @param {string} [seed] extra entropy (usually the session id) so two sessions
 *                        created in the same minute never collide
 * @returns {string}
 */
export function timestampName(at, seed = '') {
  const date = new Date(Number.isFinite(at) ? at : Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const digest = createHash('sha256').update(`${stamp}|${seed}|${at}`).digest('hex');
  return `${stamp}-${digest.slice(0, 6)}`;
}

/**
 * Build the semantic part of a directory name (no date prefix).
 *
 * @param {string} text
 * @param {object} [options]
 * @param {'auto'|'zh'|'en'} [options.script] which alphabet the name may use
 * @param {Iterable<string>} [options.ignore] extra exact strings to skip
 * @returns {string} slug, or '' when nothing usable was found
 */
export function slugify(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return '';

  const script = options.script === 'zh' || options.script === 'en' ? options.script : 'auto';
  const ignore = new Set(options.ignore ?? []);
  const ignoreLower = new Set([...ignore].map((value) => String(value).toLowerCase()));

  // ── Chinese first: the message's own words read better than a translation ──
  if (script !== 'en') {
    const chinese = zhKeywords(text, ignore);
    if (chinese.length > 0) {
      const name = clampSlug(chinese.slice(0, MAX_PARTS).join('-'), MAX_ZH_LEN);
      if (name.length > 0) return name;
    }
    if (script === 'zh') return '';
  }

  // ── ASCII tokens, with the glossary as a bridge for Chinese-only messages ──
  const meaningful = [];
  for (const token of asciiTokens(text)) {
    if (token.length < 2) continue;
    if (STOP_WORDS.has(token) || ignoreLower.has(token)) continue;
    if (/^\d+$/.test(token) && meaningful.length > 0) continue;
    if (!meaningful.includes(token)) meaningful.push(token);
    if (meaningful.length >= 5) break;
  }
  if (meaningful.length > 0) {
    return clampSlug(meaningful.slice(0, 4).join('-'));
  }

  return clampSlug(matchChinese(text).slice(0, 4).join('-'));
}

/**
 * Generate a session workspace directory name.
 *
 * Strategies:
 *   datetime  (default) — `YYYYMMDDHHmmss`, stable for the life of the session
 *   timestamp           — `YYYY-MM-DD-xxxxxx`, stable, includes a hash
 *   semantic            — slug from the first user message, falling back to
 *                         `datetime` when nothing usable was extracted
 *
 * @param {object} input
 * @param {string} [input.text]       first user message (or a title)
 * @param {number} [input.createdAt]  session creation time (epoch ms)
 * @param {'datetime'|'semantic'|'timestamp'} [input.strategy]
 * @param {'auto'|'zh'|'en'} [input.script]
 * @param {Iterable<string>} [input.ignore]
 * @param {string} [input.fallbackKey] stable entropy for the timestamp form
 * @returns {{ dirName: string, semantic: boolean }}
 */
export function generateDirName(input = {}) {
  const {
    text,
    createdAt = Date.now(),
    strategy = 'datetime',
    script = 'auto',
    ignore,
    fallbackKey = '',
  } = input;

  if (strategy === 'timestamp') {
    return { dirName: timestampName(createdAt, fallbackKey), semantic: false };
  }

  if (strategy === 'semantic') {
    const slug = slugify(text, { script, ignore });
    if (slug.length > 0) {
      return { dirName: slug, semantic: true };
    }
  }

  return { dirName: datetimeName(createdAt), semantic: false };
}