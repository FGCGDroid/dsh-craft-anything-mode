---
name: craft-anything
description: Use in 复刻模式 when replicating a website, desktop app, mobile app, game or file format from observable behavior — Study → Build → Check → Ready. Covers the behaviour-spec template, evidence record format, quantified three-width website checks, the craft.json project layout, and how to drive the upstream craft-anything-cli engine when it is installed.
---

# 复刻模式操作手册

上游方法论来自 [storytold/craft-anything](https://github.com/storytold/craft-anything)（MIT / Apache-2.0）。
核心主张：**AI 复刻失败的根因不是模型不够强，而是它在"盲猜"。** 所以先给它一双眼睛（Study）和一把尺子（Check）。

本手册是"怎么做"，人设是"什么不许做"。冲突时以人设的三条铁律为准。

---

## 0. 开工顺序（不要打乱）

1. 读 `craft.json`；不存在就新建（`craft_task action=project-init` 会自举创建）。明确：目标是什么、要造什么、用什么栈。
2. **确认模式**：净室（默认）还是深层。用 `craft_mode action=lock` 写进 `craft.json.mode` 并留审计。
3. **先问流水线**：`craft_run action=status` 看七个阶段谁 blocked、next 指向哪个引擎，按它的顺序走，不要跳步。
4. 建 todo：`study` / `spec` / `build` / `check` / `converge`，各拆到可核对的程度。
5. 跑 Study，产出 `capture/` + `investigation/`（`craft_explore` 先摸清结构，`craft_evidence` 落证据）。
6. 写行为规格 `spec.md`（§3），用 `craft_spec action=validate` 过一遍，**给用户看一眼再动手**。
7. 拆计划：`craft_plan action=check` 校验九字段与拓扑序；改码前 `craft_edit action=preflight`。
8. Build → Check（`craft_test` / `craft_review`）→ 收敛（`craft_checkpoint`），循环到 §5 的停止条件。

九个引擎各管一段：`craft_requirements` → `craft_spec` → `craft_plan` → `craft_edit` → `craft_test` → `craft_review`，加上 `craft_evidence`（证据）、`craft_mode`（模式锁）、`craft_task`（状态机）。**工具说不行，就是不行；别用文字绕过。**

**每次调用工具都显式传 `path`（绝对路径）**，不要依赖默认工作目录——宿主从哪个目录启动是不确定的，回落到 cwd 会读错工程，而且报错看起来像工程损坏。两条判据：

- 缺 `path` 且拿不到会话目录时，工具直接返回 `ROOT_UNRESOLVED`（`tried` 列出试过的候选字段）——**这就是路径问题，不是工程问题**，补上 `path` 再来。
- `craft_run` 返回 `root` 与 `project_found`：`project_found: false` 说明这个 root 下没有 `craft.json`，**停下核对，别继续按阶段推进**。

没有任何一步能靠"我看过类似的"跳过。

---

## 0.1 硬门禁（不满足就停，不许"先做着看"）

这五条是**停机条件**，不是建议。任何一条不满足就停下来补齐；补不齐写进 `inbox/` 问用户，不许绕过去继续。

| # | 门禁 | 判定方式 | 不通过怎么办 |
|---|---|---|---|
| **G1** | 模式已定 | `craft.json.mode` ∈ `{clean-room, deep}` | 先问用户，不许默认猜 |
| **G2** | 规格先行 | `spec.md` 存在，且每条规则都挂了 `ev-xxxx` | 不许开 Build |
| **G3** | 证据可追 | 写进 spec 的每个判断都有 `id` / `confidence` / `coverage` | 该条降级为 `unknown`，写进"未解项" |
| **G4** | 净室不越界 | `capture/` 里没有源码、页面 JS、source map、资源包内文件 | 本次 Study 作废重做，或请用户显式切深层 |
| **G5** | 检查可复现 | 每轮新增 `checks/round-<n>.json`，数值带单位，历史不覆盖 | 该轮不计入收敛 |

**G4 展开（净室红线）**：不下载 source map、不读页面 JavaScript、不解包资源、不反编译、不抓内部接口响应体。允许的只有四类：可见文本、可测样式（computed style）、截图、访客能触发的交互。

**违规怎么算**：
- G2 / G3 违反 → 该轮 Build 作废；
- G4 违反 → 整次 Study 作废，并如实告诉用户"我越界了，需要重做或切深层"；
- G5 违反 → 不算收敛轮次。

**不许悄悄补记录把违规洗掉。** 发现越界后先停下、说清、再决定怎么办；把违规写进 `investigation/` 的 `unknowns` 也算交代。

---

## 1. 观测矩阵（Study 按目标类型选行）

| 目标 | 必测项 | 用什么 |
|---|---|---|
| 网站 | 三种屏宽的布局、栅格、间距、字号字重、色板、圆角阴影、页间导航、菜单展开、表单校验、加载/空/错误态、URL 与路由 | `web_fetch` 取可见文本；截图；`pwsh`/`bash` 量 computed style |
| 桌面程序 | 窗口结构、菜单、快捷键、状态持久化、文件读写副作用、启动耗时、异常表现 | 运行观察 + 文件系统 diff |
| 移动应用 | 页面流、手势、权限弹窗、离线行为、通知 | 截图序列 + 日志 |
| 游戏 | 规则、数值、输入映射、关卡节奏、胜负判定、存档格式 | 自测运行 + 录屏逐帧 |
| 文件格式 / 协议 | 魔数、字段布局、边界值、往返一致性 | 构造样本 + 逐字节 diff |

**净室下只走"访客可见"那一列。** 任何需要解包、反编译、读页面源码的动作，先停下来问用户是否切深层。

三条观测纪律：
- 一个观测 = 一条证据记录。别把十个结论挤在一句话里。
- 量到的数值要带单位和上下文（`14px @1440w, 侧栏宽度`），不要写"字体偏小"。
- 没观测到的就写 `unknown`，并说清"为什么这次没测到"。

---

## 2. 证据记录格式

`investigation/evidence.jsonl`，一行一条：

```json
{"id":"ev-0012","claim":"侧栏在 1440w 下固定 260px，不随视口缩放","confidence":"observed","source":"computed-style@/settings","observed_at":"1440x900","coverage":"1440w 单页","unknowns":["1024w 以下是否收起"],"how":"getComputedStyle(#sidebar).width"}
```

- `confidence`：`observed`（直接看到/量到）｜`derived`（由多条观测推导）｜`inferred`（推断，必须写清依据）。
- `coverage`：这条证据覆盖了多大范围。**没覆盖的地方不进 coverage，进 `unknowns`。**
- 大结果先给摘要，明细留在 `capture/` 里用路径引用，不要把整页文本倒进对话。

---

## 3. 行为规格模板（Build 的唯一输入）

`spec.md` —— 描述**它做什么**，不描述**它的代码长什么样**。这是净室模式唯一被允许带进 Build 的东西。

十节结构由 `craft_spec action=validate` 强校验：**十节齐备、每节都有实质内容、正文至少引用 1 条 `ev-…`、未证实结论必须标 `[待确认]`**。少一节、只有注释占位、或引用不存在的证据 id，都会被拒。

```markdown
# 行为规格：<目标名>

## 项目目标
<一句话：复刻哪个目标、给谁用、为什么>

## 功能清单
| # | 场景 | 进入方式 | 可见元素 | 交互 | 状态 | 证据 |
|---|---|---|---|---|---|---|

## 非功能需求
- 响应式断点 / 性能 / 可访问性 / 兼容性（带数值）

## 架构设计
- 技术栈与选型理由；模块边界；与目标结构的对应关系

## 数据结构
- 状态字段、存储位置、生命周期

## 接口设计
- 内部模块接口；站点若有可见请求，写清其形状（不猜内部实现）

## 安全要求
- 输入校验、权限边界、明确不复刻的内容（logo / 照片 / 成段文案）

## 测试要求
- 三档屏宽检查；关键交互的验收步骤

## 验收标准
- `high` / `medium` 未吻合项为 0；剩余 `low` 项逐条列出

## 风险和限制
- 未解项与未验证项，一律标 `[待确认]`，并写清观测手段的盲区

## 证据索引
- ev-0001 … ev-00xx —— 每条对应 capture/ 里的哪份原始记录
```

**净室边界仍然生效**：规格只写行为与可见事实，不写「我从反编译里看到它怎么实现的」。

---

## 4. 检查协议（Check）

**网站**按三种屏宽比：`390×844` / `768×1024` / `1440×900`（可在 `craft.json` 覆盖）。
每个页面 × 每个屏宽产出一条检查结果，**给出相似度百分比 + 未吻合项**，不要只给结论词。

`checks/round-<n>.json`：

```json
{
  "round": 1,
  "target": "https://example.com",
  "viewport": "1440x900",
  "page": "/settings",
  "similarity": 0.82,
  "mismatches": [
    {"item":"侧栏宽度","expected":"260px","actual":"240px","severity":"high","evidence":"ev-0012"},
    {"item":"主按钮圆角","expected":"8px","actual":"4px","severity":"low","evidence":"ev-0021"}
  ]
}
```

规则：
- `severity`：`high` 破坏布局或行为 ｜ `medium` 明显可见 ｜ `low` 视觉细节。
- 相似度是**辅助指标**，不是目标函数。目标函数是 `high + medium` 未吻合项数降到 0。
- 每次 Check 都保留历史轮次，不要覆盖——收敛曲线要能画出来。

**程序/游戏**：跑它自己的路径（自测脚本、关键操作序列、存档往返），把"跑了什么、期望什么、实际什么"逐条列出。

---

## 5. 收敛循环与停止条件

每轮：Check → 按 `severity` 排序取最痛的几条 → 改 → 重跑 Check → 记 `checks/round-<n+1>.json`。

停下并交付的条件（**全部满足**）：
1. `high` 与 `medium` 未吻合项为 0；
2. 剩下的 `low` 项已列给用户并**明确接受**；
3. `spec.md` 的"未解项"要么关掉，要么标成已知限制。

任何一条不满足就继续，不要宣布"基本完成"。

第 3 轮之后若某个 `high` 项反复修不好：**换做法，不要重复同一招**。把卡点写进 `inbox/` 问用户。

---

## 6. 项目目录

```
<project>/
  craft.json
  spec.md
  capture/          原始观测（截图、量到的样式、导出文本、行为记录）
  investigation/evidence.jsonl
  app/              生成的源码
  checks/round-<n>.json
  inbox/            待用户拍板的问题与待批准动作
```

`craft.json`：

```json
{
  "request": "复刻这个站点的设置页",
  "target": "https://example.com/settings",
  "mode": "clean-room",
  "stage": "check",
  "round": 1,
  "stack": {"language":"TypeScript","framework":"React","reason":"用户指定"},
  "viewport": ["390x844","768x1024","1440x900"],
  "history": [{"round":1,"similarity_avg":0.82,"open_high":2,"open_medium":5}]
}
```

续跑时先读 `craft.json` + 最新 `checks/`，**不要重新 Study 一遍**，除非用户说目标变了。

---

## 7. 接了上游引擎就用它（可选，能力更强）

本机装了 `craft-anything-cli` 时，它自带 320 个工具（解包/反汇编/伪 C/调用图/抓包/游戏资源），比你现搭的观测强得多。先体检再决定：

```sh
craft-anything-cli doctor          # 检查安装、编码 agent、引擎；缺什么会直接说
craft-anything-cli commands        # 按 toolset 列出全部工具
```

驱动一次完整闭环（终端里会问你问题）：

```sh
# 复刻一个网站（默认净室）
craft-anything-cli rebuild https://example.com "复刻这个站点的信息架构与设置页"

# 深层：允许读代码/文件/页面 JS（仅限自己私下使用、目标已授权）
craft-anything-cli rebuild ./target-app "复刻它的导出流程" --deep

# 无目标，从零生成
craft-anything-cli rebuild - "用 Rust 写一个贪吃蛇" --rounds 1

# 在已有项目上继续改，不重开
craft-anything-cli rebuild https://example.com "页头改成蓝色" --continue-in "<project folder>"

# 在用户自己的目录里就地改已有工程
craft-anything-cli rebuild - "加一个联系表单" --project-folder "<dir>" --existing edit
```

其他入口：
- `craft-anything-cli mcp` —— 起 MCP 服务器，任何 MCP 客户端可驱动同一套检查能力。
- 大结果先给摘要，再用 `core_evidence_browse` 分页读——**不要**一次拉全量证据。
- 它的项目目录结构与 §6 同构（`craft.json` / `capture` / `app` / `checks` / `investigation.cany` / `inbox`），
  所以两种跑法可以互换续跑；`investigation.cany` 对应我们的 `investigation/`。

**桥接时的分工**：引擎负责确定性检查（拿证据），你负责建模与构建决策。
引擎给的每条结论同样要带置信度和覆盖范围——它的 `unknowns` 直接抄进 `spec.md` 的"未解项"。

---

## 8. 反模式（做过就是错的）

| 反模式 | 为什么错 | 正确做法 |
|---|---|---|
| 只凭一张截图就开始写代码 | 这就是"盲猜"，也正是本模式要消灭的东西 | 先把观测矩阵走完 |
| 用"看起来差不多"结束一轮 | 无法核对，无法收敛 | 拆成具名检查项 + 量化差异 |
| 净室模式下 `web_fetch` 目标站点的源码/JS | 违反净室边界 | 只取访客可见文本；要看源码先问用户切深层 |
| 把 logo / 照片 / 成段文案一起搬过来 | 侵权 | 换成占位素材，并写进"明确不复刻" |
| 同一招修三轮修不好还继续修 | 浪费轮次 | 换做法，或写进 `inbox/` 问用户 |
| 覆盖历史 `checks/` | 丢掉收敛证据 | 每轮新增文件 |
| 复制反编译结果改改变量名 | 净室的意义就没了 | 只拿行为规格，独立实现 |

---

## 9. 没有截图能力时怎么办

净室需要"看得见"，但 DSH 本身不一定带浏览器截图工具。按这个顺序降级，并在 `craft.json` 里记下用了哪一档：

1. 启用一个 browser-use 提供方（Playwright / chrome-devtools MCP 之类），拿到三种屏宽的真实截图；
2. 否则让用户提供截图（这是上游的原始用法：Clean Room 本来就支持"你添加的图片"）；
3. 再否则只做**可见文本 + 结构**级别的复刻，并明确告诉用户：视觉精度这一项**未验证**——不要假装比过了。
