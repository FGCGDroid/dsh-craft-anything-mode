/**
 * 流水线状态机（八引擎串联）测试。
 *
 * 重点：
 *   · 阶段完成与否看**磁盘事实**，不看调用方声称
 *   · 任何判不了的阶段都是 blocked 并给出补救，绝不默认通过
 *   · next 必须指向第一个未完成阶段
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { STAGES, evaluatePipeline } from '../stages.js'

const goodRequirements = () => ({
  goal: '复刻设置页的布局与交互',
  scope: { include: ['设置页'], exclude: ['付费墙'] },
  inputs: ['capture/desktop.png'],
  outputs: ['app/settings.html'],
  environment: { runtime: 'node >= 20' },
  acceptance: ['自检通过'],
  open_questions: [],
})

const goodSpecText = () => [
  '# 行为规格：设置页',
  '## 项目目标', '复刻设置页', 
  '## 功能清单', '1. 渲染设置项',
  '## 非功能需求', '首屏 < 1s',
  '## 架构设计', '单页 + 原生 DOM',
  '## 数据结构', 'Setting { key, value }',
  '## 接口设计', 'GET /api/settings',
  '## 安全要求', '不读页面 JS',
  '## 测试要求', 'node --test',
  '## 验收标准', '- [ ] 与截图一致',
  '## 风险和限制', '- 明确不做：付费墙',
  '## 证据索引', '- ev-000001',
  '未证实项：待确认',
].join('\n')

const goodPlan = () => ({
  steps: [{
    id: 'S1',
    goal: '搭骨架',
    inputs: ['spec.md'],
    outputs: ['app/index.html'],
    preconditions: [],
    depends_on: [],
    risk: 'low',
    verification: '能打开',
    token_budget: 10000,
  }],
})

const readyFacts = () => ({
  found: { craft: true, spec: true, evidence: true, capture: true, checks: true },
  claims: 5,
  captures: 3,
  appFiles: 2,
})

/** 一个"全部就绪"的输入 */
const fullInput = () => ({
  facts: readyFacts(),
  requirements: goodRequirements(),
  specText: goodSpecText(),
  plan: goodPlan(),
  testsRun: { ok: true, summary: '测试通过' },
  review: { ok: true, counts: { pass: 8, warn: 0, fail: 0, unknown: 0 } },
  gate: { passed: true, failed: [] },
})

// ── 结构 ──────────────────────────────────────────────────

test('七个阶段顺序固定', () => {
  assert.deepEqual(STAGES.map((stage) => stage.id), [
    'requirements', 'spec', 'plan', 'study', 'build', 'check', 'converge',
  ])
  for (const stage of STAGES) {
    assert.ok(stage.title.length > 0)
    assert.ok(stage.engine.startsWith('craft_'))
    assert.ok(stage.produces.length > 0)
  }
})

test('全空输入 → 七阶段大部分 blocked，且每条都有补救办法', () => {
  const result = evaluatePipeline({})
  assert.equal(result.allDone, false)
  assert.ok(result.counts.blocked >= 4, JSON.stringify(result.counts))

  for (const stage of result.stages) {
    if (stage.status !== 'blocked') continue
    assert.ok(stage.blockers.length > 0, `${stage.id} blocked 但没给原因`)
    for (const item of stage.blockers) {
      assert.ok(item.reason.length > 0, `${stage.id} 的 reason 为空`)
      assert.ok(item.remedy.length > 0, `${stage.id} 的 remedy 为空`)
    }
  }
})

test('全部就绪 → allDone，且 next 为 null', () => {
  const result = evaluatePipeline(fullInput())
  assert.equal(result.allDone, true)
  assert.equal(result.next, null)
  assert.equal(result.counts.done, STAGES.length)
  assert.match(result.note, /全部完成/)
})

test('next 指向第一个未完成阶段', () => {
  const input = fullInput()
  // 撤掉评审 → check 阶段应变成 ready
  input.review = null
  const result = evaluatePipeline(input)
  assert.equal(result.allDone, false)
  assert.equal(result.next.id, 'check')
  assert.equal(result.next.engine, 'craft_review')
})

// ── 各阶段判定 ────────────────────────────────────────────

test('需求：有歧义 → blocked 且提示先问用户', () => {
  const input = fullInput()
  input.requirements = { ...goodRequirements(), open_questions: ['要不要保留付费墙？'] }
  const result = evaluatePipeline(input)
  const stage = result.stages.find((item) => item.id === 'requirements')

  assert.equal(stage.status, 'blocked')
  assert.match(stage.blockers[0].reason, /未澄清/)
  assert.match(stage.blockers[0].remedy, /先问用户/)
})

test('规格：注释占位不算写 → blocked', () => {
  const input = fullInput()
  input.specText = '# 行为规格\n## 项目目标\n<!-- 待补充 -->'
  const result = evaluatePipeline(input)
  const stage = result.stages.find((item) => item.id === 'spec')
  assert.equal(stage.status, 'blocked')
  assert.match(stage.blockers[0].reason, /十节不全/)
})

test('计划：成环 → blocked', () => {
  const input = fullInput()
  input.plan = {
    steps: [
      { id: 'A', goal: 'x', inputs: [], outputs: ['a.js'], preconditions: [], depends_on: ['B'], risk: 'low', verification: 'y', token_budget: 1 },
      { id: 'B', goal: 'x', inputs: [], outputs: ['b.js'], preconditions: [], depends_on: ['A'], risk: 'low', verification: 'y', token_budget: 1 },
    ],
  }
  const result = evaluatePipeline(input)
  const stage = result.stages.find((item) => item.id === 'plan')
  assert.equal(stage.status, 'blocked')
  assert.match(stage.blockers[0].reason, /成环|不合格/)
})

test('取证：capture 或 evidence 为 0 → blocked，并点明缺哪个', () => {
  const noCapture = fullInput()
  noCapture.facts = { ...readyFacts(), captures: 0 }
  const stageA = evaluatePipeline(noCapture).stages.find((item) => item.id === 'study')
  assert.equal(stageA.status, 'blocked')
  assert.match(stageA.blockers[0].reason, /capture/)

  const noEvidence = fullInput()
  noEvidence.facts = { ...readyFacts(), claims: 0 }
  const stageB = evaluatePipeline(noEvidence).stages.find((item) => item.id === 'study')
  assert.equal(stageB.status, 'blocked')
  assert.match(stageB.blockers[0].reason, /evidence/)
})

test('取证阶段完成时带上数量备注', () => {
  const stage = evaluatePipeline(fullInput()).stages.find((item) => item.id === 'study')
  assert.equal(stage.status, 'done')
  assert.match(stage.notes[0], /capture 3 个；evidence 5 条/)
})

test('构建：app/ 为空 → ready（可以开工），并提醒先开检查点', () => {
  const input = fullInput()
  input.facts = { ...readyFacts(), appFiles: 0 }
  const stage = evaluatePipeline(input).stages.find((item) => item.id === 'build')
  assert.equal(stage.status, 'ready')
  assert.match(stage.notes[0], /preflight/)
})

test('构建：上游未就绪 → blocked（级联）', () => {
  const input = fullInput()
  input.plan = null
  const stage = evaluatePipeline(input).stages.find((item) => item.id === 'build')
  assert.equal(stage.status, 'blocked')
  assert.match(stage.blockers[0].reason, /需要先完成/)
  assert.match(stage.blockers[0].reason, /执行计划|上游/)
})

test('检查：没测试结论 → blocked；有测试没评审 → ready', () => {
  const noTests = fullInput()
  noTests.testsRun = null
  const stageA = evaluatePipeline(noTests).stages.find((item) => item.id === 'check')
  assert.equal(stageA.status, 'blocked')
  assert.match(stageA.blockers[0].reason, /测试结论/)

  const noReview = fullInput()
  noReview.review = null
  const stageB = evaluatePipeline(noReview).stages.find((item) => item.id === 'check')
  assert.equal(stageB.status, 'ready')
  assert.match(stageB.blockers[0].remedy, /craft_review/)
})

test('检查：评审有 fail → blocked', () => {
  const input = fullInput()
  input.review = { ok: false, counts: { pass: 6, warn: 1, fail: 1, unknown: 0 } }
  const stage = evaluatePipeline(input).stages.find((item) => item.id === 'check')
  assert.equal(stage.status, 'blocked')
  assert.match(stage.blockers[0].reason, /1 项失败/)
})

test('检查：通过但仍标注 unknown 需人工确认', () => {
  const input = fullInput()
  input.review = { ok: true, counts: { pass: 5, warn: 1, fail: 0, unknown: 2 } }
  const stage = evaluatePipeline(input).stages.find((item) => item.id === 'check')
  assert.equal(stage.status, 'done')
  assert.match(stage.notes[0], /unknown 2 项需人工确认/)
})

test('收敛：没外部门禁结论 → ready（提示记检查点）；门禁结论失败 → blocked', () => {
  const noGate = fullInput()
  noGate.gate = null
  const stageA = evaluatePipeline(noGate).stages.find((item) => item.id === 'converge')
  assert.equal(stageA.status, 'ready')
  // G1–G5 门禁已随 sie-core 移除：这里不能再指导调用不存在的 craft_gate
  assert.match(stageA.blockers[0].remedy, /craft_checkpoint/)
  assert.equal(/craft_gate/.test(stageA.blockers[0].remedy), false, '不该再让人调用已移除的工具')

  const gateFailed = fullInput()
  gateFailed.gate = { passed: false, failed: ['G5'] }
  const stageB = evaluatePipeline(gateFailed).stages.find((item) => item.id === 'converge')
  assert.equal(stageB.status, 'blocked')
  assert.match(stageB.blockers[0].reason, /G5/)
})

test('结果说明强调只读，不假装推进了阶段', () => {
  const result = evaluatePipeline({})
  assert.match(result.note, /只读/)
  assert.match(result.note, /不改你的工程文件/)
})

test('阶段顺序：上游未完成时下游一律不得 done', () => {
  const input = fullInput()
  input.specText = null
  const result = evaluatePipeline(input)
  const order = result.stages.map((stage) => stage.id)
  const specIndex = order.indexOf('spec')
  const downstream = order.slice(specIndex + 1)

  for (const id of downstream) {
    const stage = result.stages.find((item) => item.id === id)
    assert.notEqual(stage.status, 'done', `${id} 不该在上游 spec 未完成时 done`)
  }
})
