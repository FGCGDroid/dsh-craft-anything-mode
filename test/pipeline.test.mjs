/**
 * craft_run（流水线工具）的集成测试：用真实磁盘目录验证
 *   · 阶段结论来自盘上事实
 *   · 严格顺序（级联）
 *   · 只读（不创建/修改任何文件）
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { pipelineToolDefinition } from '../index.js'

const goodRequirements = () => ({
  // 注意：§29 要求 goal ≥ 8 字（太短无法据此判断范围），所以这里写完整目标
  goal: '复刻设置页的布局与交互',
  scope: { include: ['设置页'], exclude: ['付费墙'] },
  inputs: ['cap'],
  outputs: ['app/settings.html'],
  environment: { runtime: 'node >= 20' },
  acceptance: ['自检通过'],
  open_questions: [],
})

const goodSpec = () => [
  '# 行为规格：设置页',
  '## 项目目标', '复刻', 
  '## 功能清单', '1. 渲染',
  '## 非功能需求', '首屏 < 1s',
  '## 架构设计', '单页',
  '## 数据结构', 'Setting{}',
  '## 接口设计', 'GET /api',
  '## 安全要求', '不读 JS',
  '## 测试要求', 'node --test',
  '## 验收标准', '- [ ] 一致',
  '## 风险和限制', '- 不做付费墙',
  '## 证据索引', '- ev-000001',
  '未证实项：待确认',
].join('\n')

const goodPlan = () => ({
  steps: [{
    id: 'S1', goal: '骨架', inputs: ['spec.md'], outputs: ['app/index.html'],
    preconditions: [], depends_on: [], risk: 'low', verification: '能开', token_budget: 5000,
  }],
})

const makeProject = async ({ spec = false, app = false, capture = false, evidence = false } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'craft-run-'))
  await writeFile(join(root, 'craft.json'), JSON.stringify({ mode: 'deep', stage: 'study' }), 'utf8')
  if (spec) await writeFile(join(root, 'spec.md'), goodSpec(), 'utf8')
  if (capture) {
    await mkdir(join(root, 'capture'), { recursive: true })
    await writeFile(join(root, 'capture', 'shot.png'), 'x', 'utf8')
  }
  if (evidence) {
    await mkdir(join(root, 'investigation'), { recursive: true })
    await writeFile(join(root, 'investigation', 'evidence.jsonl'), JSON.stringify({ id: 'ev-0001', confidence: 'observed', coverage: 'x' }), 'utf8')
  }
  if (app) {
    await mkdir(join(root, 'app'), { recursive: true })
    await writeFile(join(root, 'app', 'index.html'), '<html></html>', 'utf8')
  }
  return root
}

test('craft_run：空工程 → 需求阶段 blocked，next 指向需求', async () => {
  const root = await makeProject()
  try {
    const definition = pipelineToolDefinition()
    const result = await definition.execute({ path: root })

    assert.equal(result.ok, true)
    assert.equal(result.root, root.replace(/\\/g, '\\'))
    assert.equal(result.next.id, 'requirements')
    assert.equal(result.allDone, false)
    const first = result.stages[0]
    assert.equal(first.id, 'requirements')
    assert.equal(first.status, 'blocked')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_run：盘上有 capture + evidence 但没 spec → 取证仍被级联挡住', async () => {
  const root = await makeProject({ capture: true, evidence: true })
  try {
    const result = await pipelineToolDefinition().execute({ path: root })
    const study = result.stages.find((stage) => stage.id === 'study')

    // study 自身条件满足（capture>0 且 claims>0），但上游 spec/plan 没完成 → 级联 blocked
    assert.equal(study.status, 'blocked')
    assert.match(study.blockers[0].reason, /需要先完成/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_run：逐步补齐后 next 依次推进', async () => {
  const root = await makeProject({ capture: true, evidence: true })
  try {
    const definition = pipelineToolDefinition()

    // 只给需求 → next 应为 spec
    const step1 = await definition.execute({ path: root, requirements: goodRequirements() })
    assert.equal(step1.stages.find((s) => s.id === 'requirements').status, 'done')
    assert.equal(step1.next.id, 'spec')

    // 盘上没有 spec.md → spec 仍 blocked
    assert.equal(step1.stages.find((s) => s.id === 'spec').status, 'blocked')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_run：spec.md 在盘上 → spec done，next 到 plan', async () => {
  const root = await makeProject({ spec: true, capture: true, evidence: true })
  try {
    const result = await pipelineToolDefinition().execute({ path: root, requirements: goodRequirements() })
    assert.equal(result.stages.find((s) => s.id === 'spec').status, 'done')
    assert.equal(result.next.id, 'plan')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_run：全部齐全（含 app/ 与门禁）→ allDone', async () => {
  const root = await makeProject({ spec: true, capture: true, evidence: true, app: true })
  try {
    const result = await pipelineToolDefinition().execute({
      path: root,
      requirements: goodRequirements(),
      plan: goodPlan(),
      testsRun: { ok: true, summary: 'ok' },
      review: { ok: true, counts: { pass: 8, warn: 0, fail: 0, unknown: 0 } },
      gate: { passed: true, failed: [] },
    })

    assert.equal(result.allDone, true, JSON.stringify(result.stages.map((s) => [s.id, s.status])))
    assert.equal(result.appFiles, 1)
    assert.equal(result.next, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_run：只读——运行前后目录内容不变', async () => {
  const root = await makeProject({ spec: true })
  try {
    const before = (await readdir(root)).sort()
    await pipelineToolDefinition().execute({ path: root, requirements: goodRequirements() })
    const after = (await readdir(root)).sort()
    assert.deepEqual(after, before, 'craft_run 不得创建或删除任何文件')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
