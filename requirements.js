/**
 * 需求理解模块（V2 文档 §29）。
 *
 * 文档要求：把自然语言转成**结构化需求**，提取目标、功能范围、输入、输出、
 * 运行环境、技术限制、安全要求和验收条件；
 * **遇到关键歧义时必须询问用户，不得擅自扩大需求范围**。
 *
 * 本模块不"理解"自然语言——那由模型做。它负责**把结构钉死**：
 *   · 缺字段就拒（不能靠想象补齐）
 *   · 有未澄清的歧义就拒（`open_questions` 非空 → canProceed: false）
 *   · 范围必须显式写"不做什么"（`scope.exclude` 必须存在，可以为空数组但要声明）
 *
 * 第三条是防"擅自扩大范围"的机械手段：没写 exclude 的需求单，无法证明作者
 * 想过边界在哪。
 */

/** 必需字段。缺任一即 invalid。 */
export const REQUIRED_FIELDS = Object.freeze([
  'goal',
  'scope',
  'inputs',
  'outputs',
  'environment',
  'acceptance',
  'open_questions',
])

/** 可选字段（给了就校验格式） */
export const OPTIONAL_FIELDS = Object.freeze(['constraints', 'security', 'notes'])

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

const stringArray = (value) => Array.isArray(value) && value.every((item) => nonEmptyString(item))

/**
 * 校验一份结构化需求。
 *
 * @param {object} requirements
 * @returns {{
 *   ok: boolean,
 *   status: 'ready' | 'needs_clarification' | 'invalid',
 *   canProceed: boolean,
 *   missing: string[],
 *   errors: string[],
 *   blockers: string[],
 *   summary: object | null
 * }}
 */
export function validateRequirements(requirements) {
  const missing = []
  const errors = []
  const blockers = []

  if (!isPlainObject(requirements)) {
    return {
      ok: false,
      status: 'invalid',
      canProceed: false,
      missing: [...REQUIRED_FIELDS],
      errors: ['需求必须是一个对象'],
      blockers: ['需求不是一个对象，无法判定'],
      summary: null,
    }
  }

  for (const field of REQUIRED_FIELDS) {
    if (requirements[field] === undefined) missing.push(field)
  }

  // 目标
  if (requirements.goal !== undefined) {
    if (!nonEmptyString(requirements.goal)) errors.push('goal 必须是非空字符串')
    else if (requirements.goal.trim().length < 8) errors.push('goal 过短（少于 8 字）：无法据此判断范围')
  }

  // 范围：include 非空，exclude 必须显式存在
  if (requirements.scope !== undefined) {
    if (!isPlainObject(requirements.scope)) {
      errors.push('scope 必须是 {include, exclude} 对象')
    } else {
      if (!stringArray(requirements.scope.include) || requirements.scope.include.length === 0) {
        errors.push('scope.include 必须是非空字符串数组')
      }
      if (requirements.scope.exclude === undefined) {
        errors.push('scope.exclude 必须显式声明（不做什么；可以为空数组，但不能省略）')
      } else if (!stringArray(requirements.scope.exclude)) {
        errors.push('scope.exclude 必须是字符串数组')
      }
    }
  }

  // 输入 / 输出
  for (const field of ['inputs', 'outputs']) {
    if (requirements[field] !== undefined && !stringArray(requirements[field])) {
      errors.push(`${field} 必须是字符串数组`)
    }
  }
  if (Array.isArray(requirements.inputs) && requirements.inputs.length === 0) {
    errors.push('inputs 为空：至少要说明拿什么当输入')
  }
  if (Array.isArray(requirements.outputs) && requirements.outputs.length === 0) {
    errors.push('outputs 为空：至少要说明产出什么')
  }

  // 运行环境
  if (requirements.environment !== undefined) {
    if (!isPlainObject(requirements.environment)) errors.push('environment 必须是对象')
    else if (!nonEmptyString(requirements.environment.runtime)) {
      errors.push('environment.runtime 必须说明运行环境（例如 node >= 20 / 浏览器）')
    }
  }

  // 验收条件
  if (requirements.acceptance !== undefined) {
    if (!Array.isArray(requirements.acceptance) || requirements.acceptance.length === 0) {
      errors.push('acceptance 必须是非空数组：没有验收条件就无法判断做完了没有')
    } else {
      for (const [index, item] of requirements.acceptance.entries()) {
        if (typeof item === 'string') {
          if (!nonEmptyString(item)) errors.push(`acceptance[${index}] 是空字符串`)
          continue
        }
        if (!isPlainObject(item)) {
          errors.push(`acceptance[${index}] 必须是字符串或 {criterion} 对象`)
          continue
        }
        if (!nonEmptyString(item.criterion)) errors.push(`acceptance[${index}].criterion 必须是非空字符串`)
      }
    }
  }

  // 歧义：非空即必须问用户
  if (requirements.open_questions !== undefined) {
    if (!Array.isArray(requirements.open_questions)) {
      errors.push('open_questions 必须是数组（没有就写 []）')
    } else if (requirements.open_questions.length > 0) {
      for (const [index, question] of requirements.open_questions.entries()) {
        if (!nonEmptyString(question)) errors.push(`open_questions[${index}] 是空字符串`)
      }
      blockers.push(
        `还有 ${requirements.open_questions.length} 个未澄清问题：必须先问用户（§29 明确要求"遇到关键歧义时必须询问用户"）。`
        + '把答案写回需求后清空 open_questions 才可继续。',
      )
    }
  }

  // 可选字段格式
  for (const field of ['constraints', 'security']) {
    if (requirements[field] !== undefined && !stringArray(requirements[field])) {
      errors.push(`${field} 必须是字符串数组`)
    }
  }

  const invalid = missing.length > 0 || errors.length > 0
  const needsClarification = !invalid && blockers.length > 0
  const status = invalid ? 'invalid' : needsClarification ? 'needs_clarification' : 'ready'
  const canProceed = status === 'ready'

  return {
    ok: canProceed,
    status,
    canProceed,
    missing,
    errors,
    blockers,
    summary: canProceed
      ? {
        goal: requirements.goal.trim(),
        include: requirements.scope.include,
        exclude: requirements.scope.exclude,
        inputs: requirements.inputs,
        outputs: requirements.outputs,
        acceptance: requirements.acceptance.length,
        constraints: Array.isArray(requirements.constraints) ? requirements.constraints : [],
        security: Array.isArray(requirements.security) ? requirements.security : [],
      }
      : null,
  }
}
