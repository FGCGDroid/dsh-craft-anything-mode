<p align="center">
  <img src="icon.svg" width="92" height="92" alt="">
</p>

<h1 align="center">复刻模式 · Craft Anything</h1>

<p align="center">
  <sub>先看清一个软件是怎么做的，再从零造一个自己的版本，最后拿成品与原作逐项比对到收敛。</sub>
</p>

<p align="center">
  <a href="https://github.com/FGCGDroid/dsh-craft-anything-mode/actions/workflows/validate.yml"><img src="https://github.com/FGCGDroid/dsh-craft-anything-mode/actions/workflows/validate.yml/badge.svg?branch=main" alt="validate"></a>
  <a href="https://github.com/FGCGDroid/dsh-craft-anything-mode/releases"><img src="https://img.shields.io/github/v/release/FGCGDroid/dsh-craft-anything-mode?style=flat-square&label=release&color=2563eb" alt="release"></a>
  <img src="https://img.shields.io/badge/dsh-%E2%89%A50.2.2--rc.5_%3C0.3.0--0-2563eb?style=flat-square" alt="dsh">
  <img src="https://img.shields.io/badge/node-%E2%89%A520.16-3c873a?style=flat-square" alt="node">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/FGCGDroid/dsh-craft-anything-mode?style=flat-square&color=0f172a" alt="license"></a>
</p>

<p align="center">
  <img src="docs/preview.svg" width="780" alt="左边是目标界面，右边是按行为规格重建的副本，差异被逐个标出">
</p>

---

让 AI 仿写一个网站或工具，通常的结局是：丢张截图、写几句话，产出的布局走样、交互对不上，来回贴图修十几轮然后放弃。

根因不是模型弱，是**它在盲猜**——没有真的“看过”目标怎么运作。

这套预设把 [storytold/craft-anything](https://github.com/storytold/craft-anything) 的方法论搬进 DSH 的 agent 平面，把「像不像」从主观感觉变成**可核对、可追溯、可收敛的工程检查项**。

## 四步闭环

| 步骤 | 干什么 | 硬性产出 |
|:---:|---|---|
| **Study** | 用真实工具观测目标的可观察行为 | `capture/` + `investigation/evidence.jsonl`，每条带置信度与覆盖范围 |
| **Build** | 按行为规格从零建新项目 | `app/` |
| **Check** | 成品与原作逐项比对 | `checks/round-<n>.json`，相似度 + 未吻合清单 + 严重度 |
| **Ready** | 能跑、能开、能预览，然后继续收差 | 交付 + 剩余未吻合项 |

收敛的定义是 `high` + `medium` 未吻合项归零、剩下的 `low` 项被你明确接受——**不是**「感觉差不多了」。

## 三条设计取舍

| | |
|---|---|
| **净室是默认** | 不读原作的代码、文件、页面脚本、资源包。只看访客可见的画面、文字、量到的样式、运行时行为。要往里看，先显式切深层。 |
| **证据优先于结论** | 每个判断都要写清「在哪看到的、怎么看到的、置信度、覆盖范围、还有什么没覆盖」。给不出就写 `unknown`——留白好过编造。 |
| **检查项优于形容词** | 不说「看起来差不多」，只说「侧栏差 20px、圆角差 4px」。差异带单位、带证据编号、带严重度。 |

## 硬门禁（G1–G5）

> [!IMPORTANT]
> 下面五条是**停机条件**，不是建议。任何一条不满足就停下来补齐；补不齐写进 `inbox/` 问你，不许绕过去继续。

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

要求 **DSH ≥ 0.2.2-rc.5 < 0.3.0**、**Node ≥ 20.16**（`process.getBuiltinModule` 的底线，低于它会挂载失败）。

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

## 包里有什么

纯声明式 bundle：本包**自身不导出插件**（没有 `lib/`、没有 `index.js`），Loader 只把 `cordis.patch.yml` 当作一层 patch，插入一个 `preset-craft` 声明行。运行时唯一的内联代码是 2 条 `!!js` 目录解析表达式。

| 文件 | 内容 |
|---|---|
| `cordis.patch.yml` | `preset-craft` 声明行：人设 + 工具行 + 技能根 |
| `skills/craft-anything/SKILL.md` | 开工顺序、硬门禁、观测矩阵、证据格式、规格模板、检查协议、CLI 桥接、反模式 |
| `locale/*.json` | Plugins 面板读的标题 / 描述 / 详情页路径 |
| `docs/` | 详情页文档与 640×300 功能图 |
| `icon.svg` | 36×36 自包含图标 |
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

## 许可与致谢

方法论来自 [storytold/craft-anything](https://github.com/storytold/craft-anything)，MIT / Apache-2.0 双许可，Copyright (c) 2026 ArtCraft Team and the Craft Anything contributors。

本预设为独立实现的行为约定，**未包含上游代码**，按 MIT 发布（见 [LICENSE](LICENSE)）。ArtCraft 名称、标志与 logo 是 ArtCraft Team 的商标，不在本包适用范围内。

<sub>只在你拥有或获授权检查的软件上使用。不绕过 DRM、登录或反作弊。不复刻 logo、照片、商标或成段文案。</sub>
