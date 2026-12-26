## 0.12.6 — 2026-12-26

### 修复

- **DSH 0.4.0-alpha.2 兼容**：
  - `engines.dsh` 从 `>=0.2.2-rc.5 <0.4.0-0` 放宽为 `>=0.2.2-rc.5 <0.5.0-0`。
  - **移除已退役的 workflow 行**：`workflow-ptc`（`@deepseek-ai/dsh-workflow-ptc`）与 `tool-workflow`
    （`@deepseek-ai/dsh-tool-workflow`）在 DSH 0.3.0-rc.3 被整体移除（升级指南 `workflow-ralph-removal`），
    0.4.0-alpha.2 里两个包已不存在，继续挂载会让预设解析失败。
  - 同时去掉 `delegation` 组的 `workflowEngine` 隔离配置——它只服务于被移除的工作流行。
  - `tools/validate.cjs`：从已知模块表移除这两个包，并新增 `RETIRED_ROWS` 校验（再出现即报错）。

### 核对（按升级指南 v0.3.0-rc.2 → v0.4.0-alpha.2）

- `workflow-ralph-removal`（0.3.0-rc.3）：命中，已按迁移步骤删除两行与隔离。
- `tool-registry-selector`（0.3.0-rc.4）：本包及预设未引用 `@deepseek-ai/dsh-agent-tool-presentation`，无需修改。
- `subagent-results`（0.3.0-rc.4）：本包未使用 `outputSchema` / `structured_output`，无需修改。
- `compaction-pressure-trigger`（0.4.0-alpha.1）：本包未配置 `compaction-basic`，采用新默认值即可。
- 其余条目（workspace 环境、client UI、Computer Use、JobRegistry 等）不触及本包 API。
- 源码核对：`ctx.tools.register(tool: ToolDefinition)`、`workingDirectory.get/ensure/defaultDirectory`、
  `agents.currentInitiator()` 在 0.4.0-alpha.2 中均仍存在。

### 变更

- 版本 0.12.5 → 0.12.6；README 徽章与安装要求同步为 `< 0.5.0`。

### 测试

- 207 项测试通过，契约校验通过。
## 0.12.5 — 2026-12-14

### 修复

- **DSH 0.3.0-rc.2 兼容**：`engines.dsh` 从 `>=0.2.2-rc.5 <0.3.0-0` 放宽为 `>=0.2.2-rc.5 <0.4.0-0`。
  DSH 升级后 profile 以 `incompatible-version` 拒绝本包（bundle 被跳过，12 个工具全部不可用）。
  按升级指南逐条核对 v0.2.2-rc.5 → v0.3.0-rc.2 的变更后确认属于「声明过期」而非「接口变更」：
  - `ctx.tools.register(tool: ToolDefinition)` 仍在（`@deepseek-ai/dsh-tools` 0.3.0-rc.2 源码确认）；
  - `workingDirectory.get(session)` / `ensure(agent)` / `defaultDirectory` 仍在；
  - `agents.currentInitiator()` 仍在（`@deepseek-ai/dsh-agent` 源码确认）；
  - 其余指南条目（client UI、Computer Use、Session 数据等）不触及本包使用的 API。

### 变更

- 版本 0.12.4 → 0.12.5；README 徽章与安装要求同步为 `< 0.4.0`。

### 测试

- 207 项测试通过，契约校验通过。
## 0.12.4 — 2026-12-10

补三处「能用，但没人能证明它在」的缺口。

### 新增

- **登记 `dsh-craft-anything-mode` 服务**（`ctx.provide`）。
  深锻合集（dsh-forge）用它自己的 `ctx.get('<包名>')` 判断产品是否可用，
  而本包原先只注册工具、从不应答——于是 `forge action=products` 两个产品都报 `false`。
  这不是包没装，是没人应答。现在登记一个只读描述（预设 id、12 个工具名、一句「不是沙箱」）；
  登记失败只 warn，不影响工具注册。
- **深度模式授权门的工具层测试**：`DEEP_REQUIRES_AUTHORIZATION` → `DEEP_REQUIRES_REASON` →
  放行，三道判定都从 `craft_mode` 工具入口走一遍（此前只有 `lockMode` 单测）。

### 文档

- README「已知限制」把「策略层不是沙箱」说清：能判定与阻断，但不提供文件/网络/进程的强制隔离。

### 说明

- 本轮实机验证：深度模式三道判定已从真实工具调用走到 `ok: true, mode: deep`，
  不再是「拒绝停在 PROJECT_MISSING」。
- `forge action=products` 里 `dsh-rea-workbench` 一项仍为 `false`——那是另一个仓库的产品，
  不归本包登记。

### 测试

- 合计 **207** 项通过。
## 0.12.3 — 2026-12-10

把「先核对 root」从观测变成**写入门**：`project_found` 只是提示，调用方完全可以不理；
写操作一旦落在错的 root 上，是**写进别的工程**（`craft_test` 甚至会在那里跑别人的测试脚本）。

### 新增

- **`projectGuard`（`project.js`）+ 五个写入口的工程门**
  - `craft_spec action=write`、`craft_evidence action=record`、`craft_edit action=preflight`、
    `craft_task action=transition`：root 下没有能读通的 `craft.json` → `PROJECT_MISSING`，
    附 remedy 指向 `craft_task action=project-init`，**不产生任何副作用**。
  - `craft.json` 存在但解析失败 → `PROJECT_MALFORMED`（不是「没有工程」）。
  - **唯一例外**：`craft_task action=project-init` —— 它本来就是创建 craft.json 的。
  - `craft_mode action=lock` 仍由 `scope.lockMode` 自己把关（已有 PROJECT_MISSING / MALFORMED）。
- **门在模式检查之前**：没有工程时先报 `PROJECT_MISSING`，不再给出会误导的「模式未锁定」。

### 修复

- **`craft_spec action=write` 的 `outputPath` 之前按宿主 cwd 解析**（`resolve(target)`），
  绕开了 root 解析；现在相对路径按**工程根**解析。

### 测试

- 新增 `test/project-gate.test.mjs`（8 项）：四个写入口在无工程时被拒且不落盘/不追加、
  损坏 craft.json 报 MALFORMED、project-init 例外、有工程时放行、
  `outputPath` 落到工程根。
- 合计 **206** 项通过。
## 0.12.2 — 2026-12-10

接着 0.12.x 的根目录解析，把「先核对 root 再往下走」变成工具输出里的既成事实。

### 变更

- **`craft_run` 增加 `project_found` 与 `craft_json_state`**
  - `project_found`：这个 root 下有没有能读通的 `craft.json`；为 `false` 就说明路径不对，
    不要在 blocked 阶段上继续推进。
  - `craft_json_state`：`ok` / `missing` / `malformed` 三态，和 0.11.1 修过的
    「把损坏说成不存在」对齐。
- **`craft_run` 读 craft.json 时 strip BOM**：之前 `readProject` 里是裸 `JSON.parse`，
  Windows 上带 BOM 的 `craft.json` 会被判成 `malformed`，G1 模式读不出来。

### 文档

- 技能 §0 与人设的「显式传 path」规则改写为与 `root.js` 一致的判据：
  缺 path → `ROOT_UNRESOLVED`（并列 `tried` 候选），不是 cwd 兜底；
  `project_found: false` → 先核对路径再继续。

### 测试

- 新增 3 项：缺 path 时 `ROOT_UNRESOLVED` 且不回退 cwd、显式 path 优先于 context、
  `craft_run` 的 `project_found` / `craft_json_state` 三态。
- 合计 **198** 项通过。
## 0.12.1 — 2026-12-10

### 修复

- **补上 0.12.0 缺的那一环：会话目录从 `workingDirectory` 服务取，而不是猜 context 字段名**
  - 0.12.0 实测结果：`craft_run` 返回 `ROOT_UNRESOLVED`，`tried: []` ——
    context 上根本没有 `cwd` / `workspace` 之类的字段。
  - 宿主的正确入口（`cordis_inspect_query` 的 Service 目录里确认）：
    - `workingDirectory`：「One owner for each Session's effective directory」，
      方法 `get(session)` / `ensure(agent)` / `defaultDirectory`
    - `agents`：`currentInitiator()` 给出「当前正在执行的 Agent」
  - 现在 `apply()` 里包一层 `withSessionRoot`：缺 `path` 时按上述服务取会话目录，
    以 `context.__root` 注入，`resolveRoot` 优先采用它，来源标 `host:workingDirectory`。
  - 取不到服务时行为不变：候选字段 → 拒绝（仍不回退 `process.cwd()`）。

### 变更

- `index.js`：新增 `sessionDirectory()`、`withSessionRoot()`；4 个注册点都套上
- `root.js`：新增 `context.__root` 优先分支（无效值会被忽略，继续走候选）
- `test/root.test.mjs`：+3 项（`__root` 优先、无效 `__root` 被忽略、`args.path` 仍最优先）

测试：195 项通过。

## 0.12.0 — 2026-12-10

### 修复

- **工程根目录不再回退到 `process.cwd()`**（此前所有工具都这么干）
  - 症状：不给 `path` 调用时，`craft_run` 报 `root = C:\Users\<用户>\.dsh\profiles\desktop`，
    阶段全 blocked；`craft_test action=detect` 读的是 profile 的 package.json；
    `craft_mode` / `craft_task` 可能在 profile 里建 craft.json。
  - 根因：`resolve(args?.path ?? '.')` 等于**宿主进程启动时的 cwd**，
    而会话工作目录是另一个概念，两者无关。
  - 新顺序：`args.path` → 宿主 context 的工作目录（候选字段探测）→ **拒绝**
    （不再静默读错目录）。
  - 返回里带 `root_source`（`arg:path` / `context:cwd` 等），可核对结论来自哪条规则。

### 新增

- `root.js`：`resolveRoot(args, context)`、`describeContext(context)`、`directoryExists()`
- `test/root.test.mjs`（11 项）：显式 path 优先、context 候选探测、嵌套 `session.cwd`、
  无线索必须拒绝、相对 path 归一、诊断函数

### 变更

- 11 处 root 兜底全部替换；9 个工具的 `execute(args)` → `execute(args, context)`
- `test/explore.test.mjs` / `test/tools.test.mjs`：受影响用例补显式 `path`
  （它们原本依赖 cwd 兜底）

测试：192 项通过（原 181 + 11）。

## 0.11.1 — 2026-12-10

修七处「测试全绿但接口不可用」的问题。全部先复现、后修，并补了边界回归测试。

### 修复

- **三个工具在成功路径上被宿主丢弃（P0）**：`craft_mode`、`craft_checkpoint`、`craft_task` 的返回对象里带
  `undefined`（`note` / `label` / `last_status`），宿主判定 `value is not lossless JSON` 后**整条结果丢弃**，
  而磁盘副作用已发生——调用方看到失败、实际已生效。
  修法：新增 `boundary.js`，所有工具结果统一过 `wrapTool` 剥 `undefined`；三处源头同时改成显式 `null` / 省略键。
- **`npm run validate` 自检为红**：断言写死「必须恰好 1 行 insert」，而 0.11.0 的 patch 有
  `preset-craft` + `craft-gate` 两行。改为「至少一行、id 唯一、每行有 name」，并校验 Host 行对应的
  `index.js` 确实导出 `apply`。
- **UTF-8 BOM 被误报成「文件不存在」**（P1）：`craft.json` / `package.json` 带 BOM 时 `JSON.parse` 抛错被吞，
  提示"先建立工程"。新增 `readJsonFile`：strip BOM，并把 `missing` / `malformed` / `unreadable` 分开报，
  `craft_mode` 现在给 `PROJECT_MALFORMED`。
- **`craft.json` 无法自举**（P2）：`craft_task action=project-init` 改为在文件缺失时直接创建，
  解开「锁模式要先有工程、建工程要先有 craft.json」的死循环。
- **`craft_review` 自相矛盾**（P2）：5 项通过 + 3 项 unknown 时仍输出「八问全部通过」。现在有 unknown 就明确说
  "不能据此宣称通过"。
- **`craft_evidence` 静默丢字段**（P2）：`environment.viewport` 被丢弃。现在保留调用方给的其它环境字段。
- **`craft_spec validate` 只能校验 cwd**（P1）：代码读 `args.path`，但 schema 里根本没有 `path`
  （`additionalProperties: false`），于是永远拿宿主 cwd 的 `investigation/evidence.jsonl` 比对——
  "引用不存在的证据" 会把正常规格判死。schema 补上 `path` / `requireEvidence` / `requireUnverifiedMark`；
  `craft_task status` 在保留 `last_status`（按 task_id 的分布表）之外，补 `latest_status` / `latest_task_id`（最近一次迁移，string|null）。

### 文档

- `SKILL.md §3` 换成与 `craft_spec` 一致的**十节模板**（原来六节，零重叠，照技能写的规格 100% 过不了校验）；
  `§0` 开工顺序改为先问 `craft_run`、并点出九个引擎的分工。
- 人设新增「引擎工具」一节：九个引擎的职责与"工具的拒绝就是结论"。
- README 新增「引擎工具」表与三项边界说明；「包里有什么」更新为插件 + 双行 patch。

### 测试

- 新增 `test/boundary.test.mjs`（13 项）：BOM、missing/malformed 区分、`toJsonSafe`、`wrapTool`、
  `craft_mode lock` 成功返回值可无损序列化、project-init 自举。
- craft 合计 **181** 项，全绿。
## 0.11.0 — 2026-12-10

按 V2.0 规格继续补 P0：规格关联证据（CRAFT-F-002）与任务状态机（§4.1 / §5.1）。

### 新增

- **`craft_spec` 现在默认要求关联证据**（CRAFT-F-002）
  - 规格正文必须含至少 1 条 `ev-…` 引用；有失效引用（引用了不存在的证据 id）直接拒绝
  - 必须出现未证实标记（`[待确认]` / `待确认` / `未验证` / `[未解]`）
  - 模板新增「证据索引」小节与"未证实项一律标注待确认"提示
  - `action=validate` 会读工程里的 `investigation/evidence.jsonl` 做真实比对
- **`project.js` + `craft_task`**（§4.1 任务状态机 / §5.1 实体）
  - 10 个状态、迁移表严格按规格；非法迁移（跳步、终态后迁移）直接拒绝
  - Project 实体写入 `craft.json.project`（幂等：已有则拒绝覆盖）
  - 每次迁移追加 `audit/tasks.jsonl`；**审计写不进去就算迁移失败**，不留无记录的状态变化
  - `planHash()` 用于 `task.plan_hash`
  - 工具只记录状态，**不执行任务**

### 修复

- `spec.js` 里的证据正则曾被注入脚本的转义层破坏（`\b` 变成 0x08 退格符），
  导致证据引用永远识别不到、`validateSpec` 误报"没有证据引用"。
  已用 `String.raw` 重建该行并加测试锁定。

### 测试

新增 `test/task.test.mjs`（14 项）与 spec 证据校验 3 项。craft 合计 **168** 项，全仓 **210** 项。
## 0.10.0 — 2026-12-10

按 `DSH_Ecosystem_V2_Comprehensive_Technical_Specifi.docx` 的 **P0** 要求补齐四项治理能力。

### 新增

- **`evidence.js` + `craft_evidence`**（规格 §5.2/§5.3、CRAFT-F-001）
  证据契约：`schema_version`、`source`、`claim`、`status`、`timestamp`、`environment`、`limitations`、
  `location`、`integrity`（记录自身 SHA-256）。
  状态只有 `OBSERVED / DERIVED / INFERRED / UNKNOWN`，且分状态强约束：
  OBSERVED 必须有原始记录；DERIVED 必须给父证据与推导；INFERRED 必须给依据+替代解释+验证建议；
  UNKNOWN 必须说明缺什么。**只追加不覆盖**；状态升级必须带 `actor` 与 `reason`。
- **`policy.js` + 策略判定**（规格 §6.3/§6.4、REA-F-005 同源要求）
  显式工具注册表（**未登记即拒绝**）+ 能力声明（READ/WRITE/EXECUTE/NETWORK/SYSTEM）+
  失败关闭（异常 → DENY，绝不降级为允许）+ 写操作 `REQUIRE_APPROVAL`（不是允许）+
  真实路径边界校验（解析符号链接）。
- **`scope.js` + `craft_mode`**（规格 CRAFT-F-003）
  动工前把 `clean-room` / `deep` 写进 `craft.json` 并追加 `audit/policy.jsonl` 审计；
  深度模式必须 `authorize:true` + `reason`；模式已锁后改模式要 `relock:true`。
- **构建隔离**（规格 CRAFT-F-004）
  `craft_edit` 写操作只允许落在 `buildDir`（默认 `app/`）内；
  `target/ inputs/ capture/ samples/` 一律拒写；净室下读取这些目录也被拒。

### 变更

- `craft_edit` 的 `preflight` 现在依次过：模式锁 → 策略（写操作需 `confirm:true`）→ 写边界 → 读边界 → 内容摘要。
- `craft_test` 的 `run` 先过策略判定（`EXECUTE`），拒绝时不执行。
- 工具数 **9 → 11**（新增 `craft_evidence`、`craft_mode`）。

### 明确没做（按规格优先级）

- CRAFT-F-005 Playwright 采集、F-006 视觉差异、F-009 项目模板、F-010 分享报告：均为 P1/P2，
  当前无浏览器/脱敏管线，**未实现也不宣称支持**。
- 这些约束**不是操作系统沙箱**：模型若绕开本插件直接用 fs 工具写文件，本层拦不住。规格 §6.1 已说明
  沙箱必须由 OS/容器实施，本模块不冒充。

### 测试

新增 `test/governance.test.mjs`（27 项）。craft 合计 **151** 项，全仓 **193** 项。
## 0.9.0 — 2026-12-10

### 移除

- **`craft_gate` 工具已删除。** 它的 G1–G5 判定引擎在 `@local/dsh-sie-core` 里，
  而用户要求把 `sie-*` 四个库整体移除（不进仓库、不进 profile）。
- 随之失效的能力：**净室边界的工具层强制（G4）**。现在只剩人设约束与
  `spec.md` 的「明确不复刻」一节。这一点在 README 与 `craft_run` 的阶段说明里都写明了，
  没有静默降级。
- `readProject()` 等解析函数保留：`craft_run` 仍靠它读工程事实。

### 变更

- `craft_run` 的「收敛」阶段不再要求门禁结论：改为以 `craft_checkpoint` 的检查点与
  测试结论为准；如外部另有门禁结论，可用 `gate` 参数传入（可选）。
- 工具数 **10 → 9**。

## 0.8.0 — 2026-12-10

### 新增

- **依赖关系识别**（补齐 §32 最后一项能力）：`indexDependencies()` +
  `craft_explore { withDependencies: true }`。
  识别内部 import 边、外部包（含 `@scope/pkg` 归并）、Node 内建模块、动态 import 字面量，
  并**检出循环依赖**。
  - **明确标注 `confidence: 'low'`**：正则级方案，不是 AST；注释里出现 `require('x')` 会误报，
    动态加载不进图。`method` 字段直接写清这一点
  - 内部路径解析不到时标 `unresolved` + `resolved: false`，**不猜**
  - 支持 TS 习惯：`import './b.js'` 可解析到 `b.ts`
- **阶段写回**：`craft_run { action: "advance", stage, confirmWrite: true }`
  - **必须显式 `confirmWrite`**，否则只读不写
  - **不许跳步**：目标阶段之前的阶段未完成时拒绝，并列出卡在哪
  - 只改 `craft.json.stage`，其它字段原样保留（有测试逐字段核对）

### 修复

- `indexDependencies(root, files)` 的 `files` 缺参时直接崩（`files.map` is not a function）；
  改为安全返回空图。
- `craft_run advance` 用了 `writeFile` 但 `index.js` 没导入它（运行期才暴露），已补。

### 测试

新增 `test/deps-advance.test.mjs`（15 项）。craft 共 **143** 项。

## 0.7.0 — 2026-12-10

### 新增

- **`stages.js` + `craft_run`**：八引擎串联的**只读**流水线状态机。
  按顺序评估七个阶段（需求 → 规格 → 计划 → 取证 → 构建 → 检查 → 收敛），
  给出每阶段 `done / ready / blocked`、缺什么、以及下一步该用哪个引擎。
  - 阶段完成与否**看盘上事实**（`spec.md` / `capture/` / `evidence.jsonl` / `app/`），
    不看调用方声称
  - **严格顺序**：上游未完成时下游一律 `blocked`（不允许跳步）
  - **纯只读**：不写 `craft.json`、不改任何工程文件（有测试断言目录不变）
- 新增测试 `test/stages.test.mjs`（17 项）与 `test/pipeline.test.mjs`（6 项）

### 修复

- 级联逻辑里误用 `item.title`（该对象没有 title 字段），导致阻断原因显示
  `需要先完成「undefined」`。改为从 `STAGES` 查标题。

### 已知边界

- 流水线**不会自己推进**：它告诉你下一步该做什么，执行仍由模型按结论完成。
  把阶段写回 `craft.json.stage` 需要显式确认，本轮未实现自动写。

## 0.6.0 — 2026-12-10

### 新增（第七章八引擎补齐）

- **§29 `requirements.js` + `craft_requirements`**：结构化需求校验。
  `open_questions` 非空即 `needs_clarification` 且**禁止继续**；`scope.exclude`
  必须显式声明（防擅自扩大范围）。
- **§30 `spec.js` + `craft_spec`**：十节规格模板生成与校验。
  `<!-- 待补充 -->` 占位**不算写**；`action=write` 必须显式 `confirmWrite:true`。
- **§31 `plan.js` + `craft_plan`**：步骤九字段校验、依赖合法性、**成环拒绝给顺序**、
  单步输出文件数上限（默认 5）落实"任务小型化"。
- **§33 `edit.js` + `craft_edit`**：改码前置闸门（**必须有检查点**）+ 事后核对
  （**越界变更判 fail**），落实"不覆盖用户未授权的修改"。
- **§34 `runner.js` + `craft_test`**：白名单 + shell 元字符双重闸门，
  **白名单外一律拒绝且无 override**；`action=detect` 只读识别项目脚本。
- **§35 `review.js` + `craft_review`**：文档八问逐项判定；缺输入给 `unknown`
  并明确"unknown 不等于没问题"。
- `tools.js`：六个新工具定义（与 `rea_workbench` 同构），`index.js` 统一注册九个工具。
- 新增测试文件 4 个（requirements / spec-edit / runner-review / tools），craft 测试总数 **105**。

### 修复

- `craft_plan` / `craft_spec action=validate` 的 `ok` 语义统一为"校验是否合格"
  （原先 `{ ok: true, ...result }` 会被结果的 `ok` 覆盖，造成同一字段两种含义）。
- `preflight` 的行数统计把结尾换行算成额外一行，已修正。

### 文档

- 重写 `docs/implementation/CRAFT_ENGINE_AUDIT.md`：八引擎全部 ✅，
  并单列"仍然诚实标注的空白"（依赖关系识别、语义理解、真正的编辑器、自动串联）。

## 0.5.0 — 2026-12-10

### 新增

- **`explore.js` + `craft_explore`**（V2 §32 Repository Explorer）：
  目录构成、文件类型分布、入口/测试/配置识别、可选代码符号提取。
  默认排除依赖/构建/缓存目录**以及 `.ssh`/`.aws`/`.gnupg` 等凭据目录**（文档要求），
  排除项可追加；不跟随符号链接；文件数/单文件/深度三重上限。
- **`checkpoint.js` + `craft_checkpoint`**（V2 §36 Checkpoint Manager）：
  记录 HEAD/分支/工作树状态与摘要，比较两个检查点给出 added/removed/modified 与恢复说明。
  **子命令白名单只含只读命令**，`reset/checkout/clean/stash/push/commit/add` 等
  根本不在白名单，调用即抛错。
- `test/explore.test.mjs`（17 项）。

### 修复

- 符号提取原先只扫 `kind === 'code'`，**漏掉所有入口文件**（`index.js`/`main.ts`）——
  而入口恰恰最该看。已改为同时扫 `entry`。
- `checkpoint.record()` 原用 `.catch(() => '')` 吞掉所有失败，
  导致 git 完全不可用（EPERM / 未安装）时**仍报成功**。已改为只容忍"仓库未提交"这类
  预期内失败，环境级错误必须冒泡。

### 文档

- 新增 `docs/implementation/CRAFT_ENGINE_AUDIT.md`：把 V2 第七章八个引擎逐条对齐
  "文档承诺 vs 真实实现"，明确标出 6 个仍是流程文字或空白。

# 变更日志

本文件记录本预设的行为变更。版本号遵循 semver：`preset` 的行为约定变更是 `minor`，纯文档/注释/校验脚本变更是 `patch`。

## 0.4.0 — 2026-12-10

### 新增

- **`index.js`（Host 插件半侧）+ `craft_gate` 工具**：把技能 `§0.1` 的 G1–G5
  从**文本门禁**变成**可执行检查**。读工程目录（`craft.json` / `spec.md` /
  `capture/` / `investigation/evidence.jsonl` / `checks/round-*.json`），
  装配成 `@local/dsh-sie-core` 的 project 形状，交给 core 的 `DEFAULT_GATES` 判定。
  纯只读，不写任何文件。
- `test/gate.test.mjs`（19 项）：解析器的真实形状兼容、判不了的部分进 `not_decidable`、
  core 缺失时给可操作报错而不拖挂预设。

### 变更

- `cordis.patch.yml` 新增 `craft-gate` 行；头部注释更正——本包**不再是纯声明式**。
- `package.json` 增加 `exports["."]`、`files` 收录 `index.js`、新增 `npm test`。
- 版本号 `0.3.3` → `0.4.0`。

### 依赖

- `inject = ['tools']`（**必需**：注册工具必须声明该服务，否则报
  `cannot get property "tools" without inject`）。
- **可选**依赖 `dshSieCore`（通过 `ctx.get` 惰性取，**不进 inject**）。取不到时
  `craft_gate` 会明确报错并给出安装指引；**不影响预设单独挂载**。
  这两件事必须区分：`inject` 是"缺了就别挂"，可选依赖是"缺了降级"。

### 兼容真实的判定词表

按实测（`复刻模式使用/procreate/checks/round-*.json`）适配：

- 通过：`pass` / `pass_after_fix` / `pass_with_note` / `pass_with_residual` /
  `pass_layout_partial_mapping`（即以 `pass` 开头）/ `equivalent`
- 不通过：`mismatch` / `partial` / `placeholder` / `skipped` …
- **无法解释的词不猜**，返回 `undefined`，由门禁把该条报出来

同时修正 `sie-core` 的 G5：只在**带数值**时要求单位（布尔/定性检查本就没有单位）。

## 0.3.3 — 2026-12-09

### 文档

- 新增 `docs/demo.gif`（20 帧 / 约 320 KB）：把一轮完整闭环画成终端日志——输入目标、
  Study 产出 capture/ 与 evidence.jsonl、写 spec.md、Build、三轮 Check 把 high/medium 清零，
  最后落到收敛柱状图。旁注标明「示意动画 · 非录屏」。
- README 顶部换成这张操作演示；`docs/preview.svg` 保留给插件详情页。
- 新增 **贡献者** 与 **Star 趋势** 两节：contrib.rocks 头像墙 + 贡献入口，
  star-history 图表带明暗主题两套（`<picture>`）。
- 收敛柱状示意由 4 轮改为 3 轮（0.82 / 0.94 / 0.99），与 GIF 里的数字一致。
## 0.3.2 — 2026-12-09

### 文档

- README 加「特色」层：把它和普通 AI 仿写的差别做成 −/+ 对照表，净室/深层做能力矩阵，
  收敛过程用柱状示意，证据与检查各给一段真实格式的 JSON，末尾补「它不是什么」边界。
- 闭环图改成 Mermaid（GitHub 原生渲染、跟随明暗主题），不再依赖额外 SVG 资产。

## 0.3.1 — 2026-12-09

### 文档

- README 重排：居中标题与图标、徽章行、功能图、四步闭环与硬门禁表、折叠式安装说明、统一小节层级与留白。内容与 0.3.0 一致，只有版式与措辞调整。
- 安装段不再写死 tgz 文件名，改为「Releases 上最新的 `dsh-craft-anything-mode-*.tgz`」，避免每次发版都要改 README。

## 0.3.0 — 2026-12-09

### 新增

- **插件详情页**：`locale/en.json`、`locale/zh.json` 提供 `meta.title` / `meta.description` / `meta.detail`；`docs/DETAIL.md`、`docs/DETAIL.zh.md` 各挂一张 640×300 功能图 `docs/preview.svg`；`icon.svg` 是 36×36 的自包含图标。Plugin Manager 不激活预设也能读出这些元信息。
- `package.json` 补 `exports`（`./locale/*.json`、`./icon`、`./package.json`），否则详情页与图标读不到。
- `npm run ci`：一条命令跑 `validate` + `verify:pack`。

### 变更

- `engines.dsh` 从开口的 `>=0.2.2-rc.5` 收紧为 `>=0.2.2-rc.5 <0.3.0-0`：DSH 0.3 的破坏性变更不会静默装上。
- 版本号 `0.2.0` → `0.3.0`。
- `tools/validate.cjs` 新增详情面校验：exports 子路径、locale 元信息、`meta.detail` 指向的文档必须是「恰好一行图」、图标与预览图的尺寸与自包含性。
- `tools/verify-pack.cjs` 的必需文件清单补上 locale / docs / icon。
- README 补详情页说明。

### 未变

- `cordis.patch.yml` 的 preset 声明与插件行未改。
- 技能里的硬门禁 G1–G5、观测矩阵、证据格式、检查协议未改。

## 0.2.0 — 2026-12-08

### 新增

- **硬门禁（G1–G5）**：技能里新增 `§0.1`，把"模式已定 / 规格先行 / 证据可追 / 净室不越界 / 检查可复现"写成停机条件，并规定违规后的处置（作废该轮、如实告知，不许悄悄补记录洗掉）。
- `tools/verify-pack.cjs` + `npm run verify:pack`：打包后断言 tgz 里该有的运行文件都在、不该有的（`node_modules/`、`.git/`、`dist/`）都不在。
- `.github/workflows/validate.yml`：push / PR 自动跑 `validate` 与 `verify:pack`。
- `engines.node: ">=20.16"`：两条 `!!js` 用到 `process.getBuiltinModule`，低于该版本会直接抛错。
- `npm run build:tgz`：产出 `dist/dsh-craft-anything-mode-<version>.tgz`。

### 变更

- 版本号 `0.1.0` → `0.2.0`。
- README 重写安装段：本地目录、Release 里的 tgz、link 三种装法；补卸载与校验说明。

### 未变

- `cordis.patch.yml` 的 preset 声明与插件行未改（人设、工具集、技能根解析保持 0.1.0 的行为）。
- 技能里的观测矩阵、证据格式、检查协议、收敛条件未改。

## 0.1.0 — 2026-12-07

首个版本：`preset-craft` 声明行 + `skills/craft-anything` 操作手册 + 离线校验脚本。
