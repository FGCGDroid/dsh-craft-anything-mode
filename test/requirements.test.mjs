/**
 * §29 需求理解 与 §31 Planning 的测试。
 *
 * 这两项都是"校验器"，测的重点是**该拒的必须拒**：
 * 有未澄清歧义、没写 exclude、一步改太多文件、依赖成环——都必须被拦下。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  OPTIONAL_FIELDS,
  REQUIRED_FIELDS,
  validateRequirements,
} from '../requirements.js'
import {
  DEFAULT_LIMITS,
  RISK_LEVELS,
  STEP_FIELDS,
  findCycles,
  topologicalOrder,
  validatePlan,
} from '../plan.js'

// ── 需求 fixtures ─────────────────────────────────────────

const goodRequirements = () => ({
  goal: '把设置页的布局与交互按观测结果复刻出来',
  scope: { include: ['设置页'], exclude: ['付费墙'] },
  inputs: ['capture/desktop.png', 'investigation/evidence.jsonl'],
  outputs: ['app/settings.html'],
  environment: { runtime: 'node >= 20 / 浏览器' },
  acceptance: [{ criterion: '自检 38 项全过' }],
  open_questions: [],
})

const goodPlan = () => ({
  steps: [
    {
      id: 'S1',
      goal: '搭骨架',
      inputs: ['spec.md'],
      outputs: ['app/index.html'],
      preconditions: [],
      depends_on: [],
      risk: 'low',
      verification: '能在浏览器打开',
      token_budget: 20000,
    },
    {
      id: 'S2',
      goal: '补设置页',
      inputs: ['app/index.html'],
      outputs: ['app/settings.html'],
      preconditions: ['S1 完成'],
      depends_on: ['S1'],
      risk: 'medium',
      verification: '设置页与截图一致',
      token_budget: 30000,
    },
  ],
})

// ── §29 ───────────────────────────────────────────────────

test('§29：字段清单固定', () => {
  assert.deepEqual([...REQUIRED_FIELDS], ['goal', 'scope', 'inputs', 'outputs', 'environment', 'acceptance', 'open_questions'])
  assert.deepEqual([...OPTIONAL_FIELDS], ['constraints', 'security', 'notes'])
})

test('§29：合格需求 → ready 且可继续', () => {
  const result = validateRequirements(goodRequirements())
  assert.equal(result.status, 'ready')
  assert.equal(result.canProceed, true)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.blockers, [])
  assert.equal(result.summary.acceptance, 1)
})

test('§29：有未澄清歧义 → needs_clarification，且禁止继续', () => {
  const requirements = { ...goodRequirements(), open_questions: ['设置页要不要保留付费墙入口？'] }
  const result = validateRequirements(requirements)

  assert.equal(result.status, 'needs_clarification')
  assert.equal(result.canProceed, false, '§29 要求遇到关键歧义必须先问用户')
  assert.equal(result.ok, false)
  assert.match(result.blockers[0], /必须先问用户/)
  assert.match(result.blockers[0], /open_questions/)
})

test('§29：没写 scope.exclude → invalid（防擅自扩大范围）', () => {
  const requirements = goodRequirements()
  delete requirements.scope.exclude
  const result = validateRequirements(requirements)

  assert.equal(result.status, 'invalid')
  assert.ok(result.errors.some((error) => error.includes('scope.exclude')), JSON.stringify(result.errors))
})

test('§29：逐字段缺失都会被点名', () => {
  for (const field of REQUIRED_FIELDS) {
    const requirements = goodRequirements()
    delete requirements[field]
    const result = validateRequirements(requirements)
    assert.equal(result.status, 'invalid', `缺 ${field} 应 invalid`)
    assert.ok(result.missing.includes(field), `缺 ${field} 时应出现在 missing 里`)
  }
})

test('§29：空 inputs / 空 outputs / 短 goal / 无验收条件都被拒', () => {
  const cases = [
    [{ inputs: [] }, 'inputs'],
    [{ outputs: [] }, 'outputs'],
    [{ goal: '短的' }, 'goal'],
    [{ acceptance: [] }, 'acceptance'],
    [{ environment: {} }, 'environment.runtime'],
    [{ open_questions: 'not-array' }, 'open_questions'],
  ]
  for (const [patch, expectWord] of cases) {
    const result = validateRequirements({ ...goodRequirements(), ...patch })
    assert.equal(result.ok, false, `${JSON.stringify(patch)} 应被拒`)
    assert.ok(
      [...result.errors, ...result.blockers].some((item) => item.includes(expectWord)),
      `${JSON.stringify(patch)} 的错误里应提到 ${expectWord}，实际 ${JSON.stringify(result.errors)}`,
    )
  }
})

test('§29：非对象输入不崩', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    const result = validateRequirements(bad)
    assert.equal(result.status, 'invalid')
    assert.equal(result.canProceed, false)
  }
})

// ── §31 ───────────────────────────────────────────────────

test('§31：九个必需字段固定', () => {
  assert.deepEqual([...STEP_FIELDS], [
    'id', 'goal', 'inputs', 'outputs', 'preconditions', 'depends_on', 'risk', 'verification', 'token_budget',
  ])
  assert.deepEqual([...RISK_LEVELS], ['low', 'medium', 'high', 'critical'])
})

test('§31：合格计划 → ok，并给出拓扑序', () => {
  const result = validatePlan(goodPlan())
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.deepEqual(result.order, ['S1', 'S2'])
  assert.equal(result.summary.steps, 2)
  assert.equal(result.summary.total_token_budget, 50000)
})

test('§31：缺任一必需字段都被点名', () => {
  for (const field of STEP_FIELDS) {
    const plan = goodPlan()
    delete plan.steps[0][field]
    const result = validatePlan(plan)
    assert.equal(result.ok, false, `缺 ${field} 应失败`)
    assert.ok(result.errors.some((error) => error.includes(field)), `错误里应提到 ${field}`)
  }
})

test('§31：一步改太多文件 → 拒（小型化要求）', () => {
  const plan = goodPlan()
  plan.steps[0].outputs = Array.from({ length: DEFAULT_LIMITS.maxFilesPerStep + 1 }, (_, i) => `app/f${i}.js`)
  const result = validatePlan(plan)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('超过上限')), JSON.stringify(result.errors))
})

test('§31：可按调用方提供的更严上限判定', () => {
  const plan = goodPlan()
  plan.steps[0].outputs = ['a.js', 'b.js']
  assert.equal(validatePlan(plan).ok, true)
  assert.equal(validatePlan(plan, { maxFilesPerStep: 1 }).ok, false)
})

test('§31：依赖指向不存在的步骤 → 拒', () => {
  const plan = goodPlan()
  plan.steps[1].depends_on = ['S9']
  const result = validatePlan(plan)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('不存在的步骤 S9')))
})

test('§31：依赖成环 → 拒，且环被列出', () => {
  const plan = goodPlan()
  plan.steps[0].depends_on = ['S2']
  plan.steps[1].depends_on = ['S1']

  const result = validatePlan(plan)
  assert.equal(result.ok, false)
  assert.equal(result.order, null, '有环时不得给出执行顺序')
  assert.ok(result.cycles.length > 0)
  assert.ok(result.errors.some((error) => error.includes('依赖成环')))
})

test('§31：id 重复 / 依赖自己 / 非法 risk / 非法 token_budget 都被拒', () => {
  const dupId = goodPlan()
  dupId.steps[1].id = 'S1'
  assert.equal(validatePlan(dupId).ok, false)

  const selfDep = goodPlan()
  selfDep.steps[0].depends_on = ['S1']
  assert.equal(validatePlan(selfDep).ok, false)

  const badRisk = goodPlan()
  badRisk.steps[0].risk = 'urgent'
  assert.equal(validatePlan(badRisk).ok, false)

  const badBudget = goodPlan()
  badBudget.steps[0].token_budget = 0
  assert.equal(validatePlan(badBudget).ok, false)

  const hugeBudget = goodPlan()
  hugeBudget.steps[0].token_budget = DEFAULT_LIMITS.maxTokenBudgetPerStep + 1
  assert.equal(validatePlan(hugeBudget).ok, false)
})

test('§31：空计划 / 非对象 / steps 非数组都安全返回', () => {
  for (const bad of [null, 42, {}, { steps: 'x' }, { steps: [] }]) {
    const result = validatePlan(bad)
    assert.equal(result.ok, false)
    assert.ok(result.errors.length > 0)
    assert.equal(result.order, null)
  }
})

test('§31：高风险步骤给出提醒（不阻断）', () => {
  const plan = goodPlan()
  plan.steps[1].risk = 'critical'
  const result = validatePlan(plan)
  assert.equal(result.ok, true)
  assert.ok(result.warnings.some((warning) => warning.includes('高风险')))
  assert.deepEqual(result.summary.high_risk, ['S2'])
})

test('findCycles / topologicalOrder 正确性', () => {
  const steps = [
    { id: 'a', depends_on: [] },
    { id: 'b', depends_on: ['a'] },
    { id: 'c', depends_on: ['b'] },
  ]
  assert.deepEqual(findCycles(steps), [])
  assert.deepEqual(topologicalOrder(steps), ['a', 'b', 'c'])

  const cyclic = [
    { id: 'a', depends_on: ['b'] },
    { id: 'b', depends_on: ['a'] },
  ]
  assert.equal(findCycles(cyclic).length > 0, true)
  assert.equal(topologicalOrder(cyclic), null)
})

test('topologicalOrder：无依赖时按 id 稳定排序（结果可复现）', () => {
  const steps = [{ id: 'z', depends_on: [] }, { id: 'a', depends_on: [] }]
  assert.deepEqual(topologicalOrder(steps), ['a', 'z'])
  assert.deepEqual(topologicalOrder(steps), ['a', 'z'])
})
