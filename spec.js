/**
 * Specification Engine（V2 文档 §30）。
 *
 * 文档要求：生成正式技术规格文件（建议 `docs/specs/`），**每份必须包含**
 * 项目目标、功能清单、非功能需求、架构设计、数据结构、接口设计、
 * 安全要求、测试要求、验收标准、风险和限制。
 *
 * 本模块做两件事：
 *   1. `renderSpecTemplate()` —— 从结构化需求生成骨架（**不写盘**，写盘由工具层显式确认）
 *   2. `validateSpec()` —— 校验一份 spec.md 是否十节齐备且每节非空
 *
 * 为什么"每节非空"是硬要求：空节等于没写，而"看起来有十节"最容易被误认为合规。
 */

/** 文档点名的十节，顺序即模板顺序 */
export const SPEC_SECTIONS = Object.freeze([
  { key: 'goal', title: '项目目标', hint: '要解决什么问题、做到什么程度算达成' },
  { key: 'features', title: '功能清单', hint: '逐条列出要做的事，可编号' },
  { key: 'nonFunctional', title: '非功能需求', hint: '性能、兼容性、可用性、可维护性' },
  { key: 'architecture', title: '架构设计', hint: '模块划分、数据流、外部依赖' },
  { key: 'dataStructures', title: '数据结构', hint: '核心对象与字段；持久化形态' },
  { key: 'interfaces', title: '接口设计', hint: '对外暴露的函数/HTTP/CLI 及其契约' },
  { key: 'security', title: '安全要求', hint: '权限、输入校验、凭据处理、网络边界' },
  { key: 'testing', title: '测试要求', hint: '单测/集成/静态检查的覆盖与命令' },
  { key: 'acceptance', title: '验收标准', hint: '可判定的完成条件，逐条可勾选' },
  { key: 'risks', title: '风险和限制', hint: '已知风险、不做的事、外部约束' },
])

const headingPattern = (title) => new RegExp(`^#{1,6}\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`)

/**
 * 从结构化需求渲染规格骨架。
 * @param {object} requirements 已通过 §29 校验的需求
 * @param {{ title?: string }} [options]
 */
export function renderSpecTemplate(requirements, options = {}) {
  const title = typeof options.title === 'string' && options.title.trim() !== ''
    ? options.title.trim()
    : (typeof requirements?.goal === 'string' ? requirements.goal.trim() : '未命名规格')

  const lines = [`# 行为规格：${title}`, '']

  const goal = typeof requirements?.goal === 'string' ? requirements.goal.trim() : ''
  lines.push(`## ${SPEC_SECTIONS[0].title}`, '', goal === '' ? '<!-- 待补充 -->' : goal, '')

  const features = Array.isArray(requirements?.outputs) ? requirements.outputs : []
  lines.push(`## ${SPEC_SECTIONS[1].title}`, '')
  lines.push(...(features.length === 0 ? ['<!-- 待补充 -->'] : features.map((item, index) => `${index + 1}. ${item}`)))
  lines.push('')

  lines.push(`## ${SPEC_SECTIONS[2].title}`, '', '<!-- 待补充：性能/兼容性/可用性 -->', '')

  const env = requirements?.environment
  lines.push(`## ${SPEC_SECTIONS[3].title}`, '')
  if (env !== null && typeof env === 'object' && typeof env.runtime === 'string') {
    lines.push(`- 运行环境：${env.runtime}`)
  } else {
    lines.push('<!-- 待补充 -->')
  }
  lines.push('')

  lines.push(`## ${SPEC_SECTIONS[4].title}`, '', '<!-- 待补充：核心对象与字段 -->', '')
  lines.push(`## ${SPEC_SECTIONS[5].title}`, '', '<!-- 待补充：对外接口与契约 -->', '')

  const security = Array.isArray(requirements?.security) ? requirements.security : []
  lines.push(`## ${SPEC_SECTIONS[6].title}`, '')
  lines.push(...(security.length === 0 ? ['<!-- 待补充 -->'] : security.map((item) => `- ${item}`)))
  lines.push('')

  lines.push(`## ${SPEC_SECTIONS[7].title}`, '', '<!-- 待补充：测试命令与覆盖要求 -->', '')

  const acceptance = Array.isArray(requirements?.acceptance) ? requirements.acceptance : []
  lines.push(`## ${SPEC_SECTIONS[8].title}`, '')
  if (acceptance.length === 0) lines.push('<!-- 待补充 -->')
  else {
    for (const item of acceptance) {
      const text = typeof item === 'string' ? item : (item?.criterion ?? '')
      lines.push(`- [ ] ${text}`)
    }
  }
  lines.push('')

  const evidence = Array.isArray(options.evidenceIds) ? options.evidenceIds : []
  lines.push(`## 证据索引`, '')
  if (evidence.length === 0) {
    lines.push('<!-- 待补充：把支撑结论的证据 id 列在这里（ev-…），或在行为规则里内联引用 -->')
  } else {
    for (const id of evidence) lines.push(`- ${id}`)
  }
  lines.push('')
  lines.push(`> 未证实项一律标注「待确认」，不要写成已确认。`, '')

  const constraints = Array.isArray(requirements?.constraints) ? requirements.constraints : []
  const exclude = Array.isArray(requirements?.scope?.exclude) ? requirements.scope.exclude : []
  lines.push(`## ${SPEC_SECTIONS[9].title}`, '')
  if (constraints.length === 0 && exclude.length === 0) lines.push('<!-- 待补充 -->')
  else {
    for (const item of constraints) lines.push(`- 约束：${item}`)
    for (const item of exclude) lines.push(`- 明确不做：${item}`)
  }
  lines.push('')

  return lines.join('\n')
}

/** 把标题切成 { title → body } */
export function splitSections(markdown) {
  const text = typeof markdown === 'string' ? markdown : ''
  const lines = text.split(/\r?\n/)
  const sections = new Map()
  let current = null
  let buffer = []

  const flush = () => {
    if (current !== null) sections.set(current, buffer.join('\n').trim())
  }

  for (const line of lines) {
    const match = line.match(/^#{1,6}\s+(.+?)\s*$/)
    if (match !== null) {
      flush()
      current = match[1].trim()
      buffer = []
      continue
    }
    if (current !== null) buffer.push(line)
  }
  flush()

  return sections
}

/** 判断一节是否"真的写了"（非空、且不是只剩注释占位） */
export function isSectionFilled(body) {
  if (typeof body !== 'string') return false
  const withoutComments = body.replace(/<!--[\s\S]*?-->/g, ' ').trim()
  return withoutComments !== ''
}

/** 证据 id 的形态（与 evidence.js 的记录 id 一致：ev-000001） */
const EVIDENCE_REF = /\bev-[A-Za-z0-9][A-Za-z0-9_-]*/g

/** 未证实标记：规格要求"未证实项标记待确认"（CRAFT-F-002） */
export const UNVERIFIED_MARKERS = Object.freeze(['[待确认]', '待确认', '未验证', '[未解]'])

/**
 * 校验一份 spec.md。
 *
 * CRAFT-F-002 要求「Specification 结构化输出并关联证据」，
 * 所以默认 `requireEvidence = true`：至少要有 1 条证据引用，且不得有失效引用。
 *
 * @param {string} markdown
 * @param {{ evidenceIds?: Iterable<string>, requireEvidence?: boolean, requireUnverifiedMark?: boolean }} [options]
 */
export function validateSpec(markdown, options = {}) {
  const requireEvidence = options.requireEvidence !== false
  const requireUnverifiedMark = options.requireUnverifiedMark !== false

  const sections = splitSections(markdown)
  const missing = []
  const empty = []

  for (const section of SPEC_SECTIONS) {
    if (!sections.has(section.title)) {
      missing.push(section.title)
      continue
    }
    if (!isSectionFilled(sections.get(section.title))) empty.push(section.title)
  }

  const text = typeof markdown === 'string' ? markdown : ''
  const evidenceRefs = [...new Set(text.match(EVIDENCE_REF) ?? [])]

  // 失效引用：只在与已知证据集合比对时才能判定
  let dangling = []
  if (options.evidenceIds !== undefined && options.evidenceIds !== null) {
    const known = new Set(options.evidenceIds)
    dangling = evidenceRefs.filter((ref) => !known.has(ref))
  }

  const unverifiedMarks = UNVERIFIED_MARKERS.filter((marker) => text.includes(marker)).length

  const errors = [
    ...missing.map((title) => `缺少小节「${title}」`),
    ...empty.map((title) => `小节「${title}」是空的（只有注释占位不算写）`),
  ]

  if (requireEvidence && evidenceRefs.length === 0) {
    errors.push('规格没有任何证据引用（ev-…）：CRAFT-F-002 要求每条结论关联证据')
  }
  if (dangling.length > 0) {
    errors.push(`引用了不存在的证据：${dangling.join(', ')}`)
  }
  if (requireUnverifiedMark && unverifiedMarks === 0) {
    errors.push(`缺少未证实项标记（${UNVERIFIED_MARKERS.slice(0, 3).join(' / ')}）：未确认的结论必须显式标注`)
  }

  const ok = errors.length === 0
  return {
    ok,
    required: SPEC_SECTIONS.length,
    present: SPEC_SECTIONS.length - missing.length,
    missing,
    empty,
    evidence_refs: evidenceRefs,
    dangling,
    unverified_marks: unverifiedMarks,
    errors,
  }
}
