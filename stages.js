/**
 * 流水线状态机（八引擎串联，V2 文档第七章 + SKILL.md §0 开工顺序）。
 *
 * 为什么需要它：八个引擎齐备 ≠ 一条流水线。之前"顺序"只写在 SKILL.md 的文字里，
 * 模型跳步没有任何检查会发现。本模块把顺序变成**可判定的状态机**：
 * 每个阶段给出 `done / ready / blocked`，并明确列出缺什么。
 *
 * 三条设计约束：
 *   1. **只读**：不写 `craft.json`、不改工程文件。阶段推进由模型按结论执行并记录。
 *   2. **依赖磁盘事实**：阶段完成与否看盘上真有什么（spec.md / capture/ / evidence.jsonl），
 *      不看模型说"我做完了"。
 *   3. **判不了就 blocked 并说明**：不把"没检查"当成"通过"。
 */

import { validateRequirements } from './requirements.js'
import { validatePlan } from './plan.js'
import { validateSpec } from './spec.js'

/** 阶段定义：顺序即执行顺序 */
export const STAGES = Object.freeze([
  {
    id: 'requirements',
    title: '需求理解（§29）',
    engine: 'craft_requirements',
    produces: '结构化需求（goal/scope/inputs/outputs/environment/acceptance/open_questions）',
  },
  {
    id: 'spec',
    title: '行为规格（§30）',
    engine: 'craft_spec',
    produces: 'spec.md（十节，每节非空）',
  },
  {
    id: 'plan',
    title: '执行计划（§31）',
    engine: 'craft_plan',
    produces: 'plan.steps（九字段 + 无环 + 单步 ≤5 文件）',
  },
  {
    id: 'study',
    title: '观测取证（§32 探查 + capture/evidence）',
    engine: 'craft_explore',
    produces: 'capture/ 素材 + investigation/evidence.jsonl',
  },
  {
    id: 'build',
    title: '构建（§33 约束）',
    engine: 'craft_edit',
    produces: 'app/ 源码（改动范围须与 ticket 一致）',
  },
  {
    id: 'check',
    title: '检查（§34 测试 + §35 评审）',
    engine: 'craft_review',
    produces: '测试结论 + 八问评审',
  },
  {
    id: 'converge',
    title: '收敛（§36 检查点 + 项目门禁 G5）',
    engine: 'craft_checkpoint',
    produces: 'checks/round-<n>.json 与检查点记录',
  },
])

const blocker = (reason, remedy) => ({ reason, remedy })

/**
 * 评估流水线状态。**纯函数**：所有输入都显式传入，不读盘。
 *
 * @param {{
 *   facts?: object,
 *   requirements?: object,
 *   specText?: string | null,
 *   plan?: object,
 *   testsRun?: object | null,
 *   review?: object | null,
 *   gate?: { passed: boolean, failed?: string[] } | null,
 * }} input
 */
export function evaluatePipeline(input = {}) {
  const facts = input.facts ?? {}
  const stages = []
  const status = Object.create(null)

  const push = (id, computed, blockers = [], notes = []) => {
    status[id] = computed
    stages.push({ id, computed, blockers, notes })
  }

  // ① requirements
  if (input.requirements === undefined || input.requirements === null) {
    push('requirements', 'blocked', [
      blocker('没有结构化需求单', '调用 craft_requirements 生成并校验需求，再把结果传进来（或写入 craft.json.requirements）'),
    ])
  } else {
    const verdict = validateRequirements(input.requirements)
    if (verdict.canProceed) push('requirements', 'done')
    else if (verdict.status === 'needs_clarification') {
      push('requirements', 'blocked', [blocker('需求还有未澄清的歧义', `先问用户：${verdict.blockers.join('；')}`)])
    } else {
      push('requirements', 'blocked', [
        blocker(`需求不合格：${verdict.errors.slice(0, 3).join('；')}`, '补齐缺失字段后重新校验'),
      ])
    }
  }

  // ② spec
  if (typeof input.specText !== 'string' || input.specText.trim() === '') {
    push('spec', 'blocked', [
      blocker(facts.found?.spec === true ? 'spec.md 存在但没读到内容' : '没有 spec.md', '用 craft_spec action=template 生成骨架，补完后 action=validate'),
    ])
  } else {
    const verdict = validateSpec(input.specText)
    if (verdict.ok) push('spec', 'done')
    else {
      push('spec', 'blocked', [
        blocker(`规格十节不全：缺 ${verdict.missing.length} 节、空 ${verdict.empty.length} 节`, '补齐后重新 validate（注释占位不算写）'),
      ])
    }
  }

  // ③ plan
  if (input.plan === undefined || input.plan === null) {
    push('plan', 'blocked', [blocker('没有执行计划', '按 §31 拆步骤（每步九字段、单步输出 ≤5 个文件）后用 craft_plan 校验')])
  } else {
    const verdict = validatePlan(input.plan)
    if (verdict.ok) push('plan', 'done', [], verdict.warnings ?? [])
    else {
      push('plan', 'blocked', [
        blocker(`计划不合格：${verdict.errors.slice(0, 3).join('；')}`, '修正依赖关系与字段后重新校验'),
      ])
    }
  }

  // ④ study：看盘上是否真有观测材料
  const claims = Number.isFinite(facts.claims) ? facts.claims : 0
  const captures = Number.isFinite(facts.captures) ? facts.captures : 0
  if (captures > 0 && claims > 0) {
    push('study', 'done', [], [`capture ${captures} 个；evidence ${claims} 条`])
  } else {
    const missing = []
    if (captures === 0) missing.push('capture/ 为空')
    if (claims === 0) missing.push('investigation/evidence.jsonl 没有记录')
    push('study', 'blocked', [blocker(missing.join('、'), '先用 craft_explore 看清目标，再把观测写进 capture/ 与 evidence.jsonl')])
  }

  // ⑤ build：依赖 spec + plan，且 app/ 里真有产出
  const appFiles = Number.isFinite(facts.appFiles) ? facts.appFiles : 0
  if (appFiles > 0) {
    push('build', 'done', [], ['改动前先 craft_edit action=preflight（必须先有检查点）'])
  } else {
    push('build', 'ready', [], ['改动前先 craft_edit action=preflight（必须先有检查点）'])
  }

  // ⑥ check：需要测试结论与评审结论
  const testsOk = input.testsRun !== null && input.testsRun !== undefined && input.testsRun.ok === true
  const reviewDone = input.review !== null && input.review !== undefined
  if (!testsOk) {
    push('check', 'blocked', [blocker('没有通过的测试结论', '用 craft_test action=run 跑白名单内命令')])
  } else if (!reviewDone) {
    push('check', 'ready', [blocker('还没做八问评审', '用 craft_review 传入 testsRun 与 scanFindings')])
  } else {
    const failed = Number.isFinite(input.review.counts?.fail) ? input.review.counts.fail : 0
    if (failed > 0) {
      push('check', 'blocked', [blocker(`评审有 ${failed} 项失败`, '按评审结论修正后重跑测试与评审')])
    } else {
      push('check', 'done', [], [`unknown ${input.review.counts?.unknown ?? 0} 项需人工确认`])
    }
  }

  // ⑦ converge：以检查点与测试结论为准。
  // 项目门禁 G1–G5 已随 sie-core 一起移除（见 PROJECT_STATE R-42）：
  // 这里不再假装有门禁可跑，也不再指导调用一个不存在的工具。
  if (input.gate === null || input.gate === undefined) {
    push('converge', 'ready', [
      blocker(
        '还没有收敛记录',
        '用 craft_checkpoint action=record 标一个"测试通过"检查点；如外部另有门禁结论，可用 gate 参数传入',
      ),
    ])
  } else if (input.gate.passed === true) {
    push('converge', 'done', [], ['门禁通过；记得用 craft_checkpoint action=record 标"测试通过"'])
  } else {
    push('converge', 'blocked', [
      blocker(`门禁未通过：${(input.gate.failed ?? []).join(', ') || '见 craft_gate 输出'}`, '按门禁补救建议修正'),
    ])
  }

  // ── 级联：流水线不允许跳步 ──
  // 各阶段先按自身条件判定，然后按顺序传播：
  // 一旦某个阶段未完成，它之后的所有阶段都不可能是 done/ready —— 只能是 blocked。
  // （实测踩过：独立判定会让 spec 未完成时 plan 显示 done，等于默许跳步。）
  let frontier = null
  for (const item of stages) {
    const definition = STAGES.find((stage) => stage.id === item.id)
    const title = definition?.title ?? item.id
    if (frontier !== null) {
      item.computed = 'blocked'
      item.blockers = [
        blocker(`需要先完成「${frontier.title}」`, '流水线不允许跳步：按 stages 顺序逐个推进'),
        ...item.blockers,
      ]
      continue
    }
    if (item.computed !== 'done') frontier = { id: item.id, title }
  }
  for (const item of stages) status[item.id] = item.computed

  const nextStage = STAGES.find((stage) => status[stage.id] !== 'done') ?? null
  const allDone = nextStage === null

  return {
    stages: STAGES.map((stage) => ({
      id: stage.id,
      title: stage.title,
      engine: stage.engine,
      produces: stage.produces,
      status: status[stage.id],
      blockers: stages.find((item) => item.id === stage.id)?.blockers ?? [],
      notes: stages.find((item) => item.id === stage.id)?.notes ?? [],
    })),
    next: nextStage === null ? null : { id: nextStage.id, title: nextStage.title, engine: nextStage.engine },
    allDone,
    counts: {
      done: Object.values(status).filter((value) => value === 'done').length,
      ready: Object.values(status).filter((value) => value === 'ready').length,
      blocked: Object.values(status).filter((value) => value === 'blocked').length,
    },
    note: allDone
      ? '七个阶段全部完成。'
      : '这是**只读**评估：本模块不推进阶段、不改你的工程文件。按 next 给出的引擎继续。',
  }
}
