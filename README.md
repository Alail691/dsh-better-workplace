# dsh-better-workplace

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)
[![release](https://img.shields.io/github/v/release/Alail691/dsh-better-workplace)](https://github.com/Alail691/dsh-better-workplace/releases)
[![npm](https://img.shields.io/npm/v/dsh-better-workplace.svg)](https://www.npmjs.com/package/dsh-better-workplace)

> 给 DeepSeek Harness（DSH）的每个对话一个独立工作目录。
> 每个对话都有自己的分类文件夹，工作区根目录不再是杂物堆。

**简体中文 | [English](README.en.md)**

![工作区结构对比：之前根目录堆满文件，之后每个对话一个时间戳目录](assets/zh/overview.png)

> **这是软隔离，不是沙箱。** 插件在提示层和工具参数层劝住模型，用来防手滑；`ops_bash` / `pwsh` 里的重定向、`git`、任何不经过写入工具的命令都能绕过它。真正的隔离边界是 DSH 自己的文件策略（例如 `workspace-write`）。详见 [SECURITY.md](SECURITY.md)。

## 问题

DSH 的 agent 会把生成的文件全部丢在工作区根目录，越用越乱：

```
workplace/                     # 之前
├── script.py
├── output.csv
├── data.json
├── report.md
├── image.png
├── temp.log
├── test.py
├── result.txt
└── ……还有几十个
```

时间一长，你分不清哪个文件属于哪次对话，删也不能删、留也不想留。

## 解决方案

每个对话得到**一个**文件夹，名字取第一条消息到达的那一秒（`YYYYMMDDHHmmss`），这次对话产生的所有东西都放在里面，并按类型分开：

```
workplace/                          # 之后
├── 20261130145430/                 # 对话开始于 14:54:30
│   ├── docs/                       # 文档、报告、方案
│   ├── src/                        # 代码、脚本
│   ├── data/                       # CSV、JSON、数据集
│   ├── assets/                     # 图片、媒体资源
│   └── tmp/                        # 临时文件、日志
├── 20261130150712/
│   ├── docs/
│   └── src/
└── .dsh-better-workplace.json      # 会话 ID → 目录 的映射
```

**新建对话不会立刻建目录。** 文件夹在第一条消息到达时才出现，所以误开的窗口关掉后什么都不留下——既不会遗留空文件夹，也不会有下一个对话继承它的时间戳。

把鼠标移上去，侧栏卡片显示的就是同一条时刻，只是换成可读格式——`2026-11-30 14:54:30`，而不是原来的「3 分钟前」——卡片和文件夹名永远对得上。

![侧栏会话卡片：相对时间换成绝对时刻](assets/zh/hover-card.png)

## 工作原理

三部分：两层负责强制，一层负责告知，再加一个浏览器侧让文件夹名在你看的地方变得可读。

| 层 | 机制 | 拦住什么 |
|----|------|---------|
| 1 | `tools.guard()` | 每一次 `write` / `edit` / `ops_write_file` / `apply_patch`，只要落点是工作区根目录或**别的会话**的目录，就拒绝 |
| 2 | `systemPrompt.context()` | 不是强制，而是在每一轮装配时告诉**这个** agent：哪个目录是它的、哪类文件该进哪个分类目录 |
| 3 | 浏览器侧（`lib/client.js`） | 侧栏会话 hover 卡片：把文件夹的 `YYYYMMDDHHmmss` 渲染成 `YYYY-MM-DD HH:mm:ss`，替换掉卡片原本显示的相对距离 |

一个目录的寿命等于一次对话的寿命。`session/created` 和 `agent/created` 只是**挂起**会话：记为 pending，并告知模型「目录还不存在」。第一条 `user/message` 才真正分配目录，而且用的是**这个事件自带的 `time`**，不是 `header.createdAt`——所以一个开了一小时的窗口不会被命名成一小时前。挂起状态就消失的会话，一个字节都不会写进磁盘。

![目录生命周期](assets/zh/lifecycle.png)

如果 sidecar 里还留着一行指向某次草稿的空壳（被放弃的窗口、草稿期间 DSH 重启），它会在三个时机被回收：被 adopt 时、被 dispose 时、下一次装配时。判据是「只含空分类目录」——里面有任何一个真实文件，整个目录就绝不动。

守卫把相对路径解析到**工作区根**（会话的 `cwd`），而不是 DSH 进程的 cwd，比较前会归一化 Windows 盘符大小写与分隔符。Shell 命令不会被解析：`ops_bash` / `pwsh` 字符串里的路径字面量在这个层面够不到，这一版 DSH 在文件系统层也没有提供否决钩子。

hover 卡片自带的那行是相对距离（「3 分钟前」），它由客户端会话摘要算出，而摘要里没有创建时间。所以绝对时刻必须从宿主侧送过来：`/better-workplace/api/sessions` 发布 `sessionId → { name, at }`（文件夹名，不是绝对路径；请求必须带 DSH 注入到页面的令牌），`at` 就是会话的 `header.createdAt`，浏览器侧把 `at` 渲染成 `YYYY-MM-DD HH:mm:ss`。光靠目录名不够——`semantic` 策略的目录名一个数字都没有——所以时刻是**随目录一起发布**的，而不是从名字里反解。`at` 有三个来源，按顺序：sidecar 行、装配时读到的 `header.createdAt`、以及早于该字段的行从 DSH 自己的 `session_projcache` 里捞。卡片那行相对时间只对会话卡片隐藏——Workspace 卡片没有会话文件夹，保持原样。

还没写过字的对话没有文件夹，而 DSH 报的 `updatedAt` 是 `Math.max(header.createdAt, lastPromptAt ?? 0)`——对空白会话来说就是**第一次开窗**的时刻，因为在你发出提示之前 DSH 会一直把同一个空白会话递回来。照它显示，今天开的对话会被标成很久以前；所以空白会话直接盖上「读取这一刻」的时间，而那也正是第一条消息落地后文件夹会被命名的时刻。

## 安装

这是一个标准 DSH 插件包（`package.json` 里声明了 `dsh.bundle.patch`），并且已经发布到 npm。四种装法，任选其一。

### 一、在 DSH 界面里装（最省事）

1. 打开侧栏的插件面板 →「添加插件」
2. 输入包名：

   ```
   dsh-better-workplace
   ```

3. 确认安装，DSH 会把包装进当前 profile 并启用。

如果这台机器的 profile 装不了 npm 包（见下面「安装前先确认 profile 能装包」），就把输入框里的内容换成 GitHub 地址，效果一样：

```
github:Alail691/dsh-better-workplace
```

### 二、用命令行装

`--profile` 后面必须是**你现在这个应用实际启动的那个 profile**。桌面版就是 `desktop`；`web`、`tui`、`headless` 只是命令行模板名。名字写错时 DSH 会**新建**一个 profile（`dsh plugin --profile <name>` 首次使用即初始化），插件装进那个新 profile，你正在看的界面自然看不到它——这是「装了却没反应」最常见的原因。

```bash
# 先确认这台机器上有哪些 profile
ls ~/.dsh/profiles

# 装进桌面版正在用的那个 profile
dsh plugin --profile desktop add dsh-better-workplace
```

> 终端里没有 `dsh` 命令时，用应用目录下的 `resources\runtime\cli\bin\dsh.cmd` 全路径执行；能跑通 `dsh --version` 就说明它在 PATH 里。

`add` 之后的参数会原样交给 pnpm，所以下面几种写法都成立：

```bash
# 指定版本
dsh plugin --profile desktop add dsh-better-workplace@1.4.5

# 直接从 GitHub 仓库装
dsh plugin --profile desktop add github:Alail691/dsh-better-workplace

# 从 Release 里的 tgz 安装（不需要 git；`latest/download/` 也得写全文件名，所以这里钉住一个具体版本）
dsh plugin --profile desktop add https://github.com/Alail691/dsh-better-workplace/releases/download/v1.4.5/dsh-better-workplace-1.4.5.tgz

# 从本地目录安装
dsh plugin --profile desktop add /path/to/dsh-better-workplace
```

### 三、手工挂载（完全离线，改动最少）

```bash
git clone https://github.com/Alail691/dsh-better-workplace.git
```

然后让 profile 的 `node_modules` 指向它（不需要拷贝）：

```powershell
# Windows
cmd /c mklink /J "%USERPROFILE%\.dsh\profiles\web\node_modules\dsh-better-workplace" "路径\dsh-better-workplace"
```

```bash
# macOS / Linux
ln -s /路径/dsh-better-workplace ~/.dsh/profiles/desktop/node_modules/dsh-better-workplace
```

再把这个包名写进 profile 的 `package.json`：

```jsonc
{
  "dsh": {
    "profile": {
      "bundles": [
        // …其它组合包
        "dsh-better-workplace"
      ]
    }
  }
}
```

每个 [Release](https://github.com/Alail691/dsh-better-workplace/releases) 都附带三个文件，可以离线校验后再安装：

| 文件 | 用途 |
| --- | --- |
| `dsh-better-workplace-<版本>.tgz` | npm 产物，可直接被 pnpm / `dsh plugin add` 安装 |
| `dsh-better-workplace-<版本>.zip` | 源码压缩包，想改代码或对比差异时用 |
| `SHA256SUMS` | 上面两个文件的 SHA-256 |

```bash
sha256sum -c SHA256SUMS     # 全部 OK 再装
```

### 安装前先确认 profile 能装包

如果 profile 的依赖里有源上已经不存在的版本，pnpm 会在解析阶段整体失败，任何插件都装不进去。典型例子：

```
ERR_PNPM_NO_MATCHING_VERSION  No matching version found for dsh-purge@^1.2.1
（该包现在只剩 0.0.0-stage）
```

遇到这种情况，先把它改成实际存在的版本或从依赖里删掉，再装本插件。

### 卸载

```bash
dsh plugin --profile desktop remove dsh-better-workplace
```

pnpm 只删包，不会动装配清单：再打开 profile 的 `package.json`，把 `dsh.profile.bundles` 里的 `"dsh-better-workplace"` 那一行删掉，然后重启 DSH。已经建好的会话目录和 `.dsh-better-workplace.json` 不会被动。

### 装完

重启 DSH（或者等插件热重载）。之后**新开一个对话**，发出第一条消息时就会看到按时间命名的工作目录。已经存在的对话不受影响——它们的目录在创建时就定下了。

## 配置

写进 profile 的 `cordis.patch.yml`：

```yaml
- id: better-workplace
  config:
    guardEnabled: true          # 拒绝写入工作区根目录
    namingStrategy: datetime    # datetime | semantic | timestamp
    categoryDirs:               # 分类子目录
      - docs
      - src
      - data
      - assets
      - tmp
    # workplaceRoot: /custom/path  # 可选：覆盖工作区根
```

### 选项

| 选项 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `guardEnabled` | `boolean` | `true` | 拒绝落在工作区根目录或别的会话目录里的写入。设为 `false` 即只保留提示、不做拦截。 |
| `categoryDirs` | `string[]` | `['docs','src','data','assets','tmp']` | 每个会话目录内的分类子目录。 |
| `namingStrategy` | `'datetime' \| 'semantic' \| 'timestamp'` | `'datetime'` | `datetime`：会话开始时刻 `YYYYMMDDHHmmss`；`semantic`：取首条消息的 slug；`timestamp`：`YYYY-MM-DD-hash6`。 |
| `namingScript` | `'auto' \| 'zh' \| 'en'` | `'auto'` | `semantic` 名字允许的字符集。 |
| `allowRootFiles` | `string[]` | `[]` | 仍允许留在根目录的文件名，例如 `[README.md]`。点开头文件与 sidecar 始终允许。 |
| `locale` | `'zh' \| 'en'` | `'zh'` | 注入提示文本的语言。 |
| `workplaceRoot` | `string` | 自动探测 | 覆盖工作区根；留空即自动探测。 |
| `verbose` | `boolean` | `false` | 打印目录改名日志。 |

## 目录命名

### `datetime` 策略（默认）

文件夹以**对话开始的时刻**命名，精确到秒：`YYYYMMDDHHmmss`，本地时间。

- 会话开始于 2026-11-30 14:54:30 → `20261130145430/`

性质：

- 整场会话**稳定不变**——之后不会重命名，你之前看到的路径一直有效；
- 没有 slug、没有音译、没有路径片段、没有随机哈希；
- 在任何文件管理器里都按时间顺序排列；
- 同一秒内开始两个会话（脚本批量开窗）时，第二个得到 `-2`，第三个 `-3`，依次类推。

### `semantic` 策略（可选）

从首条消息里取可读的 slug，在那条消息到达时把时间戳目录改名一次。

- "Build a Python web scraper for product data" → `build-python-scraper-product`
- "帮我用 python 写个网页爬虫" → `build-python-web-scraper`（`namingScript: zh` 时优先中文关键词映射）

### `timestamp` 策略

`YYYY-MM-DD-hash6`，稳定，例如 `2026-11-28-a1b2c3`。

## 分类子目录

分类子目录**按需创建**：第一次往某一类写文件时，插件才建出对应的目录。
一场对话只写代码，就只会有 `src/`；没有用到的类别不会留下空目录。

| 目录 | 用途 |
|------|------|
| `docs/` | 文档、报告、markdown、纯文本 |
| `src/` | 源代码、脚本、可执行产物 |
| `data/` | 数据集、CSV、JSON、数据文件 |
| `assets/` | 图片、音视频、静态资源 |
| `tmp/` | 临时文件、日志、草稿 |

## 结构

```
dsh-better-workplace/
├── index.js              # 宿主入口：name / inject / apply(ctx, config)
├── lib/
│   ├── dir-namer.js      # datetime（默认）、semantic slug、timestamp hash
│   ├── path-utils.js     # 路径提取、解析、包含关系判定
│   ├── session-store.js  # 会话 ID → 目录 的持久映射（sidecar）
│   └── client.js         # 浏览器侧：会话 hover 卡片时间（web bundle）
├── test/
│   ├── harness.mjs       # 87 条断言，不需要 DSH：node test/harness.mjs
│   └── client.mjs        # 46 条断言，不需要浏览器：node test/client.mjs
├── locale/
│   ├── en.json           # 插件元数据（标题、描述）
│   └── zh.json           # 中文元数据
├── assets/
│   ├── zh/               # 中文插图（README.md 使用）
│   ├── en/               # 英文插图（README.en.md 使用）
│   ├── render.py         # 生成六张图（zh/en × 3）
│   ├── check.py          # 检测文字重叠与贴边
│   └── verify_glyphs.py  # 逐字形检查缺字（.notdef 方框）
├── cordis.patch.yml      # 插件注册与默认配置
├── package.json          # dsh.bundle + dsh.client 声明
├── icon.svg              # 插件图标
├── SECURITY.md           # 威胁模型与漏洞报告渠道
├── CHANGELOG.md          # 版本记录
├── LICENSE               # MIT 许可证
├── README.md             # 简体中文（默认，GitHub 首页显示）
├── README.en.md          # English
└── .github/workflows/    # 打 tag 时自动构建 Release
```

### 流程

```
新建对话
    │
    ▼
session/created → adopt() → 挂起：不建目录，提示「还没有产出目录」
    │  （若 sidecar 有行指向空壳，在此回收）
    │
    ▼
第一条 user/message → 用它自带的 event.time 命名目录
    │
    ▼
mkdir workplace/<时刻>/            # 分类子目录在第一次写入时才创建
    │
    ▼
（仅 namingStrategy: semantic）同一条消息把它改名一次
    │  "帮我用 python 写个网页爬虫" → "python-web-scraper"
    │  datetime 目录是终态，永不改名
    │
    ▼
草稿未发消息即关闭 → 目录不存在，sidecar 无行
    │
    ▼
每轮装配 → systemPrompt.context() 告知本会话的目录
    │
    ▼
模型写文件 → tools.guard() 检查解析后的落点
    │  write(file_path="output.txt")   → workplace/output.txt      → 拒绝
    │  write(file_path="src/main.py")  → workplace/<自己>/src/...  → 放行
    │  write(file_path="my-repo/x.md") → workplace/my-repo/x.md    → 放行
    │  write(file_path="<别的会话>/x.md")                          → 拒绝
    │
    ▼
侧栏会话 hover 卡片 → 宿主路由 /better-workplace/api/sessions
    │  sessionId → { dir: "20261130145430", at: <epoch ms> }
    ▼
lib/client.js → 插槽 'sidebar.session.row.hover' → "2026-11-30 14:54:30"
    │  （CSS 只对会话卡片隐藏它自己那行相对时间）
```

Shell 重定向**不会**被拦截：这一版 DSH 在文件系统层没有否决钩子（`fs/write-intent` 带的是乐观并发版本号，不是许可决定），所以 `echo x > file` 这类写法只能靠提示规则覆盖。

## 已知限制

1. **会话 cwd 不可变。** DSH 的 `SessionHeader.cwd` 在创建时确定，之后不能改。本插件**不**切换 cwd，只做软隔离（提示 + 守卫）。Shell 工具（`ops_bash`、`pwsh`）仍以工作区根为默认目录，由提示规则引导模型先 `cd` 进自己的目录。

2. **目录名在第一条消息到达时确定。** 默认 `datetime` 策略下，文件夹以那条消息被记录的那一秒命名，之后不再改名，所以你任何时刻看到的路径都仍然有效。只有 `semantic` 模式会改名，且只在那一刻改一次。

3. **会话之间不能交叉写。** 一个会话写不进另一个会话的目录。根目录里**原有**的目录（某个仓库、某个笔记夹）保持可写——被管住的只有根部浅层表面与兄弟会话目录。

4. **`.dsh-better-workplace.json` 是映射文件。** 会话 → 目录的映射存在这里，位置就在工作区根（这是插件唯一被允许写进根的文件）。删掉它，恢复的会话就失去映射，会拿到一个全新目录。

5. **只管根部表面。** 落点直接在根（`workplace/output.csv`）或在别的会话目录内时才拦。嵌在既有项目目录深处的写入一律放行，所以在工作区里放一个 git 仓库照样能用。工作区根之外的写入完全不碰。

6. **没有 HTTP 宿主时，卡片时间会退化。** 绝对时刻经 `/better-workplace/api/sessions` 以 `{ name, at }` 形式下发（只有目录名，没有绝对路径）。路由注册在 `ctx.inject(['webServer'], …)` 的子 fiber 里——不是本插件自己的 `inject`（那会让没有 HTTP 的载体整个插件不激活），也不是 `ctx.get('webServer')` 探测（apply 阶段服务还没装配，只会拿到 `undefined`）。没有 `webServer` 的宿主仍然保留守卫与提示上下文，只是不注册路由，卡片退回到会话的 `updatedAt`——那是最后活动时间，不是创建时刻。

7. **卡片时间依赖生成的类名子串。** DSH 输出的 CSS module 类名带哈希前缀（`wnFoaW_hoverTime`），所以替换行用 `[class*="hoverTime"]` 加 `:has([class*="hoverStatus"])` / `:has([class*="hoverArchived"])` 来限定作用域，从而不碰 Workspace 卡片。将来 DSH 若改了这些类名，卡片会退回原生的相对时间，而不会把侧栏弄坏。

8. **Shell 重定向不受检查。** `echo x > file`、`python script.py --out out.csv` 这类路径对工具守卫不可见。注入的提示规则要求模型先 `cd` 进自己的会话目录，这是这一层唯一的防线。

9. **回收只删空目录。** 只有当文件夹里什么都没有、或只剩空的分类子目录时才删除——那正是未使用的草稿留下的空壳。里面任意深度只要有一个真实文件，整个文件夹就被保住。别的东西从不删除。

10. **空白对话显示的是「读取这一刻」，不是存储的时间。** DSH 会保留一个空白会话并反复复用，直到你发出提示，所以它本身没有有意义的时间戳——它的 `updatedAt` 是那个窗口**第一次**打开的时刻，可能是很久以前。因此在第一条消息到达之前，卡片盖的是当前时刻；此后显示文件夹的确切时刻，两者与目录名逐字符一致。

## 安全

- **不是沙箱。** 工具守卫只拦写入类工具的参数，拦不住 `ops_bash` / `pwsh` 里的重定向与脚本。真正的隔离边界是 DSH 自己的文件策略，请依赖它。
- **只删自己建的空壳。** 删除需要同时满足：父目录是本进程挂载过的工作区根，且内容为空或只剩插件建的空分类子目录。你手工加的文件夹、空文件夹都会让它放弃删除。删除本身走逐个子目录的 `rmdir`，不是递归删除 —— 即使检查与删除之间有人往里放了东西，也只是删除失败。
- **只读路由要令牌。** DSH 的 `webServer` 不提供鉴权，所以插件自己发：令牌随 `webserver/index-inject` 注入到已登录页面，请求要带 `x-bwp-token`（常量时间比较）；`Host` 必须是回环地址加当前端口（挡住 DNS rebinding），带 `Origin` 时必须同源，非 `GET`/`HEAD` 一律 405。没有令牌的响应只有状态码，没有任何会话数据。
- **映射文件不归工具管。** 它是插件的控制面，`write`/`edit` 都不能改它（否则一次写入就能把某个会话指到任意目录）。行本身也要过校验：会话 id 必须是单个安全段、目录名必须是插件的命名形状、父目录必须已挂载。
- **映射文件里的异常行被丢弃。** 指向工作区之外的目录不会被删、也不会被广播，只是从映射里移除。
- **只读路由不泄露磁盘布局。** 返回目录名与时刻，不含绝对路径，`cache-control: no-store`。
- **零运行时依赖**，没有 `postinstall`；npm 发布带 provenance，CI 动作按 commit SHA 固定，发布前跑完整测试。

完整的威胁模型、报告渠道与关闭方法见 [SECURITY.md](SECURITY.md)。

## 用到的 DSH API 签名

以下全部对着运行中的桌面版核对过（`app.asar` 源码 + `cordis_inspect_query`），不是从旧文档推的。

| API | 签名 |
|-----|------|
| `session/created` | `(this: Scoped<Session>, session: Session): void` |
| `session/event` | `(this: Scoped<Session>, session: Session, event: SessionEvent): void` |
| `agent/created` | `({ agent, source, signal? }): void \| Promise<void>` |
| `session/disposed` | `(this: Scoped<Session>, session: Session): void` |
| `systemPrompt.context()` | `context({ name, order, text: string \| ((ac: AssembleContext) => string), required? }): () => void` |
| `tools.guard()` | `guard(fn: (execution: Readonly<ToolExecution>) => string \| { reason, info? } \| undefined): () => void` |
| `ctx.get(name)` | 可选服务查找（`workingDirectory`、`webServer`） |
| `ctx.effect()` | `effect(() => () => void): Disposable<Promise<void>>` |
| `webServer.register()` | `register({ kind: 'exact' \| 'prefix', path: string, handler: (req, res) => void }): () => void` |
| `slots.inject()` | `inject(slot: string, fn: () => Disposable): () => void` |
| `slots.register()` | `register({ name, id, order, registrant, inject: (props) => object }, Component): () => void` |
| `__ModuleLoader__.load()` | `load({ id: string, factory: (require) => { apply, inject } }): void` |

扩展本插件时有四个细节要记住：

- `AssembleContext` 由 `assembleContextFor(agent)` 构造为 `{ agent, scope: agent }`，所以上下文 provider 能从 `ac.agent` 读到活的 `Agent`，也就拿到了 `SessionId`。提示能按会话给出正确目录，靠的就是这个。
- 这一版的 `SessionHeader` **没有 `title` 字段**（只有 `{ version, id, createdAt, cwd?, parentSession?, isSeeded, origin?, delegationDepth?, agentPreset? }`），所以目录名只能来自首条用户消息，永远不来自会话标题。
- `SessionEvent` 自带 `time: number`（`{ type, seq, time, data, ignorable? }`），所以第一条 `user/message` 就能回答「这次对话到底什么时候开始的」，不必相信 `header.createdAt`——那是窗口被打开的时刻。
- `SessionSummary`——浏览器侧唯一能读到的每会话对象——同样**没有创建时间**（`{ agentAvailable, formatStatus?, sessionId, updatedAt, running, blank, parentSessionId?, origin?, cwd?, projections? }`）。这就是卡片时间必须从宿主侧经 HTTP 下发、而不能在浏览器里算出来的原因。

## 兼容版本

- DSH 桌面版 ≥ 0.9（在 `deepseek-v4.1-flash-1017` 桌面构建上验证）
- 不 import 任何 `@deepseek-ai/*` 运行时包：宿主侧只用注入的 `tools` 与 `systemPrompt`，加上可选的 `ctx.get('workingDirectory')` 和一条 `ctx.inject(['webServer'], …)` 子 fiber 提供映射路由；浏览器侧只碰 `slots` 与外壳提供的全局 `__ModuleLoader__` / `react`
- `engines.node >= 22`（ESM、`import.meta.dirname`）

## 收录声明

本项目授权 DSH Plugin（https://dsh-plugin.org/）收录本仓库，并在该站展示插件信息。

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

- 插件包名：`dsh-better-workplace`，已发布到 npm（`npm view dsh-better-workplace version` 可查）
- 一键安装：`dsh plugin --profile desktop add dsh-better-workplace`
- 源码安装：`dsh plugin --profile desktop add github:Alail691/dsh-better-workplace`
- 插件导出 `apply(ctx)`，仓库根目录带 `package.json`，符合 DeepSeek Harness Plugin 规范
- 分类：**Sessions & Messages（会话与消息）** —— 它改变的是每个会话把自己的文件放在哪里
- 一句话价值：装完之后，每个对话的产出自动落在自己的 `YYYYMMDDHHmmss/` 目录里，工作区根目录不再堆积散文件
- 权限与外部服务：只读写本机会话目录，**不联网、不上传、不采集任何数据**；注册的是一个提示词上下文、一个写入守卫、一个只读本地路由和侧栏卡片的一个小格子
- 兼容性：DSH 0.2.x，Node ≥ 22；不依赖任何第三方运行时依赖
- 截图：见上文的工作区对比、hover 卡片、生命周期三张图

本插件由社区独立维护，与 DeepSeek AI 无隶属关系，不代表官方。

## 许可证

[MIT](LICENSE) © 2026 Alail691

你可以自由使用、修改、分发本插件，包括商业用途，只需在各副本中保留上述版权声明与许可声明。软件按「原样」提供，不附带任何担保。

