/**
 * dir-namer.js — Turn a session title / first user message into a filesystem-safe
 * directory name.
 *
 * Contract (from the plugin spec):
 *   - output contains only [a-z0-9-]
 *   - output length <= 40 characters
 *   - no leading/trailing hyphen, no repeated hyphen
 *   - when nothing usable can be extracted: `YYYY-MM-DD-<hash6>`
 *
 * Chinese input: DSH sessions frequently start with a Chinese sentence, and a
 * pure-codepoint transliteration would need a full pinyin table. Instead this
 * module ships a compact glossary of high-frequency technical/task words in
 * Chinese; a hit contributes an English token, and a sentence made only of
 * unmapped characters degrades to the timestamp form (documented limitation).
 */

import { createHash } from 'node:crypto';

/** Hard cap for the generated slug. */
const MAX_LEN = 40;

/**
 * Words that carry no naming value. Compared lowercased and stripped.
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
]);

/**
 * Chinese → English glossary. Only words that survive slugification are useful,
 * so entries are lowercase ASCII. Ordered by rough frequency in developer chat.
 */
const ZH_GLOSSARY = [
  ['爬虫', 'scraper'], ['抓取', 'scrape'], ['采集', 'collector'], ['数据', 'data'],
  ['数据库', 'database'], ['表格', 'spreadsheet'], ['文档', 'docs'], ['报告', 'report'],
  ['分析', 'analysis'], ['统计', 'stats'], ['图表', 'chart'], ['可视化', 'visualization'],
  ['网页', 'web'], ['网站', 'website'], ['前端', 'frontend'], ['后端', 'backend'],
  ['接口', 'api'], ['服务', 'service'], ['服务器', 'server'], ['部署', 'deploy'],
  ['测试', 'test'], ['调试', 'debug'], ['修复', 'fix'], ['优化', 'optimize'],
  ['重构', 'refactor'], ['性能', 'performance'], ['脚本', 'script'], ['代码', 'code'],
  ['程序', 'program'], ['插件', 'plugin'], ['工具', 'tool'], ['系统', 'system'],
  ['配置', 'config'], ['设置', 'settings'], ['安装', 'install'], ['构建', 'build'],
  ['打包', 'bundle'], ['发布', 'release'], ['版本', 'version'], ['升级', 'upgrade'],
  ['迁移', 'migration'], ['备份', 'backup'], ['日志', 'log'], ['监控', 'monitor'],
  ['报警', 'alert'], ['邮件', 'mail'], ['消息', 'message'], ['通知', 'notify'],
  ['网页抓取', 'crawler'], ['搜索', 'search'], ['索引', 'index'], ['查询', 'query'],
  ['排序', 'sort'], ['过滤', 'filter'], ['转换', 'convert'], ['格式化', 'format'],
  ['清洗', 'cleanup'], ['合并', 'merge'], ['拆分', 'split'], ['导入', 'import'],
  ['导出', 'export'], ['下载', 'download'], ['上传', 'upload'], ['文件', 'file'],
  ['文件夹', 'folder'], ['目录', 'directory'], ['图片', 'image'], ['视频', 'video'],
  ['音频', 'audio'], ['识别', 'recognition'], ['翻译', 'translation'], ['摘要', 'summary'],
  ['生成', 'generate'], ['写作', 'writing'], ['文档生成', 'docgen'], ['幻灯片', 'slides'],
  ['演示', 'presentation'], ['作业', 'homework'], ['论文', 'paper'], ['合同', 'contract'],
  ['发票', 'invoice'], ['财务', 'finance'], ['账目', 'accounting'], ['预算', 'budget'],
  ['项目', 'project'], ['管理', 'manage'], ['任务', 'task'], ['计划', 'plan'],
  ['流程', 'workflow'], ['自动化', 'automation'], ['机器人', 'bot'], ['客服', 'support'],
  ['游戏', 'game'], ['模型', 'model'], ['训练', 'training'], ['算法', 'algorithm'],
  ['神经网络', 'neural'], ['机器学习', 'ml'], ['人工智能', 'ai'], ['语言', 'language'],
  ['编译器', 'compiler'], ['解释器', 'interpreter'], ['驱动', 'driver'], ['内核', 'kernel'],
  ['安全', 'security'], ['漏洞', 'vuln'], ['加固', 'hardening'], ['加密', 'crypto'],
  ['解密', 'decrypt'], ['签名', 'sign'], ['证书', 'cert'], ['网络', 'network'],
  ['代理', 'proxy'], ['路由', 'router'], ['域名', 'domain'], ['缓存', 'cache'],
  ['队列', 'queue'], ['消息队列', 'mq'], ['调度', 'scheduler'], ['并发', 'concurrency'],
  ['线程', 'thread'], ['进程', 'process'], ['内存', 'memory'], ['磁盘', 'disk'],
  ['整理', 'organize'], ['重命名', 'rename'], ['批量', 'batch'], ['清理', 'purge'],
  ['新建', 'create'], ['创建', 'create'], ['删除', 'delete'], ['修改', 'modify'],
  ['查看', 'inspect'], ['检查', 'check'], ['对比', 'diff'], ['同步', 'sync'],
  ['微信', 'wechat'], ['小程序', 'miniprogram'], ['手机', 'mobile'], ['安卓', 'android'],
  ['苹果', 'ios'], ['桌面', 'desktop'], ['应用', 'app'], ['界面', 'ui'],
  ['页面', 'page'], ['组件', 'component'], ['样式', 'style'], ['主题', 'theme'],
  ['按钮', 'button'], ['表单', 'form'], ['登录', 'login'], ['权限', 'auth'],
  ['用户', 'user'], ['账号', 'account'], ['密码', 'password'], ['支付', 'payment'],
  ['订单', 'order'], ['库存', 'inventory'], ['商品', 'product'], ['价格', 'price'],
  ['优惠', 'discount'], ['营销', 'marketing'], ['推广', 'promotion'], ['运营', 'operations'],
  ['写作助手', 'writing'], ['学习', 'study'], ['笔记', 'notes'], ['阅读', 'reading'],
  ['音频转写', 'transcribe'], ['总结', 'summary'], ['问答', 'qa'], ['知识库', 'knowledge'],
];

/**
 * Find glossary tokens inside a Chinese run.
 *
 * Longest-match-first inside each position so 数据表 prefers 表格 over 数据,
 * and repeated hits collapse.
 *
 * @param {string} text
 * @returns {string[]} english tokens in first-seen order
 */
function matchChinese(text) {
  // Longest keys first so 消息队列 wins over 消息 and 网页抓取 over 网页.
  const keys = ZH_GLOSSARY.map(([zh]) => zh).sort((a, b) => b.length - a.length);
  const dict = new Map(ZH_GLOSSARY);
  const out = [];
  let i = 0;
  while (i < text.length) {
    let hit = null;
    for (const key of keys) {
      if (text.startsWith(key, i)) { hit = key; break; }
    }
    if (hit) {
      const token = dict.get(hit);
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
 * Markdown structure, URLs and code fences are stripped first: a first message
 * is usually a paragraph of instructions, and the fenced payload is noise.
 *
 * @param {string} text
 * @returns {string[]} ascii tokens
 */
function asciiTokens(text) {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[@#$%^&*_+=~<>{}[\]|\\/]+/g, ' ')
    .toLowerCase();
  return cleaned.split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Trim a candidate slug to the hard limit without cutting mid-token.
 *
 * @param {string} slug
 * @returns {string}
 */
function clampSlug(slug) {
  if (slug.length <= MAX_LEN) return slug;
  const cut = slug.slice(0, MAX_LEN);
  const lastHyphen = cut.lastIndexOf('-');
  return (lastHyphen > 8 ? cut.slice(0, lastHyphen) : cut).replace(/-+$/, '');
}

/**
 * Deterministic `YYYY-MM-DD-xxxxxx` name used when no semantic name is possible.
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
 * @returns {string} slug, or '' when nothing usable was found
 */
export function slugify(text) {
  if (typeof text !== 'string' || text.length === 0) return '';

  const tokens = asciiTokens(text);
  const meaningful = [];
  for (const token of tokens) {
    if (token.length < 2) continue;
    if (STOP_WORDS.has(token)) continue;
    if (/^\d+$/.test(token) && meaningful.length > 0) continue;
    if (!meaningful.includes(token)) meaningful.push(token);
    if (meaningful.length >= 5) break;
  }

  const chinese = matchChinese(text);
  const merged = [...meaningful, ...chinese.filter((t) => !meaningful.includes(t))];

  return clampSlug(merged.slice(0, 4).join('-').replace(/-+/g, '-').replace(/^-|-$/g, ''));
}

/**
 * Generate a session workspace directory name.
 *
 * @param {object} input
 * @param {string} [input.text]       title or first user message
 * @param {number} [input.createdAt]  session creation time (epoch ms)
 * @param {'semantic'|'timestamp'} [input.strategy]
 * @param {string} [input.fallbackKey] stable entropy for the timestamp form
 * @returns {{ dirName: string, semantic: boolean }}
 */
export function generateDirName(input = {}) {
  const { text, createdAt = Date.now(), strategy = 'semantic', fallbackKey = '' } = input;

  if (strategy === 'semantic') {
    const slug = slugify(text);
    if (slug.length > 0) {
      return { dirName: clampSlug(slug), semantic: true };
    }
  }

  return { dirName: timestampName(createdAt, fallbackKey), semantic: false };
}