/**
 * Planning Engine（V2 文档 §31）。
 *
 * 文档要求：把任务拆成可执行步骤，**每步必须包含**
 * 任务 ID、任务目标、输入文件、输出文件、前置条件、依赖任务、风险等级、
 * 验证方式和预计 Token 预算；且**任务应尽量小型化、独立化，避免一次性修改大量文件**。
 *
 * 本模块是**校验器 + 拓扑排序器**，不生成计划（生成是模型的事）：
 *   · 九个字段缺一项就报错，不靠"通常都这样"补齐
 *   · 依赖指向不存在的步骤 → 报错；有环 → 报错并给出环上节点（否则执行顺序无解）
 *   · "小型化"落成可检查的数字：单步输出文件数上限（默认 5）
 *   · 拓扑排序给出可执行顺序，遇到环则拒绝给出顺序
 */

/** 每步必需字段（九个） */
export const STEP_FIELDS = Object.freeze([
  'id',
  'goal',
  'inputs',
  'outputs',
  'preconditions',
  'depends_on',
  'risk',
  'verification',
  'token_budget',
])

export const RISK_LEVELS = Object.freeze(['low', 'medium', 'high', 'critical'])

export const DEFAULT_LIMITS = Object.freeze({
  /** 「避免一次性修改大量文件」的机械阈值 */
  maxFilesPerStep: 5,
  maxSteps: 40,
  /** 单步 token 预算上限（避免一步吃掉整个会话） */
  maxTokenBudgetPerStep: 200000,
})

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const stringArray = (value) => Array.isArray(value) && value.every((item) => nonEmptyString(item))

/** 找出依赖环（返回环上的 id 序列；无环返回 []） */
export function findCycles(steps) {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const state = new Map() // 0=未访问 1=在栈上 2=已完成
  const stack = []
  const cycles = []

  const visit = (id) => {
    const current = state.get(id) ?? 0
    if (current === 2) return
    if (current === 1) {
      // 发现环：从栈上截取
      const start = stack.indexOf(id)
      cycles.push(stack.slice(start >= 0 ? start : 0).concat(id))
      return
    }
    state.set(id, 1)
    stack.push(id)
    const step = byId.get(id)
    const deps = Array.isArray(step?.depends_on) ? step.depends_on : []
    for (const dep of deps) {
      if (!byId.has(dep)) continue
      visit(dep)
    }
    stack.pop()
    state.set(id, 2)
  }

  for (const step of steps) visit(step.id)
  return cycles
}

/** 拓扑序（依赖在前）。有环时返回 null。 */
export function topologicalOrder(steps) {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const remaining = new Set(byId.keys())
  const order = []

  while (remaining.size > 0) {
    // 找出所有依赖都已在 order 里的步骤
    const ready = [...remaining].filter((id) => {
      const deps = byId.get(id)?.depends_on ?? []
      return deps.every((dep) => !remaining.has(dep) || !byId.has(dep))
    })
    if (ready.length === 0) return null // 环
    // 稳定排序：按 id 字典序，结果可复现
    ready.sort()
    for (const id of ready) {
      order.push(id)
      remaining.delete(id)
    }
  }

  return order
}

/**
 * 校验一份计划。
 * @param {object} plan `{ steps: [...] }`
 * @param {{ maxFilesPerStep?: number, maxSteps?: number, maxTokenBudgetPerStep?: number }} [limits]
 */
export function validatePlan(plan, limits = {}) {
  const config = { ...DEFAULT_LIMITS, ...limits }
  const errors = []
  const warnings = []

  if (!isPlainObject(plan)) {
    return {
      ok: false, errors: ['计划必须是对象'], warnings: [], order: null, cycles: [], steps: 0,
    }
  }
  if (!Array.isArray(plan.steps)) {
    return {
      ok: false, errors: ['plan.steps 必须是数组'], warnings: [], order: null, cycles: [], steps: 0,
    }
  }
  if (plan.steps.length === 0) {
    return {
      ok: false, errors: ['plan.steps 为空：没有任何可执行步骤'], warnings: [], order: null, cycles: [], steps: 0,
    }
  }
  if (plan.steps.length > config.maxSteps) {
    errors.push(`步骤数 ${plan.steps.length} 超过上限 ${config.maxSteps}：拆得太粗，先合并成更高层的里程碑`)
  }

  const ids = new Set()
  const normalized = []

  for (const [index, step] of plan.steps.entries()) {
    const label = isPlainObject(step) && nonEmptyString(step.id) ? step.id : `#${index + 1}`
    if (!isPlainObject(step)) { errors.push(`第 ${index + 1} 步不是对象`); continue }

    for (const field of STEP_FIELDS) {
      if (step[field] === undefined) errors.push(`${label}: 缺少 ${field}`)
    }

    if (step.id !== undefined) {
      if (!nonEmptyString(step.id)) errors.push(`${label}: id 必须是非空字符串`)
      else if (ids.has(step.id)) errors.push(`${label}: id 重复`)
      else ids.add(step.id)
    }
    if (step.goal !== undefined && !nonEmptyString(step.goal)) errors.push(`${label}: goal 必须是非空字符串`)

    for (const field of ['inputs', 'outputs', 'preconditions', 'depends_on']) {
      if (step[field] !== undefined && !stringArray(step[field])) {
        errors.push(`${label}: ${field} 必须是字符串数组（没有就写 []）`)
      }
    }
    if (Array.isArray(step.outputs)) {
      if (step.outputs.length === 0) errors.push(`${label}: outputs 为空：这一步不产出任何文件？`)
      else if (step.outputs.length > config.maxFilesPerStep) {
        errors.push(`${label}: 一步要改 ${step.outputs.length} 个文件，超过上限 ${config.maxFilesPerStep}`
          + '（§31 要求任务小型化、避免一次性修改大量文件）')
      }
    }

    if (step.risk !== undefined && !RISK_LEVELS.includes(step.risk)) {
      errors.push(`${label}: risk 必须是 ${RISK_LEVELS.join('/')}`)
    }
    if (step.verification !== undefined && !nonEmptyString(step.verification)) {
      errors.push(`${label}: verification 必须是非空字符串（怎么证明这一步做对了）`)
    }
    if (step.token_budget !== undefined) {
      if (!Number.isInteger(step.token_budget) || step.token_budget <= 0) {
        errors.push(`${label}: token_budget 必须是正整数`)
      } else if (step.token_budget > config.maxTokenBudgetPerStep) {
        errors.push(`${label}: token_budget ${step.token_budget} 超过单步上限 ${config.maxTokenBudgetPerStep}`)
      }
    }

    normalized.push(step)
  }

  // 依赖合法性
  for (const step of normalized) {
    const deps = Array.isArray(step.depends_on) ? step.depends_on : []
    for (const dep of deps) {
      if (!ids.has(dep)) errors.push(`${step.id}: depends_on 指向不存在的步骤 ${dep}`)
      if (dep === step.id) errors.push(`${step.id}: 不能依赖自己`)
    }
  }

  const cycles = findCycles(normalized)
  for (const cycle of cycles) {
    errors.push(`依赖成环：${cycle.join(' → ')}（顺序无解，必须拆开）`)
  }

  const order = cycles.length === 0 ? topologicalOrder(normalized) : null
  if (cycles.length === 0 && order === null) errors.push('拓扑排序失败：计划结构无法排序')

  // 非阻断提醒
  const highRisk = normalized.filter((step) => step.risk === 'high' || step.risk === 'critical')
  if (highRisk.length > 0) {
    warnings.push(`有 ${highRisk.length} 个高风险步骤（${highRisk.map((step) => step.id).join(', ')}）：执行前建议先开检查点`)
  }

  const ok = errors.length === 0
  return {
    ok,
    errors,
    warnings,
    order,
    cycles,
    steps: normalized.length,
    summary: ok
      ? {
        steps: normalized.length,
        order,
        total_token_budget: normalized.reduce((sum, step) => sum + (Number.isInteger(step.token_budget) ? step.token_budget : 0), 0),
        high_risk: highRisk.map((step) => step.id),
      }
      : null,
  }
}
