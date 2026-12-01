# 更新记录

## 1.6.0

分类子目录改为按需创建：会话目录一开始是空的，只有真正往某一类写文件时才建出对应目录，没用到的类别不再留下空目录。

- **不再预建五个目录**。`ensureWorkspace` 只建会话目录本身，取消 `docs/src/data/assets/tmp` 的批量 `mkdir`。
- **写入时建目录**。工具守卫在放行「写入本会话目录」时，检查目标路径的第一段是否属于分类目录，若是则同步 `mkdirSync` 出那一层——这是唯一一处创建分类目录的地方，因此不会出现空目录。
- **提示词随之变化**。不再写「已预建分类子目录」，改为「第一次往某一类写文件时才出现，没有用到的类别不会留下空目录」。
- **空壳回收兼容两种形态**。`isOnlyScaffold` 现在把「完全没有任何条目」也算作可回收：旧版本留下的带空分类目录的空壳，与新版本的空目录，都能在草稿被复用时清掉。
- **插图同步**。overview 的图注改为「分类子目录在第一次写入时才创建」，lifecycle 的 `mkdir` 行不再列出五个目录。
- **测试**：83 → 87 条。新增「打开草稿不建任何目录」「分类目录随第一次写入出现」「只出现被写过的分类」「命名分类目录本身不额外创建」。

## 1.5.2

审查中发现的三处「凭形状判断、不凭证据判断」的地方改成凭证据：

- **删除前先证明所有权**。每一行记录创建时目录的 `dev`+`ino`（不可用时退化为创建时间）；不一致、或旧行没有身份时，只把行移出映射，不动磁盘。以前只校验「父目录是挂载根 + 内容只剩空分类子目录」，一个恰好同名的用户空目录会被误删。
- **映射文件不再写穿链接**。保存前 `lstat` 拒绝符号链接，写入改为「同目录临时文件 + `rename`」原子替换；后者即使链接在检查之后出现，也只会替换链接本身，不会写到它指向的文件上。
- **删除前解析真实路径**。会话目录被换成目录联接时，分类子目录的 `rmdir` 会穿到联接目标；现在要求真实路径的父级等于挂载根的真实路径，否则放弃删除。
- **守卫多一条链接规则**：字面路径在工作区内、真实路径在区外时拒绝，不再按「根外写入」放行。
- **映射文件对工具永久关闭**：即使把 `.dsh-better-workplace.json` 写进 `allowRootFiles` 也拒绝。
- **`Host` 端口必须精确匹配**（服务尚未监听时除外）。

## 1.5.1

第二轮安全加固，来自外部审计（`security-review.md`），每条都有对应断言：

- **只读路由加了鉴权**：进程内 UUID 令牌经 `webserver/index-inject` 注入页面，请求必须带 `x-bwp-token`（常量时间比较）；`Host` 限回环地址加当前端口（挡 DNS rebinding）；带 `Origin` 时必须同源；非 `GET`/`HEAD` 返回 405。无令牌的响应只有状态码，没有任何会话数据。
- **删除路径彻底去掉递归删除**：改为逐个子目录 `rmdir` 加最后的空目录 `rmdir`，检查与删除之间出现任何东西都只会让删除失败。
- **guard 的放行链收紧**：路径含 `..` 直接拒绝；映射文件不再享受 dotfile 豁免；target 与工作区根、本会话目录、其他会话目录全部换算成 `realpath` 再比较（junction、8.3 短名、符号链接不再能骗过文本比较）。
- **映射文件的行开始校验**：会话 id 必须是单个安全段、目录名必须符合插件命名形状、父目录必须是已挂载的工作区根；不合格的行直接丢弃，不清洗、不删除、不广播。
- **投影缓存读不出 DSH 目录**：`persistedCreatedAt` 先校验 id 形状，再确认拼出来的路径落在 `~/.dsh` 之内。
- 新增 Case 10（13 条断言）：无令牌 401、错令牌 401、外来 `Host` 403、跨源 `Origin` 403、`POST` 405、写入路径含 `..` 被拒、根级 dotfile 被拒、遍历型映射键被丢弃、合法行仍然可用。
- 客户端 `loadMap` 在没有令牌时既不发请求也不缓存空结果 —— 令牌一出现就立刻取到映射。
## 1.5.0

面向插件市场上架的安全加固。行为变化只有一处（路由不再返回绝对路径），其余都是把「能删什么、能说什么、能装什么包」收紧。

- **路由不再泄露磁盘布局。** `/better-workplace/api/sessions` 原来返回 `{ dir: 绝对路径, at }`，任何能访问本地 HTTP 服务的客户端都能读到工作区的完整路径与账户名。现在只返回 `{ name: 目录名, at }`；客户端仍兼容旧的 `dir` 字段。
- **删除操作加了两道锁。** 原先只要目录是空树就回收。现在必须同时满足：父目录是本进程真正挂载过的工作区根（`isUnderMountedRoot`），且内容只有插件创建的空分类子目录（`isOnlyScaffold`）。手工编辑过的 sidecar、从别的机器拷来的映射、或用户自己建的空文件夹，都不会再导致误删。
- **异常的映射行直接丢弃。** 指向工作区之外的目录不会被删、也不会再出现在路由响应里，避免路由被用作探测任意路径是否存在的工具。
- **首条消息构造不出危险目录名。** `clampSlug` 现在拒绝 `..`、结尾点号与空白，以及 Windows 保留设备名（`con`/`nul`/`aux`/`com1`…），这类输入一律回落到 `YYYYMMDDHHmmss`，不再可能让 `mkdir` 抛 EPERM 把会话卡死。
- **sidecar 以 `0600` 写入**（有 POSIX 权限位时生效）：它是「会话 → 目录」的磁盘布局说明，不该让同机其它账户随便读。
- 新增 `SECURITY.md`：威胁模型、明确写出「工具守卫不是沙箱」、私有报告渠道、关闭与卸载方法。
- 两份 README 增加「安全」章节；架构树补 `SECURITY.md` 与 `verify_glyphs.py`；断言数更新为 64（宿主）+ 41（客户端契约）。
- CI 加固：`actions/checkout`、`setup-node`、`upload-artifact`、`download-artifact` 全部改为按 commit SHA 固定（该流水线持有 `contents: write` 与 `id-token: write`，标签被移动等于投毒）；打包前新增 `npm test`。
- 发布包瘦身：`files` 从整个 `assets/` 收窄为 `assets/{zh,en}/*.png`，开发脚本与测试不再进包；补上 `SECURITY.md` 与 `LICENSE`。

## 1.4.6

- 安装文档修正：`--profile` 后面原来写 `web`，桌面版实际启动的是 `desktop`。名字对不上时 DSH 会新建一个 profile，插件装进新 profile，正在用的界面看不到——这是「装了没反应」最常见的原因。两份 README 都改成 `desktop` 并说明怎么查看本机 profile。
- 版本示例从 `@1.4.3` 更到 `@1.4.5`；Release tgz 的下载地址改成真实可用的 `releases/download/v1.4.5/...`（`latest/download/` 也必须写全文件名）。
- 新增「卸载」小节：`dsh plugin --profile desktop remove` 之后还要手动删 `dsh.profile.bundles` 里那一行，pnpm 不会动装配清单。
- 补充 `dsh` 不在 PATH 时的启动器完整路径。

## 1.4.5

- 修复插图：`assets/zh/overview.png` 左栏最后一行的「…还有几十个」原先用代码字体（Consolas）绘制，中文字形缺失变成一排方框。现在中英两张图都按字符串内容选字体，中文走黑体，ASCII 仍走代码字体。
- 修复插图：`hover-card` 脚注里的全角空格在英文图（Segoe UI）同样缺字，改用常规空格。
- 新增 `assets/verify_glyphs.py`：用 `.notdef` 位图比对，一次性查出「某段文字用了没有对应字形的字体」，改图后跑一遍代替肉眼检查。
- `assets/render.py` 的渲染入口加了 `if __name__ == "__main__"`，可安全被其它脚本 import。

## 1.4.4

- 两份 README 新增「收录声明」章节：授权 DSH Plugin（https://dsh-plugin.org/）收录本仓库并展示插件信息，同时列出 npm 一键安装与源码安装命令。
- 仓库已加 GitHub topic `dsh-plugin`，满足插件市场自动扫描要求。
- `package.json` 补充 `keywords`，便于插件市场与 npm 检索。

## 1.4.3

- 包已发布到 npm：`npm view dsh-better-workplace version` 可查到；`dsh plugin add dsh-better-workplace`、DSH 面板里的「添加插件」输入裸包名都能直接装，不再需要 `github:` 前缀。
- 两条 README 的安装章节改为「npm 包名优先」，GitHub 地址与 Release 压缩包降为备选路径。
- 新增 npm 版本徽章。

## 1.4.2

- 新增发布流水线：推送 `v*` 标签后，GitHub Actions 会核对语法、打出 `dsh-better-workplace-<版本>.tgz` 与源码 `zip`、生成 `SHA256SUMS`，并创建 Release。配置 `NPM_TOKEN` 后同一条流水线还会发布到 npm。
- 新增 `CHANGELOG.md`、许可证与发布徽章；仓库行尾统一为 LF。
- 安装文档重写：说明「添加插件」要填仓库地址（`github:Alail691/dsh-better-workplace`）而不是裸包名，并给出命令行、Release 压缩包、手工挂载三条路径。
- 记录 `ERR_PNPM_NO_MATCHING_VERSION` 这个会静默阻断任何插件安装的陷阱。

## 1.4.1

- 修复：空白会话（还没发过消息）的 hover 卡片会显示上一次的时间。空白会话现在显示读取时刻，发出第一条消息后显示该会话目录名对应的绝对时刻。
- 修复：宿主路由不再把「刚建好、仍为空」的目录误判成废弃草稿。

## 1.4.0

- 新行为：新开对话不再立刻建目录。目录在**第一条消息到达时**创建，用那一刻的时间命名，所以误建的空白对话不会留下任何目录。
- 新行为：空目录会被回收——会话关闭时若目录里只有空的分类子目录，直接删除；只要里面有一个真实文件就保留。
- 新行为：恢复历史会话时，若其映射指向的目录已被清空，同样回收并重新建。
- 会话事件的 `time` 字段被用作目录时间戳，替代不可靠的 `header.createdAt`。

## 1.3.4

- 修复：从 DSH 自己的会话投影缓存里回填的创建时刻只留在内存，重启后又丢失。现在回填后会写回 sidecar。

## 1.3.3

- 修复：恢复的会话不触发 `session/created` 与 `agent/created`，导致 hover 卡片拿不到时间。改为三个来源——sidecar、每轮 prompt 装配时的回填、DSH 的 `session_projcache` 投影缓存。

## 1.3.2

- 修复：hover 卡片时间此前从目录名反解析，语义命名的目录解析不出时间。现在宿主直接下发 `at`，sidecar 里也持久化该字段。

## 1.3.1

- 修复：`/better-workplace/api/sessions` 一直 404。`webServer` 服务晚于插件装配，`ctx.get('webServer')` 在 `apply` 阶段必然返回 `undefined`，改为 `ctx.inject(['webServer'], …)` 等待服务就绪后再注册路由。

## 1.3.0

- 新功能：侧栏会话 hover 卡片显示 `YYYY-MM-DD HH:mm:ss` 绝对时间，与工作目录名逐位对应。通过 `sidebar.session.row.hover` 插槽注入，并用 CSS 隐藏原生相对时间那一行；工作区卡片保持原样。

## 1.2.0

- 目录命名改为 `YYYYMMDDHHmmss`（会话开始的本地时间），不再使用语义 slug 作为默认策略，也不再使用任何路径片段。
- 语义命名仍可用：`namingStrategy: 'semantic'`。
- 修复：`session-store.loadSync` 在挂第二个工作区根目录时会清空已注册映射。
- 修复：目录名冲突后缀改为递增序号 `-2` / `-3`。

## 1.1.0

- 完全重写：旧版调用了三个不存在的 API（`agent.inject(string)`、`session.header.title`、把 `fs/write-intent` 当成拒绝钩子），因此从未生效。
- 新实现基于真实 API：`session/created`、`session/event`、`agent/created`、`session/disposed` 事件，`systemPrompt.context` 注入，`tools.guard` 拦截。
- 工具层拦截覆盖 `write` / `edit` / `ops_write_file` / `ops_apply_patch` 等写工具；shell 类工具不拦截。

## 1.0.0

- 首版。