# 更新记录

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