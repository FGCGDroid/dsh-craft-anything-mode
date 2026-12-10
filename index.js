/**
 * dsh-craft-anything-mode —— Host 插件半侧
 *
 * 把 `skills/craft-anything/SKILL.md §0.1` 的 G1–G5 从**文本门禁**变成**可执行检查**：
 * 读盘上的 craft 工程目录，把事实装配成 `@local/dsh-sie-core` 的 project 形状，
 * 交给 core 的 `DEFAULT_GATES` 判定。
 *
 * 三条自我约束：
 *   1. **core 是可选依赖**：用 `ctx.get('dshSieCore')` 惰性取，取不到就给可操作的报错，
 *      绝不让 craft 因为缺 core 而挂载失败（craft 本来是可以单独用的声明式预设）。
 *   2. **只判可判的**：能从盘上结构确定的才判；判不了的写进 `not_decidable`，
 *      **不当成通过**。
 *   3. **不写任何文件**：纯读，避免把"检查"变成"改状态"。
 */

import { readFile, readdir, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'

import { DEFAULT_EXCLUDES, LIMITS, explore } from './explore.js'
import { createCheckpointManager } from './checkpoint.js'
import { buildEngineTools } from './tools.js'
import { STAGES, evaluatePipeline } from './stages.js'
import { wrapTool, stripBom } from './boundary.js'
import { resolveRoot } from './root.js'

// 库出口：其它包可直接取六个引擎工具定义
export { buildEngineTools } from './tools.js'

export const name = 'dsh-craft-anything-mode'

/**
 * 硬依赖 `tools`：Cordis 规定**访问某个 Service 必须在 inject 里声明它**，
 * 否则运行期报 `cannot get property "tools" without inject`（实测踩过两次）。
 *
 * 注意区分两件事：
 *   · `inject` 声明的是**必需**服务——缺了插件就不该挂载。
 *   · `dshSieCore`（共享核心门禁）是**可选**的：用 `ctx.get('dshSieCore')` 惰性取，
 *     取不到时 craft_gate 会给出可操作报错，**不影响本预设单独可用**。
 *     所以它绝不进 inject。
 */
export const inject = ['tools']


/** 净室红线：这些扩展名属于"源码类素材"，出现即违反 G4 */
const SOURCE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.map', '.bundle',
  '.smali', '.class', '.jar', '.dex', '.apk', '.aar',
  '.java', '.kt', '.swift', '.cs', '.go', '.rs', '.py',
])

const CONFIDENCES = new Set(['observed', 'derived', 'inferred'])

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

async function readTextIfExists(path) {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function listFiles(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
  } catch {
    return null
  }
}

/** 把 capture/ 下的文件按扩展名归类 */
export function classifyCapture(name) {
  const ext = extname(name).toLowerCase()
  if (ext === '.map') return 'map'
  if (name.includes('.bundle.')) return 'bundle'
  if (SOURCE_EXTENSIONS.has(ext)) {
    return ['.smali', '.class', '.jar', '.dex', '.apk', '.aar'].includes(ext) ? 'decompiled' : 'source'
  }
  return 'observation'
}

/** 从 spec.md 里抽"引用 ev 的规则行" */
export function extractSpecRules(markdown) {
  if (typeof markdown !== 'string' || markdown === '') return []
  const rules = []
  for (const [index, raw] of markdown.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const refs = [...line.matchAll(/\b(ev-\d{1,6})\b/g)].map((match) => match[1])
    if (refs.length === 0) continue
    rules.push({ id: `spec-${index + 1}`, line: index + 1, evidenceRefs: [...new Set(refs)] })
  }
  return rules
}

/** 解析 investigation/evidence.jsonl */
export function parseEvidenceJsonl(text) {
  const claims = []
  const malformed = []
  if (typeof text !== 'string') return { claims, malformed, present: false }
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (line === '') continue
    try {
      const record = JSON.parse(line)
      if (!isPlainObject(record)) {
        malformed.push({ line: index + 1, reason: '不是对象' })
        continue
      }
      claims.push({
        id: record.id,
        confidence: record.confidence,
        coverage: record.coverage,
        line: index + 1,
      })
    } catch (error) {
      malformed.push({ line: index + 1, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return { claims, malformed, present: true }
}

/**
 * 判定词 → 布尔。
 *
 * 依据真实工程观测到的词表（复刻模式使用/procreate/checks/round-*.json）：
 *   pass(67) / pass_after_fix(4) / pass_with_note(2) / pass_with_residual(1)
 *   / pass_layout_partial_mapping(1) / equivalent(1) / partial(1) / placeholder(1)
 *
 * 于是规则定为：以 `pass` 开头的都算通过（作者用前缀表达"通过但带注释"）；
 * 明确的失败词与非通过词算 false；其余返回 undefined —— **不猜**，
 * 让门禁把"无法解释的判定"报出来，而不是静默当成通过或失败。
 */
const FAIL_VERDICTS = new Set(['fail', 'failed', 'mismatch', 'mismatched', 'mismatches', 'not_matched'])
const NON_PASS_VERDICTS = new Set(['partial', 'placeholder', 'unknown', 'skipped', 'todo', 'blocked'])

export function verdictToMatched(verdict) {
  if (typeof verdict !== 'string') return undefined
  const key = verdict.trim().toLowerCase()
  if (key === '') return undefined
  if (FAIL_VERDICTS.has(key) || NON_PASS_VERDICTS.has(key)) return false
  if (key === 'equivalent' || key === 'ok') return true
  if (key.startsWith('pass')) return true
  return undefined
}

/** 把 checks/round-<n>.json 规范化为 core 需要的形状 */
export function normalizeChecks(entries) {
  const rounds = []
  const unparsed = []
  for (const { file, text } of entries) {
    const fromName = Number((file.match(/round-(\d+)/) ?? [])[1])
    let data
    try {
      data = JSON.parse(text)
    } catch (error) {
      unparsed.push({ file, reason: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    const items = Array.isArray(data?.items) ? data.items
      : Array.isArray(data?.checks) ? data.checks
        : Array.isArray(data) ? data
          : null
    if (items === null) {
      unparsed.push({ file, reason: '找不到 items / checks 数组' })
      continue
    }
    rounds.push({
      round: Number.isInteger(data?.round) ? data.round : (Number.isFinite(fromName) ? fromName : NaN),
      items: items.map((item) => (isPlainObject(item)
        ? {
          // 真实形状：{id, item, expected, actual, verdict, severity, evidence}
          // 兼容形状：{name, matched, value, unit}
          name: item.name ?? item.check ?? item.item ?? item.id,
          matched: typeof item.matched === 'boolean'
            ? item.matched
            : typeof item.pass === 'boolean' ? item.pass : verdictToMatched(item.verdict),
          value: item.value ?? item.measured,
          unit: item.unit,
          verdict: typeof item.verdict === 'string' ? item.verdict : undefined,
        }
        : { name: undefined, matched: undefined, value: item, unit: undefined })),
    })
  }
  return { rounds, unparsed }
}

/**
 * 读一个 craft 工程目录，产出 core 能吃的 project + 解析情况。
 * 纯读：不创建、不修改任何文件。
 */
export async function readProject(projectPath) {
  const root = resolve(projectPath)
  const found = {}
  const notDecidable = []

  const craftText = await readTextIfExists(join(root, 'craft.json'))
  let craft = null
  if (craftText === null) {
    found.craftState = 'missing'
    notDecidable.push({ item: 'craft.json', reason: '文件不存在，无法判定 G1 模式' })
  } else {
    try {
      // BOM-safe：Windows 上写出的 craft.json 常带 BOM，裸 parse 会把好文件判成损坏
      craft = JSON.parse(stripBom(craftText))
      found.craft = true
      found.craftState = 'ok'
    } catch (error) {
      found.craftState = 'malformed'
      notDecidable.push({ item: 'craft.json', reason: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` })
    }
  }

  const specText = await readTextIfExists(join(root, 'spec.md'))
  found.spec = specText !== null
  const specRules = extractSpecRules(specText ?? '')

  const evidenceText = await readTextIfExists(join(root, 'investigation', 'evidence.jsonl'))
  const evidence = parseEvidenceJsonl(evidenceText)
  found.evidence = evidence.present

  const captureNames = await listFiles(join(root, 'capture'))
  found.capture = captureNames !== null
  const captures = (captureNames ?? []).map((fileName) => ({ path: join(root, 'capture', fileName), kind: classifyCapture(fileName) }))

  const checkNames = (await listFiles(join(root, 'checks'))) ?? []
  const checkEntries = []
  for (const fileName of checkNames.filter((entry) => entry.endsWith('.json'))) {
    const text = await readTextIfExists(join(root, 'checks', fileName))
    if (text !== null) checkEntries.push({ file: fileName, text })
  }
  const checks = normalizeChecks(checkEntries)
  found.checks = checkNames.length > 0

  // G2 只能部分判定：能校验"spec 引用的 ev 是否真实存在"，不能读语义
  const evidenceIds = new Set(evidence.claims.map((claim) => claim.id).filter(Boolean))
  const referenced = [...new Set(specRules.flatMap((rule) => rule.evidenceRefs))]
  const dangling = referenced.filter((ref) => !evidenceIds.has(ref))

  return {
    root,
    craft,
    project: {
      mode: craft?.mode,
      spec: specText === null ? null : { rules: specRules },
      claims: evidence.claims,
      captures,
      checks: checks.rounds,
    },
    facts: {
      found,
      craftMode: craft?.mode ?? null,
      craftStage: craft?.stage ?? null,
      specRuleLines: specRules.length,
      specReferencedEvidence: referenced.length,
      danglingEvidenceRefs: dangling,
      claims: evidence.claims.length,
      malformedEvidenceLines: evidence.malformed,
      captures: captures.length,
      sourceLikeCaptures: captures.filter((item) => ['source', 'bundle', 'map', 'decompiled'].includes(item.kind)).length,
      checkRounds: checks.rounds.length,
      unparsedChecks: checks.unparsed,
    },
    notDecidable,
  }
}

/** Repository Explorer（§32）：只看不改，排除规则可配置 */
export function exploreToolDefinition() {
  return {
    name: 'craft_explore',
    description:
      '仓库探查（V2 §32）：给出目录构成、文件类型分布、入口文件候选、测试文件、配置文件，可选提取代码符号。'
      + `默认排除 ${DEFAULT_EXCLUDES.slice(0, 8).join('/')} 等目录（含 .ssh/.aws 等凭据目录），可用 exclude 追加。`
      + `不跟随符号链接；上限 ${LIMITS.maxFiles} 个文件 / 单文件 ${Math.round(LIMITS.maxFileBytes / 1024)} KB / 深度 ${LIMITS.maxDepth}。`
      + '纯只读：不创建、不修改、不删除任何文件。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要探查的目录，默认当前工作目录。' },
        exclude: {
          type: 'array',
          items: { type: 'string' },
          description: '额外排除的目录名，例如 ["fixtures","generated"]。',
        },
        withSymbols: { type: 'boolean', description: '是否提取代码符号（函数/类/接口/导出常量）。默认 false。' },
        withDependencies: {
          type: 'boolean',
          description: '是否识别依赖关系（内部 import 边、外部包、内建模块、循环依赖）。'
            + '**正则级，confidence 标 low**：动态加载与非字面量说明符不在图内。默认 false。',
        },
        maxFiles: { type: 'integer', minimum: 1, maximum: 20000, description: `文件数上限，默认 ${LIMITS.maxFiles}。` },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, context) {
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root
      const exclude = Array.isArray(args?.exclude) ? args.exclude.filter((item) => typeof item === 'string') : []
      try {
        const result = await explore(root, {
          exclude,
          withSymbols: args?.withSymbols === true,
          withDependencies: args?.withDependencies === true,
          ...(Number.isInteger(args?.maxFiles) ? { maxFiles: args.maxFiles } : {}),
        })
        return { ok: true, tool: 'dsh-craft-anything-mode/explore', ...result }
      } catch (error) {
        return { ok: false, error: `探查失败：${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}

/** Checkpoint Manager（§36）：记录与比较，绝不改动工作树 */
export function checkpointToolDefinition(deps = {}) {
  const manager = deps.manager ?? createCheckpointManager(deps.run === undefined ? {} : { run: deps.run })

  return {
    name: 'craft_checkpoint',
    description:
      '检查点（V2 §36）：记录 HEAD/分支/工作树状态与摘要，或比较两个检查点给出变更文件清单。'
      + '**只读**：只允许 rev-parse/status/diff/log/show/ls-files，绝不会 commit/add/reset/checkout/stash/clean/push。'
      + 'action=record 记一个检查点；action=compare 比较两次（返回 added/removed/modified 与恢复说明）'
      + '；action=status 看 git 是否可用。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['record', 'compare', 'status'], description: '要执行的动作。' },
        path: { type: 'string', description: 'git 仓库根目录，默认当前工作目录。' },
        label: { type: 'string', description: 'record 时的检查点标签，例如 "修改前"/"测试通过"。' },
        before: { type: 'object', additionalProperties: true, description: 'compare 的起始检查点（record 的返回对象）。' },
        after: { type: 'object', additionalProperties: true, description: 'compare 的结束检查点（可省略：省略时现场 record 一份再比）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, context) {
      const action = typeof args?.action === 'string' ? args.action : ''
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root

      if (action === 'status') {
        const status = await manager.status(root)
        return { ok: true, tool: 'dsh-craft-anything-mode/checkpoint', root, ...status }
      }

      if (action === 'record') {
        try {
          const checkpoint = await manager.record(root, args?.label)
          return { ok: true, tool: 'dsh-craft-anything-mode/checkpoint', root, checkpoint }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }

      if (action === 'compare') {
        const before = args?.before
        if (before === null || typeof before !== 'object') {
          return { ok: false, error: 'compare 需要 before（先调用 action=record 取得检查点对象）' }
        }
        try {
          const after = args?.after !== undefined && args.after !== null
            ? args.after
            : await manager.record(root, 'compare:after')
          return { ok: true, tool: 'dsh-craft-anything-mode/checkpoint', root, ...manager.compare(before, after) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }

      return { ok: false, error: `未知 action：${JSON.stringify(args?.action)}；可用 record / compare / status` }
    },
  }
}

/** 数一个目录下的文件（有上限，防大仓库拖慢） */
async function countFiles(dir, limit = 500) {
  let total = 0
  const walk = async (current, depth) => {
    if (total >= limit || depth > 6) return
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (total >= limit) return
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        await walk(join(current, entry.name), depth + 1)
        continue
      }
      if (entry.isFile()) total += 1
    }
  }
  await walk(dir, 0)
  return total
}

/** 流水线状态机（八引擎串联）：只读评估，不推进阶段、不改工程文件 */
export function pipelineToolDefinition() {
  return {
    name: 'craft_run',
    description:
      '流水线总览（八引擎串联）：按顺序评估 七个阶段（需求/规格/计划/取证/构建/检查/收敛），'
      + '给出每个阶段 done/ready/blocked、缺什么、以及**下一步该用哪个引擎**。'
      + '阶段完成与否**看盘上事实**（spec.md / capture/ / evidence.jsonl / app/），不看声称。'
      + '**严格顺序**：上游未完成时下游一律 blocked（不允许跳步）。'
      + '纯只读：不写 craft.json、不改任何工程文件。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'advance'],
          description: 'status 只评估（默认）；advance 在满足条件时把阶段写回 craft.json.stage（需 confirmWrite:true）。',
        },
        path: { type: 'string', description: 'craft 工程根目录，默认当前工作目录。' },
        stage: { type: 'string', description: 'advance 的目标阶段 id：requirements/spec/plan/study/build/check/converge。' },
        confirmWrite: { type: 'boolean', description: 'advance 必须显式置 true 才会写 craft.json。' },
        requirements: { type: 'object', additionalProperties: true, description: '结构化需求（§29 通过的对象）。' },
        plan: { type: 'object', additionalProperties: true, description: '执行计划（§31 通过的对象）。' },
        testsRun: { type: 'object', additionalProperties: true, description: '测试结论（craft_test 的返回）。' },
        review: { type: 'object', additionalProperties: true, description: '评审结论（craft_review 的返回）。' },
        gate: { type: 'object', additionalProperties: true, description: '项目门禁结论（craft_gate 的返回）。' },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, context) {
      const rootVerdict = resolveRoot(args, context)
      if (!rootVerdict.ok) return rootVerdict
      const root = rootVerdict.root

      let info
      try {
        info = await readProject(root)
      } catch (error) {
        return { ok: false, error: `读取工程目录失败：${error instanceof Error ? error.message : String(error)}` }
      }

      let specText = null
      try {
        specText = await readFile(join(root, 'spec.md'), 'utf8')
      } catch {
        specText = null
      }

      const appFiles = await countFiles(join(root, 'app'))
      const result = evaluatePipeline({
        facts: {
          found: info.facts.found,
          claims: info.facts.claims,
          captures: info.facts.captures,
          appFiles,
        },
        requirements: args?.requirements,
        specText,
        plan: args?.plan,
        testsRun: args?.testsRun ?? null,
        review: args?.review ?? null,
        gate: args?.gate ?? null,
      })

      // advance：把阶段写回 craft.json.stage。
      // 三条硬约束：必须显式确认、目标阶段必须存在、**只能推进到已满足条件的位置**（不许跳步）。
      if (args?.action === 'advance') {
        if (args?.confirmWrite !== true) {
          return { ok: false, error: 'advance 需要显式 confirmWrite:true（会写你的 craft.json）' }
        }

        const target = typeof args?.stage === 'string' ? args.stage : ''
        const stageIndex = STAGES.findIndex((stage) => stage.id === target)
        if (stageIndex === -1) {
          return { ok: false, error: `未知阶段：${JSON.stringify(args?.stage)}；可用 ${STAGES.map((stage) => stage.id).join(' / ')}` }
        }

        const orderingError = result.stages
          .slice(0, stageIndex)
          .filter((stage) => stage.status !== 'done')
          .map((stage) => `${stage.id}（${stage.status}）`)
        if (orderingError.length > 0) {
          return {
            ok: false,
            error: `不能跳到「${target}」：上游未完成 ${orderingError.join('、')}（§31/SKILL 要求按顺序推进）`,
            next: result.next,
            stages: result.stages,
          }
        }

        const craftPath = join(root, 'craft.json')
        let raw
        try {
          raw = await readFile(craftPath, 'utf8')
        } catch {
          return { ok: false, error: `${craftPath} 不存在：先建立工程再推进阶段` }
        }

        let record
        try {
          record = JSON.parse(raw)
        } catch (error) {
          return { ok: false, error: `craft.json 不是合法 JSON，拒绝改动：${error instanceof Error ? error.message : String(error)}` }
        }
        if (record === null || typeof record !== 'object' || Array.isArray(record)) {
          return { ok: false, error: 'craft.json 顶层不是对象，拒绝改动' }
        }

        const previous = typeof record.stage === 'string' ? record.stage : null
        record.stage = target
        try {
          await writeFile(craftPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
        } catch (error) {
          return { ok: false, error: `写回失败：${error instanceof Error ? error.message : String(error)}` }
        }

        return {
          ok: true,
          root,
          advanced: { from: previous, to: target },
          written: craftPath,
          next: result.stages[stageIndex + 1]?.id ?? null,
          note: '只改了 craft.json.stage，其它字段原样保留。阶段推进仍以盘上事实为准：下次 status 会重新评估。',
        }
      }

      // 先核对 root 再往下走：project_found=false 说明这个 root 下没有 craft.json，
      // 别继续按阶段推进（root 的来源见 root.js 的 resolveRoot，缺失时整条调用返回 ROOT_UNRESOLVED）。
      return {
        ok: true,
        root,
        project_found: info.facts.found.craft === true,
        craft_json_state: info.facts.found.craftState ?? 'unknown',
        appFiles,
        facts: info.facts,
        ...result,
      }
    },
  }
}
/**
 * 取当前会话的工作目录（DSH 的 workingDirectory 服务）。
 *
 * 实测：context 里没有 cwd / workspace 任何候选字段（craft_run 返回 tried: []）。
 * 宿主的正确入口是 workingDirectory.get(session) / ensure(agent)，
 * 而"当前正在执行的 Agent"由 agents.currentInitiator() 给出。
 */
async function sessionDirectory(ctx) {
  try {
    const wd = ctx.get('workingDirectory')
    if (!wd) return null

    const agents = ctx.get('agents')
    const agent = typeof agents?.currentInitiator === 'function' ? agents.currentInitiator() : undefined

    if (agent) {
      const session = agent.session ?? agent
      try {
        const dir = typeof wd.get === 'function' ? wd.get(session) : undefined
        if (typeof dir === 'string' && dir !== '') return dir
      } catch {
        // get 需要完整的 Session 形状；失败就试 ensure
      }
      try {
        if (typeof wd.ensure === 'function') {
          const dir = await wd.ensure(agent)
          if (typeof dir === 'string' && dir !== '') return dir
        }
      } catch {
        // 继续兜底
      }
    }

    if (typeof wd.defaultDirectory === 'string' && wd.defaultDirectory !== '') return wd.defaultDirectory
    return null
  } catch {
    return null
  }
}

/** 包一层：缺 path 时把会话目录注入 context.__root，供 resolveRoot 使用 */
function withSessionRoot(definition, ctx) {
  if (!definition || typeof definition.execute !== 'function') return definition
  return {
    ...definition,
    async execute(args, context) {
      const base = context !== null && typeof context === 'object' ? context : {}
      const missing = args?.path === undefined || (typeof args.path === 'string' && args.path.trim() === '')
      if (missing) {
        const dir = await sessionDirectory(ctx)
        if (dir !== null) {
          return definition.execute(args, { ...base, __root: { path: dir, source: 'host:workingDirectory' } })
        }
      }
      return definition.execute(args, base)
    },
  }
}

export function apply(ctx) {
  // 对外登记服务：深锻合集（dsh-forge）用 `ctx.get('<包名>')` 探测产品能力
  // （它自己的 patch 里 OPTIONAL_PRODUCTS = [dsh-rea-workbench, dsh-craft-anything-mode]）。
  // 我们原先只注册工具、从不 provide，于是它的 `forge action=products` 永远报 false——
  // 不是包没装，是没人应答。登记失败不影响本插件（工具照常注册）。
  try {
    ctx.provide?.(name, Object.freeze({
      name,
      presets: ['craft'],
      tools: [
        'craft_explore', 'craft_checkpoint', 'craft_run',
        'craft_requirements', 'craft_spec', 'craft_plan', 'craft_edit',
        'craft_test', 'craft_review', 'craft_evidence', 'craft_mode', 'craft_task',
      ],
      note: '净室复刻预设 + 12 个工具。策略层只做判定与阻断，不是沙箱：文件读写、命令执行、网络仍由宿主约束。',
    }))
  } catch (error) {
    ctx.logger?.warn?.('%s: 服务登记失败（不影响工具）：%s', name, error instanceof Error ? error.message : String(error))
  }

  // 一律经 wrapTool 过边界：剥 undefined / 保证 JSON 可序列化。
  // 少了这一层，带 undefined 的返回会被宿主整条丢弃（实测：craft_mode / craft_checkpoint / craft_task）。
  ctx.effect(() => ctx.tools.register(withSessionRoot(wrapTool(exploreToolDefinition()), ctx)))
  ctx.effect(() => ctx.tools.register(withSessionRoot(wrapTool(checkpointToolDefinition()), ctx)))
  ctx.effect(() => ctx.tools.register(withSessionRoot(wrapTool(pipelineToolDefinition()), ctx)))
  // §29 / §30 / §31 / §33 / §34 / §35 / §5.2 / CRAFT-F-003 / §4.1 九个引擎工具
  for (const definition of buildEngineTools()) {
    ctx.effect(() => ctx.tools.register(withSessionRoot(wrapTool(definition), ctx)))
  }
  ctx.logger?.info?.(
    '%s: 就绪（12 个工具：craft_explore / craft_checkpoint / craft_run / craft_requirements / craft_spec / craft_plan / craft_edit / craft_test / craft_review / craft_evidence / craft_mode / craft_task）',
    name,
  )
}

export default { name, inject, apply }
