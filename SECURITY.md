# 安全说明

这个插件会在你的磁盘上创建和删除目录、写一个映射文件、注入一段提示词、注册一条只读 HTTP 路由。下面是它到底碰什么、边界在哪、以及发现问题时怎么报。

## 支持的版本

只维护最新的次版本（当前 `1.5.x`）。修复会先发到 npm，再回填到 `master`。

## 报告漏洞

用 GitHub 的私有渠道，不要开公开 issue：

<https://github.com/Alail691/dsh-better-workplace/security/advisories/new>

请附上版本、DSH 版本、复现步骤，以及相关文件的实际内容（sidecar、目录结构）。会尽快回复。

## 它会碰的数据

| 对象 | 位置 | 用途 |
| --- | --- | --- |
| 会话目录 | `<工作区>/YYYYMMDDHHmmss/` 及五个分类子目录 | 每个会话的产出 |
| 映射文件 | `<工作区>/.dsh-better-workplace.json` | SessionId → 目录名、创建时刻 |
| 提示词 | 会话的 system context（`order: 125`） | 告诉模型该往哪写 |
| 只读路由 | `/better-workplace/api/sessions` | 给侧栏 hover 卡片提供目录名与时刻；需要令牌，不返回绝对路径 |

不联网、不上传、不读工作区以外的文件（唯一的例外是 `~/.dsh/storages/session_projcache/sessions/<id>.json`，只在恢复会话需要回填时间时读取，只取 `identity.createdAt` 一个字段）。

## 边界：这不是沙箱

**必须说清楚的一点**：`tools.guard` 只拦写入类工具的参数（`write`、`edit`、`ops_write_file` 等）。它拦不住 `ops_bash`/`pwsh` 里的 `Set-Content`、`mkdir`、`rm`。它是一层"防止模型把东西丢在工作区根目录"的整洁性约束，不是安全隔离。

真正的边界是 DSH 自己的文件策略（`workspace-write` / `danger-full-access`）。想要强制隔离，请依赖它，而不是本插件。

## 只读路由的访问控制

DSH 的 `webServer` 载体不提供任何鉴权（它的源码原话是 owns no authentication or Origin policy），鉴权只加在 Connection 注册的 Host API 上。所以插件自己加，按顺序：

1. `GET` / `HEAD` 之外的任何方法 → `405`。
2. `Host` 必须是回环地址（`127.0.0.1` / `localhost` / `[::1]`）且端口等于当前监听端口 → 否则 `403`。这条是给 DNS rebinding 用的：恶意站点能把域名解析到内网地址，但它改不了 `Host` 里的主机名与端口。
3. 带 `Origin` 头且与 `Host` 不同源 → `403`。
4. `x-bwp-token` 必须与本次进程内生成的 UUID 常量时间相等 → 否则 `401`。令牌经 `webserver/index-inject` 注入到已鉴权的页面（`{ kind: 'global', name: '__BWP__', value: { token } }`）。

响应一律带 `cache-control: no-store` 与 `x-content-type-options: nosniff`，401/403 的响应体里没有任何会话数据。

## 已知风险与对应的处理

| 风险 | 处理 |
| --- | --- |
| 误删用户目录 | 删除前要求行里记录的目录身份（`dev`+`ino`，退化为创建时间）与磁盘上的目录一致，再要求「父目录是本进程挂载过的工作区根」且「内容只剩插件建的空分类子目录」。缺身份的旧行、用户手工建的目录、有内容的目录都只移出映射，不碰磁盘 |
| 映射文件被手改指向别处 | 行指向的目录父级不在挂载集合里、或目录身份对不上时，直接丢弃该行，既不清洗也不删除 |
| 路由泄露磁盘布局 | 只返回目录名与时刻，不返回绝对路径；`cache-control: no-store` |
| 本机其他程序 / 恶意网页读路由 | 需要进程内令牌，`Host` 限回环加当前端口，`Origin` 必须同源，非只读方法 405 |
| 会话 id 被构造成 `../../x` | 行加载时校验 id 形状（单个安全段），投影缓存文件名也先过同一道校验并确认落在 DSH 目录内 |
| 模型改写映射文件把自己指到别处 | 映射文件不再享受 dotfile 豁免，`write` / `edit` 一律被拒 |
| 删除与检查之间的竞态 | 删除前把目录解析成真实路径，要求它的父级等于挂载根的真实路径（挡掉工作站目录被换成目录联接）；再逐个子目录 `rmdir` 加最后的空目录 `rmdir`，永不使用递归删除 |
| 映射文件被换成符号链接 | 保存前 `lstat` 拒绝链接，写入走「同目录临时文件 + `rename`」原子替换，即使链接在检查后出现也只会被替换而不会被跟随 |
| 工作区里的链接指向外部 | 字面路径在根内、真实路径在根外时直接拒绝，不再按「根外写入」放行 |
| 会话之间互相写对方目录 | guard 拒绝，并提示本会话的正确目录 |
| 用首条消息构造恶意目录名 | slug 只保留字母数字与连字符（中文按词白名单），`..`、路径分隔符、Windows 保留设备名（`con`/`nul`/`com1`…）一律回落到 `YYYYMMDDHHmmss` |
| 映射文件被其他账户读取 | POSIX 上以 `0600` 写入 |
| 符号链接 / 8.3 短名把写入引到工作区外 | guard 先把 target 与工作区根、本会话目录、其他会话目录全部换算成 `realpath` 再比较；仍然存在的边界见上文「非沙箱」 |
| 会话中途被注入"写到别处"的指令 | guard 仍拒绝根目录写入；写进本会话目录内的任意位置是允许的，这是设计意图 |

## 供应链

- **零运行时依赖**：`dependencies` 为空，没有传递依赖，没有 `postinstall`。
- **发布带 provenance**：CI 用 `npm publish --provenance`，可 `npm audit signatures` 校验。
- **CI 动作按 commit SHA 固定**：发布流水线持有 `contents: write` 与 `id-token: write`，标签被移动等于直接投毒，所以不用 `@v4` 这种浮动引用。
- **发布前跑测试**：`npm run check` 与 `npm test` 都在打包之前，测试不过不出包。
- **包内容白名单**：`package.json` 的 `files` 只列运行时需要的文件与插图，开发脚本不进包。

## 关掉它

```bash
dsh plugin --profile desktop remove dsh-better-workplace
```

再从 profile 的 `package.json` 里删掉 `dsh.profile.bundles` 中的 `"dsh-better-workplace"`。已经建好的目录和映射文件不会被删除；想清理就手工删目录和 `.dsh-better-workplace.json`。

只想关掉拦截、保留目录管理：配置 `guardEnabled: false`。
