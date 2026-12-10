/**
 * Craft 的六个新工具定义（§29 / §30 / §31 / §33 / §34 / §35）。
 *
 * 从 `index.js` 拆出来：`index.js` 已承载 §32/§36 与门禁，再堆六个定义会难以维护。
 * 所有定义保持与 `rea_workbench` 同构的形状（name/description/parameters/output/execute）。
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { EVIDENCE_STATUSES, appendEvidence, loadEvidence } from './evidence.js'
import { MODES, checkReadTarget, checkWriteTarget, currentMode, lockMode } from './scope.js'
import { decide } from './policy.js'
import { validateRequirements } from './requirements.js'
import { SPEC_SECTIONS, renderSpecTemplate, validateSpec } from './spec.js'
import { initProject, projectGuard, readTaskAudit, transitionTask } from './project.js'
import { validatePlan } from './plan.js'
import { collectFileNames, preflight, verify } from './edit.js'
import { detectScripts, runTests } from './runner.js'
import { review } from './review.js'
import { resolveRoot } from './root.js'

const render = (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

const baseOutput = { schema: { type: 'object', additionalProperties: true }, render }

/** §29 需求理解 */
export function requirementsTool() {
  return {
    name: 'craft_requirements',
    description:
      '需求理解门禁（V2 §29）：校验一份结构化需求是否齐备（目标/范围/输入/输出/环境/验收/歧义）。'
      + '**有未澄清的 open_questions 就返回 needs_clarification 且禁止继续**——文档要求"遇到关键歧义时必须询问用户"。'
      + 'scope.exclude 必须显式声明（可以为空数组），用来防止擅自扩大范围。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check'], description: '目前只有 check。' },
        requirements: { type: 'object', additionalProperties: true, description: '结构化需求对象，见字段清单。' },
      },
      required: ['action', 'requirements'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      if (args?.action !== 'check') return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}` }
      const result = validateRequirements(args?.requirements)
      return { ok: result.ok, ...result, rules: { required: ['goal', 'scope', 'inputs', 'outputs', 'environment', 'acceptance', 'open_questions'] } }
    },
  }
}

/** §30 Specification Engine */
export function specTool() {
  return {
    name: 'craft_spec',
    description:
      '规格引擎（V2 §30）：action=template 从需求生成十节骨架；action=validate 校验一份 spec.md '
      + '是否十节齐备且**每节真的写了**（只有注释占位不算）。'
      + 'action=write 会把模板写到 outputPath——**必须显式传 confirmWrite:true**，否则拒绝写盘。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['template', 'validate', 'write'], description: '要执行的动作。' },
        path: { type: 'string', description: 'craft 工程根目录（validate 读其中的 investigation/evidence.jsonl 判失效引用），默认当前工作目录。' },
        requirements: { type: 'object', additionalProperties: true, description: 'template/write 用的需求对象。' },
        markdown: { type: 'string', description: 'validate 用的 spec 正文。' },
        outputPath: { type: 'string', description: 'write 的目标路径，建议 docs/specs/<name>.md。' },
        confirmWrite: { type: 'boolean', description: 'write 必须显式置 true 才会落盘。' },
        requireEvidence: { type: 'boolean', description: '是否要求正文至少引用一条 ev-…（默认 true，CRAFT-F-002）。' },
        requireUnverifiedMark: { type: 'boolean', description: '是否要求出现 [待确认] 这类未证实标记（默认 true）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const action = typeof args?.action === 'string' ? args.action : ''

      if (action === 'template') {
        const md = renderSpecTemplate(args?.requirements ?? {}, {})
        return { ok: true, sections: SPEC_SECTIONS.map((section) => section.title), markdown: md }
      }

      if (action === 'validate') {
        // CRAFT-F-002：默认要求关联证据，并用真实证据集合判失效引用
        const rootVerdict = resolveRoot(args, context)
        if (!rootVerdict.ok) return rootVerdict
        const loaded = await loadEvidence(rootVerdict.root)
        const evidenceIds = loaded.records.map((record) => record.id)
        return {
          evidence_known: evidenceIds.length,
          ...validateSpec(args?.markdown, {
            evidenceIds,
            requireEvidence: args?.requireEvidence !== false,
            requireUnverifiedMark: args?.requireUnverifiedMark !== false,
          }),
        }
      }

      if (action === 'write') {
        if (args?.confirmWrite !== true) {
          return { ok: false, error: 'write 需要显式 confirmWrite:true（写盘属副作用，必须确认）' }
        }
        const target = typeof args?.outputPath === 'string' && args.outputPath.trim() !== '' ? args.outputPath : ''
        if (target === '') return { ok: false, error: 'write 需要 outputPath' }

        // 写之前先确认这里真的有工程；相对路径按**工程根**解析，不是宿主 cwd
        const rootVerdict = resolveRoot(args, context)
        if (!rootVerdict.ok) return rootVerdict
        const guard = await projectGuard(rootVerdict.root)
        if (!guard.ok) return guard

        const md = renderSpecTemplate(args?.requirements ?? {}, {})
        const full = resolve(rootVerdict.root, target)
        try {
          await mkdir(dirname(full), { recursive: true })
          await writeFile(full, md, 'utf8')
        } catch (error) {
          return { ok: false, error: `写盘失败：${error instanceof Error ? error.message : String(error)}` }
        }
        return { ok: true, wrote: full, bytes: Buffer.byteLength(md, 'utf8'), reminder: '模板含 <!-- 待补充 --> 占位，写完后用 action=validate 复查。' }
      }

      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 template / validate / write` }
    },
  }
}

/** §31 Planning Engine */
export function planTool() {
  return {
    name: 'craft_plan',
    description:
      '计划校验（V2 §31）：校验 plan.steps 每步九个字段是否齐备、依赖是否合法、是否成环，'
      + '并给出可执行的拓扑序。'
      + '同时做"小型化"检查：单步输出文件数超过上限（默认 5）即拒。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check'], description: '目前只有 check。' },
        plan: { type: 'object', additionalProperties: true, description: '{ steps: [...] }' },
        maxFilesPerStep: { type: 'integer', minimum: 1, maximum: 50, description: '单步输出文件上限，默认 5。' },
      },
      required: ['action', 'plan'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      if (args?.action !== 'check') return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}` }
      const limits = Number.isInteger(args?.maxFilesPerStep) ? { maxFilesPerStep: args.maxFilesPerStep } : {}
      // ok 表示"这份计划合格"，与 craft_requirements 的语义保持一致
      return validatePlan(args?.plan, limits)
    },
  }
}

/** §33 Code Editor 约束 */
export function editTool() {
  return {
    name: 'craft_edit',
    description:
      '改码约束（V2 §33）：action=preflight 要求**先有检查点**、目标文件存在且可读，'
      + '记录内容摘要并生成 ticket，同时列出相关测试；'
      + 'action=verify 用改动后的检查点比对，**任何不在 ticket 范围内的变更都判为越界修改**。'
      + '本工具不写文件。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['preflight', 'verify'], description: '要执行的动作。' },
        path: { type: 'string', description: '仓库根目录，默认当前工作目录。' },
        targets: { type: 'array', items: { type: 'string' }, description: 'preflight 要修改的文件（相对路径）。' },
        checkpoint: { type: 'object', additionalProperties: true, description: 'preflight 用的检查点（craft_checkpoint action=record 的返回）。' },
        ticket: { type: 'object', additionalProperties: true, description: 'verify 用的 ticket。' },
        now: { type: 'object', additionalProperties: true, description: 'verify 用的改动后检查点。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const action = typeof args?.action === 'string' ? args.action : ''
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root

      if (action === 'preflight') {
        const targets = Array.isArray(args?.targets) ? args.targets : []

        // 工程门先于模式检查：连工程都没有时报"模式未锁定"会把人带偏（那多半是 path 错了）
        const guard = await projectGuard(root)
        if (!guard.ok) return guard

        // CRAFT-F-003：模式必须在动工前锁定
        const mode = await currentMode(root)
        if (mode === null) {
          return {
            ok: false,
            reason_code: 'MODE_NOT_LOCKED',
            error: '模式未锁定：先 craft_mode action=lock 写入 clean-room 或 deep（CRAFT-F-003）',
            hint: '净室模式不需要授权；深度模式需要 authorize:true 与 reason',
          }
        }

        // 策略判定（写操作 → REQUIRE_APPROVAL 除非显式确认）
        const verdict = decide({ tool: 'craft_edit', write: true, approval: args?.confirm === true })
        if (verdict.decision !== 'ALLOW') {
          return {
            ok: false,
            reason_code: verdict.reason_code,
            decision: verdict.decision,
            error: `策略拒绝：${verdict.reason_code}——写操作需要显式 confirm:true`,
          }
        }

        // CRAFT-F-004：写入只能落在 buildDir 内，目标资料目录一律拒写
        for (const target of targets) {
          const writeVerdict = await checkWriteTarget(root, target)
          if (!writeVerdict.ok) {
            return { ok: false, reason_code: writeVerdict.reason_code, error: writeVerdict.error, mode }
          }
        }

        // CRAFT-F-003：净室下不得读取目标内部资料
        for (const target of targets) {
          const readVerdict = await checkReadTarget(root, target)
          if (!readVerdict.ok) {
            return { ok: false, reason_code: readVerdict.reason_code, error: readVerdict.error, mode }
          }
        }

        let allFiles = []
        try {
          allFiles = await collectFileNames(root)
        } catch {
          allFiles = []
        }
        const result = await preflight(root, { targets, checkpoint: args?.checkpoint, allFiles })
        return { ok: result.ok, mode, ...result }
      }

      if (action === 'verify') {
        const result = await verify(root, { ticket: args?.ticket, now: args?.now })
        return { ok: result.ok, ...result }
      }

      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 preflight / verify` }
    },
  }
}

/** §34 Test Runner */
export function testTool() {
  return {
    name: 'craft_test',
    description:
      '测试执行（V2 §34）：action=detect 读 package.json 识别测试/类型检查/静态检查/构建/安全脚本（只读）；'
      + 'action=run 执行**白名单内**的测试命令。'
      + '白名单外、含 shell 元字符、或不是 package.json 已声明的脚本 —— **一律拒绝，没有 override**。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['detect', 'run'], description: '要执行的动作。' },
        path: { type: 'string', description: '项目根目录，默认当前工作目录。' },
        command: { type: 'string', description: 'run 的命令，例如 "node --test" 或 "npm test"。' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000, description: '超时毫秒，默认 120000。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const action = typeof args?.action === 'string' ? args.action : ''
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root

      if (action === 'detect') {
        const detection = await detectScripts(root)
        return { ok: true, has_manifest: detection.hasManifest, scripts: detection.scripts }
      }

      if (action === 'run') {
        const verdict = decide({ tool: 'craft_test', capability: 'EXECUTE' })
        if (verdict.decision !== 'ALLOW') {
          return { ok: false, reason_code: verdict.reason_code, decision: verdict.decision, error: `策略拒绝：${verdict.reason_code}` }
        }
        const result = await runTests(root, {
          command: typeof args?.command === 'string' ? args.command : '',
          ...(Number.isInteger(args?.timeoutMs) ? { timeoutMs: args.timeoutMs } : {}),
        })
        return result
      }

      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 detect / run` }
    },
  }
}

/** §35 Review Engine */
export function reviewTool() {
  return {
    name: 'craft_review',
    description:
      '修改后评审（V2 §35）：按文档的八问逐项判定（符合需求 / 破坏功能 / 安全问题 / 不必要依赖 / '
      + '未处理错误 / 遗漏测试 / 扩大权限 / 不必要网络行为），输出修改摘要与风险说明。'
      + '**缺少输入时如实给 unknown**（例如没跑测试就不说"没破坏功能"），不伪造通过。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '仓库根目录，默认当前工作目录。' },
        changed: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
          description: '变更文件清单，来自 craft_checkpoint 的 changed_files。',
        },
        declaredTargets: { type: 'array', items: { type: 'string' }, description: '声明的修改范围（来自 craft_edit 的 ticket）。' },
        planOutputs: { type: 'array', items: { type: 'string' }, description: '计划步骤声明的输出文件。' },
        testsRun: { type: 'object', additionalProperties: true, description: '测试结论 {ok, failed, summary}，来自 craft_test。' },
        scanFindings: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '安全扫描结论，来自 sie_scan。' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root
      const result = await review(root, {
        changed: Array.isArray(args?.changed) ? args.changed : [],
        declaredTargets: Array.isArray(args?.declaredTargets) ? args.declaredTargets : undefined,
        planOutputs: Array.isArray(args?.planOutputs) ? args.planOutputs : undefined,
        testsRun: args?.testsRun ?? null,
        scanFindings: Array.isArray(args?.scanFindings) ? args.scanFindings : null,
      })
      return result
    },
  }
}

/** CRAFT-F-001：证据记录（只追加，状态分四类，升级需人与理由） */
export function evidenceTool() {
  return {
    name: 'craft_evidence',
    description:
      '证据台账（规规格 §5.2/§5.3、CRAFT-F-001）：action=record 追加一条证据，action=list 读全部。'
      + '**状态只有 OBSERVED / DERIVED / INFERRED / UNKNOWN**：OBSERVED 必须有原始记录，'
      + 'DERIVED 必须给父证据与推导，INFERRED 必须给依据+替代解释+验证建议，UNKNOWN 必须说明缺什么。'
      + '只追加、不覆盖；状态升级必须带 actor 与 reason（报告生成器不得自动升级）。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['record', 'list'], description: 'record 追加；list 读取。' },
        path: { type: 'string', description: 'craft 工程根目录，默认当前工作目录。' },
        evidence: {
          type: 'object',
          additionalProperties: true,
          description: '证据记录：{schema_version,id,source,claim,status,timestamp,environment,limitations,location,...}',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root
      const action = typeof args?.action === 'string' ? args.action : ''

      if (action === 'list') {
        const loaded = await loadEvidence(root)
        return { ok: true, present: loaded.present, records: loaded.records, malformed: loaded.malformed, statuses: EVIDENCE_STATUSES }
      }
      if (action === 'record') {
        // 工程门：证据要写进某个工程的 investigation/，没有工程就不写（否则污染别的工程）
        const guard = await projectGuard(root)
        if (!guard.ok) return guard
        const result = await appendEvidence(root, args?.evidence)
        return result.ok ? { ok: true, record: result.record, path: result.path } : { ok: false, errors: result.errors }
      }
      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 record / list` }
    },
  }
}

/** CRAFT-F-003：模式锁 */
export function modeTool() {
  return {
    name: 'craft_mode',
    description:
      '模式锁（CRAFT-F-003）：action=lock 在动工前把 clean-room 或 deep 写入 craft.json 并留审计；action=status 读当前模式。'
      + '**深度模式必须 authorize:true 且给 reason**；模式已锁后改模式要 relock:true。'
      + '净室模式下读取目标资料目录（target/inputs/capture/samples）会被拒绝。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['lock', 'status'], description: 'lock 锁模式；status 读模式。' },
        path: { type: 'string', description: 'craft 工程根目录，默认当前工作目录。' },
        mode: { type: 'string', enum: [...MODES], description: 'clean-room（默认净室）或 deep（深度，需授权）。' },
        authorize: { type: 'boolean', description: '深度模式必须显式 true（用户授权）。' },
        reason: { type: 'string', description: '深度模式的授权依据（必填）。' },
        actor: { type: 'string', description: '操作者标识（写入审计）。' },
        relock: { type: 'boolean', description: '模式已锁时改模式必须显式 true。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root
      const action = typeof args?.action === 'string' ? args.action : ''

      if (action === 'status') {
        const mode = await currentMode(root)
        return { ok: true, mode, locked: mode !== null, modes: MODES }
      }
      if (action === 'lock') {
        return lockMode(root, {
          mode: args?.mode,
          authorize: args?.authorize === true,
          reason: args?.reason,
          actor: args?.actor,
          relock: args?.relock === true,
        })
      }
      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 lock / status` }
    },
  }
}

/** §4.1 / §5.1：Project 与 Task 状态机（只记录，不执行） */
export function taskTool() {
  return {
    name: 'craft_task',
    description:
      '任务状态机（规格 §4.1 / §5.1）：action=project-init 把 Project 实体写进 craft.json；'
      + 'action=transition 校验并记录一次状态迁移（追加 audit/tasks.jsonl）；action=status 读最后状态。'
      + '状态只允许 CREATED/VALIDATING/READY/RUNNING/NEEDS_APPROVAL/PAUSED/SUCCEEDED/FAILED/REJECTED/CANCELLED，'
      + '且迁移必须合法（非法迁移直接拒绝）。**它只记录状态，不执行任务。**',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['project-init', 'transition', 'status'], description: '要执行的动作。' },
        path: { type: 'string', description: 'craft 工程根目录，默认当前工作目录。' },
        project: { type: 'object', additionalProperties: true, description: 'project-init 的 Project 实体。' },
        taskId: { type: 'string', description: 'transition 的任务 id。' },
        from: { type: 'string', description: 'transition 的起始状态。' },
        to: { type: 'string', description: 'transition 的目标状态。' },
        runId: { type: 'string', description: 'transition 关联的 run id（可选）。' },
        actor: { type: 'string', description: '操作者（写入审计）。' },
        reason: { type: 'string', description: '迁移原因（写入审计）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: baseOutput,
    async execute(args, context) {
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root
      const action = typeof args?.action === 'string' ? args.action : ''

      if (action === 'project-init') {
        const result = await initProject(root, args?.project)
        // bootstrapped 要透传：调用方需要知道 craft.json 是新建的还是已存在的
        return result.ok
          ? { ok: true, project: result.project, bootstrapped: result.bootstrapped === true }
          : { ok: false, errors: result.errors }
      }
      if (action === 'transition') {
        // 工程门：状态迁移要追加到某个工程的 audit/tasks.jsonl（project-init 是唯一例外，它会自举）
        const guard = await projectGuard(root)
        if (!guard.ok) return guard
        return transitionTask(root, {
          task_id: args?.taskId,
          from: args?.from,
          to: args?.to,
          run_id: args?.runId,
          actor: args?.actor,
          reason: args?.reason,
        })
      }
      if (action === 'status') {
        const audit = await readTaskAudit(root)
        const events = Array.isArray(audit.events) ? audit.events : []
        const last = events.length > 0 ? events[events.length - 1] : null
        // last_status 保持既有契约（按 task_id 的分布表），另外补两个单数指标。
        // 所有键都显式给值：undefined 会让宿主丢弃整条结果。
        return {
          ok: true,
          present: audit.present,
          last_status: audit.lastStatus ?? {},
          latest_status: typeof last?.to === 'string' ? last.to : null,
          latest_task_id: typeof last?.task_id === 'string' ? last.task_id : null,
          events: events.length,
          malformed: audit.malformed,
        }
      }
      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 project-init / transition / status` }
    },
  }
}

/** 工具一起给出 */
export function buildEngineTools() {
  return [requirementsTool(), specTool(), planTool(), editTool(), testTool(), reviewTool(), evidenceTool(), modeTool(), taskTool()]
}
