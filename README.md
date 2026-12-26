<p align="center">
  <img src="icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">复刻模式</h1>

<p align="center">
  <sub>Craft Anything · 给「仿写」装上眼睛和尺子</sub>
</p>

<p align="center">
  <a href="https://github.com/FGCGDroid/dsh-craft-anything-mode/actions/workflows/validate.yml"><img src="https://github.com/FGCGDroid/dsh-craft-anything-mode/actions/workflows/validate.yml/badge.svg?branch=main" alt="validate"></a>
  <a href="https://github.com/FGCGDroid/dsh-craft-anything-mode/releases"><img src="https://img.shields.io/github/v/release/FGCGDroid/dsh-craft-anything-mode?style=flat-square&label=release&color=2563eb" alt="release"></a>
  <img src="https://img.shields.io/badge/dsh-%E2%89%A50.2.2--rc.5_%3C0.5.0--0-2563eb?style=flat-square" alt="dsh">
  <img src="https://img.shields.io/badge/node-%E2%89%A520.16-3c873a?style=flat-square" alt="node">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/FGCGDroid/dsh-craft-anything-mode?style=flat-square&color=0f172a" alt="license"></a>
</p>

<p align="center">
  <a href="#安装">安装</a> · <a href="#用法">用法</a> · <a href="#硬门禁g1g5">硬门禁</a> · <a href="#校验">校验</a> · <a href="#已知限制">已知限制</a>
</p>

<p align="center">
  <img src="docs/demo.gif" width="760" alt="操作演示：输入复刻目标、观测产出证据、写行为规格、构建、三轮检查把 high 与 medium 差异清零">
</p>

<p align="center">
  <sub>操作演示 · 示意动画（非录屏），画的是预设真实写入的 <code>capture/</code>、<code>evidence.jsonl</code> 与 <code>checks/</code></sub>
</p>

---

让 AI 仿写一个网站或工具，通常的结局是：丢张截图、写几句话，产出的布局走样、交互对不上，来回贴图修十几轮然后放弃。

根因不是模型弱，是**它在盲猜**——没有真的“看过”目标怎么运作。

复刻模式把这件事拆成可核对的工程流程：**观测 → 规格 → 重建 → 比对 → 收敛**。它不产出「差不多」的临摹品，它产出**一份带证据的行为规格，和一个照规格独立实现的版本**。

## 它和别的「AI 仿写」差在哪

| 普通仿写 | 复刻模式 |
|---|---|
| `−` 看一眼截图就开写 | `+` 走完观测矩阵，先产出 `spec.md` |
| `−` 结论是「感觉挺像」 | `+` 结论是「侧栏差 20px，`ev-0012`」 |
| `−` 判断藏在对话里 | `+` 判断写进 `evidence.jsonl`，带置信度与覆盖范围 |
| `−` 目标内部随便看 | `+` 净室默认：只看看得见的部分，要往里看先问你 |
| `−` 改到不想改为止 | `+` `high` / `medium` 未吻合项清零才算收敛 |

## 闭环

```mermaid
flowchart LR
    S["Study<br/>观测"] --> P["spec.md<br/>行为规格"]
    P --> B["Build<br/>从零重建"]
    B --> C["Check<br/>逐项比对"]
    C -->|"high / medium > 0"| B
    C -->|"high / medium = 0"| R["Ready<br/>交付"]
```

| 步骤 | 干什么 | 硬性产出 |
|:---:|---|---|
| **Study** | 用真实工具观测可观察行为：文本、布局、颜色、间距、交互、状态流转 | `capture/` + `investigation/evidence.jsonl` |
| **Build** | 按行为规格从零建新项目，不参考反编译结果 | `app/` |
| **Check** | 成品与原作逐项比对，给相似度 + 未吻合清单 + 严重度 | `checks/round-<n>.json` |
| **Ready** | 能跑、能开、能预览，然后继续收差 | 交付 + 剩余未吻合项 |

## 特色

### 净室不是口号，是契约

默认模式下，原作的**内部一律不读**。这不是限制功能，是把流程切成「观测 → 规格 → 独立实现」，让实现环节**碰不到**反编译结果。

| 能看什么 | 净室 | 深层 |
|---|:---:|:---:|
| 可见文本、布局、颜色、间距、交互 | ✓ | ✓ |
| 运行时行为、截图、量到的 computed style | ✓ | ✓ |
| 页面 JavaScript、source map | ✕ | ✓ |
| 源码、文件、二进制、资源包 | ✕ | ✓ |

切深层是你的一句话，不需要审批；切了以后合规责任也归你。

### 收敛看得见

每一轮都留档，不覆盖。目标函数不是相似度，是 `high + medium` 未吻合项数——相似度只是辅助指标。

```text
round 1   ████████░░░░░░   0.82    high 2 · medium 5
round 2   ██████████░░░░   0.94    high 0 · medium 1
round 3   █████████████░   0.99    high 0 · medium 0 · low 2（已接受）
```

<sub>示意数据，用来展示 `checks/` 的形状；真实数值取决于目标与观测手段。</sub>

### 产物是数据，不是话术

证据记录一行一条，机器可读：

```json
{"id":"ev-0012","claim":"侧栏在 1440w 下固定 260px","confidence":"observed",
 "source":"computed-style@/settings","observed_at":"1440x900",
 "coverage":"1440w 单页","unknowns":["1024w 以下是否收起"],"how":"getComputedStyle(#sidebar).width"}
```

检查结果是具名差异，不是形容词：

```json
{"round":2,"page":"/settings","viewport":"1440x900","similarity":0.91,
 "mismatches":[
  {"item":"侧栏宽度","expected":"260px","actual":"240px","severity":"high","evidence":"ev-0012"},
  {"item":"主按钮圆角","expected":"8px","actual":"4px","severity":"low","evidence":"ev-0021"}]}
```

## 硬门禁（G1–G5）

> [!IMPORTANT]
> 这五条是**停机条件**，不是建议。任何一条不满足就停下来补齐；补不齐写进 `inbox/` 问你，不许绕过去继续。

| # | 门禁 | 判定 | 不通过的后果 |
|:---:|---|---|---|
| **G1** | 模式已定 | `craft.json.mode` ∈ `{clean-room, deep}` | 先问，不许默认猜 |
| **G2** | 规格先行 | `spec.md` 存在，每条规则挂 `ev-xxxx` | 不许开 Build |
| **G3** | 证据可追 | 每个判断都有 `id` / `confidence` / `coverage` | 该条降级 `unknown` |
| **G4** | 净室不越界 | `capture/` 里没有源码 / 页面 JS / source map / 资源包 | Study 作废重做，或显式切深层 |
| **G5** | 检查可复现 | 每轮新增 `checks/round-<n>.json`，数值带单位 | 该轮不计入收敛 |

违规的处置也写死了：G2/G3 违反该轮 Build 作废，G4 违反整次 Study 作废并如实告知，G5 违反不算轮次。**不许悄悄补记录把违规洗掉。**

> [!NOTE]
> 门禁靠**人设 + 技能**约束，不靠工具开关——同一套工具深层也要用。要更硬的隔离，请配合更严格的权限预设。

## 安装

要求 **DSH ≥ 0.2.2-rc.5 < 0.5.0**（已在 DSH 0.4.0-alpha.2 上验证）、**Node ≥ 20.16**（`process.getBuiltinModule` 的底线，低于它会挂载失败）。

<details open>
<summary><b>方式一 · 从 Release 装（推荐，版本固定）</b></summary>

到 [Releases](https://github.com/FGCGDroid/dsh-craft-anything-mode/releases) 下最新的 `dsh-craft-anything-mode-*.tgz`，然后对插件管理器执行：

```text
action: install_bundle
target: <tgz 的绝对路径>
```

</details>

<details>
<summary><b>方式二 · 本地目录（link 安装，改完即生效）</b></summary>

```text
action: install_bundle
target: <本仓库目录的绝对路径>
```

或在 **Plugins** 面板里从本地目录安装。link 安装指向目录本身——**移动或改名目录会解析失败**（`cannot resolve profile bundle`），要么固定目录，要么改用方式一。

</details>

<details>
<summary><b>卸载</b></summary>

```text
action: remove_bundle
target: dsh-craft-anything-mode
```

`remove_bundle` 只解除登记，不删源目录。

</details>

装完在**新会话**的模式列表里选「复刻模式」。现有会话保持原插件版本，必须开新会话才生效。

## 用法

```text
复刻这个站点的设置页，用 React + Tailwind：https://example.com/settings
```

代理会先建项目目录、确认净室/深层、走完 Study 再把行为规格给你看，然后才构建。

继续一轮收差：

```text
侧栏宽度差 20px，主按钮圆角差 4px，先修这两条再比一次
```

续跑时它先读 `craft.json` + 最新 `checks/`，不会重新 Study。

## 引擎工具

0.4.0 起这包不再只是声明式预设：`index.js` 是 Host 插件半侧，注册 **12 个工具**，把技能里的门禁变成**可执行检查**。

| 工具 | 作用 | 拒绝时 |
|---|---|---|
| `craft_requirements` | 需求结构化（目标/范围/输入/输出/环境/验收/歧义） | `open_questions` 非空 → 禁止继续 |
| `craft_spec` | 十节规格校验 + 证据引用 + `[待确认]` 标记 | 缺节/占位/悬空 `ev-` 引用 |
| `craft_plan` | 九字段、依赖成环、单步文件数 ≤5 | 成环、超预算、字段缺失 |
| `craft_edit` | 改码前置：模式锁 → 策略 → 写边界 | 越界修改、缺 confirm |
| `craft_test` | 只跑白名单内的测试命令 | 白名单外一律拒，**无 override** |
| `craft_review` | 改后八问评审 | 缺输入给 `unknown`，不伪造通过 |
| `craft_evidence` | 证据台账，只追加不覆盖 | 状态与字段硬约束 |
| `craft_mode` | 净室/深层模式锁 + 审计 | 深层需 `authorize` + `reason` |
| `craft_task` | 任务状态机（10 态迁移表） | 非法迁移直接拒 |
| `craft_run` | 七阶段流水线总览：谁 blocked、下一步用哪个引擎 | 上游未完 → 下游 blocked |
| `craft_explore` | 目录构成、入口候选、符号 | 只读 |
| `craft_checkpoint` | git 检查点：HEAD/分支/变更/摘要 | 只读，不提交不改树 |

**边界上做过三件事**（都是实测踩出来的）：
- **剥 `undefined`**：工具返回里带 `undefined` 会被宿主判定 `value is not lossless JSON` 并丢弃整条结果，而磁盘副作用已经发生。现在所有结果统一过 `boundary.js`。
- **兼容 BOM**：Windows 上 PowerShell / 记事本写出的 `craft.json`、`package.json` 常带 UTF-8 BOM，裸 `JSON.parse` 会失败并被误报成「文件不存在」。现在 strip BOM，并把 `missing` 与 `malformed` 分开报。
- **自举 `craft.json`**：`craft_task action=project-init` 在 `craft.json` 缺失时直接创建，解开「锁模式要先有工程、建工程要先有 craft.json」的死循环。

插件在 `apply()` 里还会 `ctx.provide('dsh-craft-anything-mode', …)` 登记一个只读描述（预设 id、12 个工具名、一句「不是沙箱」）。这不是装饰：**深锻合集（dsh-forge）用 `ctx.get('<包名>')` 判断产品是否可用**，不登记就会让它的 `forge action=products` 报 `false`——不是包没装，是没人应答。

## 包里有什么

声明式 preset + 一个 Host 插件半侧：`cordis.patch.yml` 插入两行（`preset-craft` 与 `craft-gate`），`index.js` 提供工具。

| 文件 | 内容 |
|---|---|
| `cordis.patch.yml` | `preset-craft` 声明行（人设 + 工具行 + 技能根）与 `craft-gate` 插件行 |
| `index.js` + 12 个模块 | Host 插件：九引擎、流水线、策略、模式锁、证据、检查点 |
| `boundary.js` | 工具边界：剥 undefined、BOM-safe JSON、`wrapTool` |
| `skills/craft-anything/SKILL.md` | 开工顺序、硬门禁、观测矩阵、证据格式、十节规格模板、检查协议 |
| `locale/*.json` | Plugins 面板读的标题 / 描述 / 详情页路径 |
| `docs/` | 详情页文档、640×300 功能图、操作演示 GIF |
| `icon.svg` | 36×36 自包含图标 |
| `test/` | 176 项测试（`npm test`），含边界回归 |
| `tools/` | 离线校验：契约、详情面、打包内容 |

## 校验

```powershell
npm install          # 只为一个 devDependency：yaml
npm run validate     # 契约：行结构、必填 config、!!js 求值、技能根解析、详情面
npm run verify:pack  # 打包内容：该带的带上，node_modules/.git/dist 不混入
npm run build:tgz    # 产出 dist/dsh-craft-anything-mode-<version>.tgz
```

push / PR 会自动跑同一套（`.github/workflows/validate.yml`）。没法联网装依赖时，可以借 DSH 自带的 `yaml` 跑：

```powershell
$env:ELECTRON_RUN_AS_NODE = 1
& $env:DSH_NODE_EXECUTABLE tools/validate.cjs `
    "$env:DSH_INSTALL_DIR\..\..\yaml" .
```

## 项目目录

```text
<project>/
  craft.json          请求、目标、模式、阶段、历史轮次
  spec.md             行为规格（Build 的唯一输入）
  capture/            原始观测：截图、量到的样式、导出文本、行为记录
  investigation/      证据记录 evidence.jsonl
  app/                生成的源码
  checks/             每轮比对结果，历史不覆盖
  inbox/              待你拍板的问题与待批准动作
```

## 接了上游引擎更强（可选）

装了 `craft-anything-cli` 就有 320 个工具（上游自述：300 个在引擎内，其余来自 AI 与 setup 层）——解包、反汇编、伪 C、调用图、抓包、Unity/Unreal/Godot 资源。上游装法是 `cargo install --path apps/craft-anything-cli`。

```sh
craft-anything-cli doctor
craft-anything-cli rebuild https://example.com "复刻这个站点"     # 默认净室
craft-anything-cli rebuild ./app "复刻导出流程" --deep             # 深层
craft-anything-cli mcp                                             # 给任何 MCP 客户端用
```

目录结构与预设同构，两种跑法可互换续跑。**没装也能用**——会降级到 DSH 自带工具，并按技能 §9 的降级链如实标注「视觉精度未验证」。

## 已知限制

- **视觉精度取决于观测手段**。没有 browser-use 提供方时，只能做「可见文本 + 结构」级复刻，或由你提供截图；技能里写死了降级链，不会假装比过。
- **净室对「依赖内部逻辑而非可见行为」的软件天然受限**——这跟上游一致。
- **深层模式的合规责任完全在你一侧**。
- 上游本身是 **early alpha**（v0.6.x），复杂目标的端到端成功率仍需实测。
- 校验是**静态**的：能证明契约与打包正确，证不了「在你机器上真能挂载」。装完请开新会话确认没有「加载失败」。

## 它不是什么

- 不是代码搬运工：不复制反编译结果改改变量名。
- **策略层不是沙箱**。`policy.js` 做的是**判定与阻断**：工具注册表、能力声明（READ/WRITE/EXECUTE…）、
  写操作要求显式确认、写入边界只允许落在 `app/` 内。它拦得住越界调用，但**不提供**文件读写、
  命令执行、网络的强制隔离——那仍由宿主与操作系统约束。真隔离要靠进程/容器，不由本插件提供。
- 不是 DRM / 登录 / 反作弊的绕过工具。
- 不替你决定风格：技术栈与「某项差异能否接受」永远由你拍板。

## 贡献者

<a href="https://github.com/FGCGDroid/dsh-craft-anything-mode/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=FGCGDroid/dsh-craft-anything-mode" alt="Contributors">
</a>

这个仓库还很年轻，墙上的位置够用。能被合并的贡献大概是这几类：

- **报问题**：贴 `craft.json` + 出问题那一轮的 `checks/round-<n>.json`，比截图有用一百倍。
- **补技能**：针对某类目标（Flutter / Electron / Unity）补观测矩阵的一行，附上你实际量到的东西。
- **修校验**：`tools/validate.cjs` 里还缺的断言——只要能写出一条会红/会绿的判定，就是好 PR。
- **翻译**：`locale/` 与文档的语言版本。

> 如果这档预设帮你省下了几轮贴图返工，点个 ⭐ 就是最实在的支持。

## Star 趋势

<a href="https://www.star-history.com/?type=date&repos=FGCGDroid%2Fdsh-craft-anything-mode">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=FGCGDroid/dsh-craft-anything-mode&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=FGCGDroid/dsh-craft-anything-mode&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=FGCGDroid/dsh-craft-anything-mode&type=date&legend=top-left" />
 </picture>
</a>

## 许可与致谢

方法论来自 [storytold/craft-anything](https://github.com/storytold/craft-anything)，MIT / Apache-2.0 双许可，Copyright (c) 2026 ArtCraft Team and the Craft Anything contributors。

本预设为独立实现的行为约定，**未包含上游代码**，按 MIT 发布（见 [LICENSE](LICENSE)）。ArtCraft 名称、标志与 logo 是 ArtCraft Team 的商标，不在本包适用范围内。

<sub>只在你拥有或获授权检查的软件上使用。不绕过 DRM、登录或反作弊。不复刻 logo、照片、商标或成段文案。</sub>
