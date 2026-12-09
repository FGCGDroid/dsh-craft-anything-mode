# 复刻模式（Craft Anything）· DSH 预设

[![validate](https://github.com/FGCGDroid/dsh-craft-anything-mode/actions/workflows/validate.yml/badge.svg)](https://github.com/FGCGDroid/dsh-craft-anything-mode/actions/workflows/validate.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-%E2%89%A50.2.2--rc.5-blue.svg)](#安装)

把 [storytold/craft-anything](https://github.com/storytold/craft-anything) 的方法论做成一档 DSH 可选预设。

> 上游一句主张：**See how any website, app or game works, then have AI build your own version; an open-source, clean-room engine in pure Rust.**
> 它上架数日冲上 GitHub 趋势榜前列；截至 2026-12，仓库约 5 万 star（查得 49,785）。

当前版本 **0.3.0**，变更见 [CHANGELOG.md](CHANGELOG.md)。

## 它解决什么

让 AI 仿写一个网站或工具，通常的结局是：丢张截图、写几句话，产出的布局走样、交互对不上，来回贴图修十几轮然后放弃。

根因不是模型弱，是**它在盲猜**——没有真的“看过”目标怎么运作。

这档预设把上游的四步闭环搬进 DSH 的 agent 平面，让“像不像”变成**可核对、可追溯的检查项**：

| 步骤 | 干什么 | 硬性产出 |
|---|---|---|
| **Study** | 用真实工具观测目标的可观察行为 | `capture/` + `investigation/evidence.jsonl`（每条带置信度、覆盖范围） |
| **Build** | 按行为规格从零建新项目 | `app/` |
| **Check** | 成品与原作逐项比对 | `checks/round-<n>.json`（相似度 + 未吻合清单 + 严重度） |
| **Ready** | 能跑/能开/能预览，然后继续收差 | 交付 + 剩余未吻合项 |

收敛的定义：`high` + `medium` 未吻合项降到 0，且剩下的 `low` 项被用户明确接受。**不是**“感觉差不多了”。

## 硬门禁（G1–G5）

技能里新增 `§0.1 硬门禁`，把“要不要继续”从建议变成**停机条件**。任何一条不满足，停下来补齐；补不齐写进 `inbox/` 问用户，不许绕过去。

| # | 门禁 | 判定 | 不通过的后果 |
|---|---|---|---|
| **G1** | 模式已定 | `craft.json.mode` ∈ `{clean-room, deep}` | 先问用户，不许默认猜 |
| **G2** | 规格先行 | `spec.md` 存在，每条规则挂 `ev-xxxx` | 不许开 Build |
| **G3** | 证据可追 | 每个判断都有 `id` / `confidence` / `coverage` | 该条降级 `unknown` |
| **G4** | 净室不越界 | `capture/` 里没有源码 / 页面 JS / source map / 资源包内文件 | Study 作废重做，或显式切深层 |
| **G5** | 检查可复现 | 每轮新增 `checks/round-<n>.json`，数值带单位 | 该轮不计入收敛 |

违规的处置也写死了：G2/G3 违反该轮 Build 作废，G4 违反整次 Study 作废并如实告知，G5 违反不算收敛轮次。**不许悄悄补记录把违规洗掉。**

这些不是靠工具开关强制的——DSH 里同一套工具深层也要用，所以门禁靠人设 + 技能约束。要更硬的隔离，请配合更严格的权限预设使用。

## 净室 还是 深层

- **净室（默认）**：不读原作内部——不读代码、文件、页面源码、资源包。只看访客可见的画面、文字、量到的布局样式、运行时行为。
- **深层**：全部工具开放，可读代码/文件/页面 JS/二进制。**仅限自己私下使用、目标已获授权。**

这是一条**合规边界**，不只是功能开关：净室把流程切成“研究可观察行为 → 产出行为规格 → 由实现方照规格独立构建”，让实现环节不接触反编译结果。

## 装什么

纯声明式 bundle：本包**自身不导出插件**（没有 `lib/`，没有 `index.js`），Loader 只把 `cordis.patch.yml` 当作一层 patch，往条目列表里插入一个 preset 声明行（`preset-craft`）。

运行时唯一的“代码”是 YAML 里的 2 条 `!!js` 目录解析表达式；`tools/` 下两个脚本是离线校验，不参与装载。

| 文件 | 内容 |
|---|---|
| `cordis.patch.yml` | 一个 `preset-craft` 声明行（人设 + 工具行 + 技能根） |
| `skills/craft-anything/SKILL.md` | 开工顺序、**硬门禁**、观测矩阵、证据格式、规格模板、检查协议、收敛条件、CLI 桥接、反模式 |
| `locale/en.json` `locale/zh.json` | Plugin Manager 读的标题/描述/详情页路径（不激活也能读到） |
| `docs/DETAIL.md` `docs/DETAIL.zh.md` | 详情页文档：各一行，挂 `docs/preview.svg` |
| `icon.svg` | 36×36 自包含图标 |
| `tools/validate.cjs` | 离线校验：行结构、id 唯一性、必填 config、`!!js` 求值、技能根解析、版本/CHANGELOG 一致、详情面与打包清单 |
| `tools/verify-pack.cjs` | 打包内容断言：该带的带上了，`node_modules/`、`.git/` 没混进去 |
| `CHANGELOG.md` | 版本变更 |

## 插件详情页

Plugins 面板里的卡片读的是 `locale/*.json` 的 `meta.title` / `meta.description`，图标走 `exports["./icon"]`，详情页走 `meta.detail` 指向的文档——**不激活预设也会显示**：

| 语言 | 标题 | 详情文档 |
|---|---|---|
| `en` | Replication mode | `docs/DETAIL.md` |
| `zh` | 复刻模式 | `docs/DETAIL.zh.md` |

两张详情文档都只挂同一张 640×300 的功能图 `docs/preview.svg`（纯几何、无文字，两种主题都能看）。`package.json` 的 `exports` 必须同时暴露 `./locale/*.json` 与 `./icon`，否则面板读不到；`files[]` 也必须带上 `locale`、`docs`、`icon.svg`，否则打包后丢文件。这条由 `tools/validate.cjs` 守着。

## 安装

要求 **DSH ≥ 0.2.2-rc.5**、**Node ≥ 20.16**（`process.getBuiltinModule` 的底线；低版本挂载时会抛错）。

**方式一：从 Release 的 tgz 装（推荐，固定版本）**

到 [Releases](https://github.com/FGCGDroid/dsh-craft-anything-mode/releases) 下 `dsh-craft-anything-mode-0.3.0.tgz`，然后：

```text
# 对插件管理器执行（需要 Full access 或授权）
action: install_bundle
target: <tgz 的绝对路径>
```

**方式二：本地目录（link 安装，改完即生效）**

```text
action: install_bundle
target: <本仓库目录的绝对路径>
```

或在 **Plugins** 面板里从本地目录安装。注意 link 安装指向该目录本身——**移动/改名目录会解析失败**（`cannot resolve profile bundle`），要么固定目录，要么改用方式一。

装完在新会话的模式列表里选「复刻模式」。现有会话保持原插件版本，**必须开新会话**才生效。

**卸载**

```text
action: remove_bundle
target: dsh-craft-anything-mode
```

`remove_bundle` 只解除登记，不会删源目录。

## 改了先校验

```powershell
npm install          # 只为一个 devDependency：yaml
npm run validate     # 契约校验
npm run verify:pack  # 打包内容断言
npm run build:tgz    # 产出 dist/dsh-craft-anything-mode-<version>.tgz
```

push / PR 会自动跑同一套（`.github/workflows/validate.yml`）。

没法联网装依赖时，可以借 DSH 自带的 `yaml` 跑（它打包在 `app.asar` 里，普通 node 读不到，得用 Desktop 那个运行时）：

```powershell
$env:ELECTRON_RUN_AS_NODE = 1
& $env:DSH_NODE_EXECUTABLE tools/validate.cjs `
    "$env:DSH_INSTALL_DIR\..\..\yaml" .
```

## 用法

```
复刻这个站点的设置页，用 React + Tailwind：https://example.com/settings
```

代理会先建项目目录、确认净室/深层、走完 Study 再把行为规格给你看，然后才构建。

继续一轮收差：

```
侧栏宽度差 20px，主按钮圆角差 4px，先修这两条再比一次
```

续跑时它先读 `craft.json` + 最新 `checks/`，不会重新 Study。

## 项目目录

```
<project>/
  craft.json         请求、目标、模式、阶段、历史轮次
  spec.md            行为规格（Build 的唯一输入）
  capture/           原始观测（截图、量到的样式、导出文本、行为记录）
  investigation/evidence.jsonl
  app/               生成的源码
  checks/round-<n>.json
  inbox/             待用户拍板的问题与待批准动作
```

## 接了上游引擎能力更强（可选）

装了 `craft-anything-cli` 就有 320 个工具（上游自述：300 个在引擎内，其余来自 AI 与 setup 层）——解包、反汇编、伪 C、调用图、抓包、Unity/Unreal/Godot 资源。

上游的装法是 `cargo install --path apps/craft-anything-cli`，或用它发布的安装包；装好后先体检再决定：

```sh
craft-anything-cli doctor
craft-anything-cli rebuild https://example.com "复刻这个站点"          # 默认净室
craft-anything-cli rebuild ./app "复刻导出流程" --deep                  # 深层
craft-anything-cli mcp                                                  # 给任何 MCP 客户端用
```

项目目录与预设同构，两种跑法可互换续跑。**没装也能用**——预设会降级到 DSH 自带工具，并按技能 §9 的降级链如实标注“视觉精度未验证”。

## 已知限制

- **视觉精度取决于观测手段**。DSH 不一定带浏览器截图能力：没有 browser-use 提供方时，只能做“可见文本 + 结构”级复刻，或由用户提供截图。技能里写死了降级链，不会假装比过。
- **净室对“依赖内部逻辑而非可见行为”的软件天然受限**——这跟上游一致。
- **深层模式的合规责任完全在用户一侧**。
- 上游本身是 **early alpha**（v0.6.x），复杂目标（大型游戏、闭源桌面应用）的端到端成功率仍需实测。
- 门禁靠**人设 + 技能**约束，不靠工具开关；要硬隔离请配合更严格的权限预设。
- 校验是**静态**的：能证明 patch 结构与包名对得上、tarball 内容正确，证不了“在你的机器上真能挂载”。装完请开一个新会话确认模式列表里没有“加载失败”。

## 许可与致谢

方法论来自 [storytold/craft-anything](https://github.com/storytold/craft-anything)，MIT / Apache-2.0 双许可（仓库内 `LICENSE-MIT` + `LICENSE-APACHE`），Copyright (c) 2026 ArtCraft Team and the Craft Anything contributors。

本预设为独立实现的行为约定，**未包含上游代码**，按 MIT 发布（见 [LICENSE](LICENSE)）。ArtCraft 名称、标志与 logo 是 ArtCraft Team 的商标，不在本包适用范围内。

**负责地使用**：只在你拥有或获授权检查的软件上使用。不绕过 DRM、登录或反作弊。不复刻 logo、照片、商标或成段文案。
