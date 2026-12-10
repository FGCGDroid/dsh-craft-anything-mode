/**
 * §32 依赖关系识别 + craft_run action=advance（阶段写回）的测试。
 *
 * 两条重点：
 *   · 依赖图**诚实标注低置信度**，解析不到就标 unresolved，不猜
 *   · 阶段写回**必须显式确认**，且不许跳步
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  classifySpecifier,
  explore,
  findImportCycles,
  indexDependencies,
  listTree,
  packageNameOf,
  resolveSpecifier,
} from '../explore.js'
import { pipelineToolDefinition } from '../index.js'

// ── 说明符分类 ────────────────────────────────────────────

test('classifySpecifier：相对 / 内建 / 外部分得清', () => {
  assert.equal(classifySpecifier('./a.js'), 'relative')
  assert.equal(classifySpecifier('../b/c.js'), 'relative')
  assert.equal(classifySpecifier('node:fs'), 'builtin')
  assert.equal(classifySpecifier('fs'), 'builtin')
  assert.equal(classifySpecifier('path'), 'builtin')
  assert.equal(classifySpecifier('left-pad'), 'external')
  assert.equal(classifySpecifier('@scope/pkg/sub'), 'external')
  assert.equal(classifySpecifier('/abs/x.js'), 'absolute')
  assert.equal(classifySpecifier(''), 'unknown')
})

test('packageNameOf：scoped 包取两段', () => {
  assert.equal(packageNameOf('@scope/pkg/sub/path'), '@scope/pkg')
  assert.equal(packageNameOf('left-pad'), 'left-pad')
  assert.equal(packageNameOf('a/b/c'), 'a')
})

test('resolveSpecifier：解析到真实文件，解析不到返回 null', () => {
  const fileSet = new Set(['src/a.js', 'src/lib/b.ts', 'src/lib/index.js'])
  assert.equal(resolveSpecifier('src/a.js', './lib/b.js', fileSet), 'src/lib/b.ts', '可省扩展名')
  assert.equal(resolveSpecifier('src/a.js', './lib', fileSet), 'src/lib/index.js', '目录取 index')
  assert.equal(resolveSpecifier('src/a.js', './missing.js', fileSet), null)
  assert.equal(resolveSpecifier('src/a.js', 'left-pad', fileSet), null, '非相对路径不解析')
})

// ── 依赖图 ────────────────────────────────────────────────

const makeRepo = async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-deps-'))
  await mkdir(join(root, 'src', 'lib'), { recursive: true })
  await writeFile(join(root, 'src', 'a.js'), [
    "import { b } from './lib/b.js'",
    "import fs from 'node:fs'",
    "import pad from 'left-pad'",
    "const x = require('./c.js')",
    "import('@scope/dyn')",
  ].join('\n'), 'utf8')
  await writeFile(join(root, 'src', 'lib', 'b.js'), "import { a } from '../a.js'\nimport pad from 'left-pad'\n", 'utf8')
  await writeFile(join(root, 'src', 'c.js'), "import x from './missing.js'\n", 'utf8')
  return root
}

test('indexDependencies：内部边、外部包、内建都能识别', async () => {
  const root = await makeRepo()
  try {
    const { files } = await listTree(root)
    const deps = await indexDependencies(root, files)

    assert.equal(deps.confidence, 'low', '必须诚实标注正则方案的置信度')
    assert.match(deps.method, /非 AST/)

    const internal = deps.edges.filter((edge) => edge.type === 'internal' && edge.resolved)
    assert.ok(internal.some((edge) => edge.from === 'src/a.js' && edge.to === 'src/lib/b.js'))

    const external = deps.external.map((entry) => entry.name)
    assert.ok(external.includes('left-pad'))
    assert.ok(external.includes('@scope/dyn'), '动态 import 的字面量也应识别')

    const builtin = deps.edges.filter((edge) => edge.type === 'builtin')
    assert.ok(builtin.some((edge) => edge.to === 'node:fs'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('indexDependencies：解析不到的内部路径标 unresolved，不猜', async () => {
  const root = await makeRepo()
  try {
    const { files } = await listTree(root)
    const deps = await indexDependencies(root, files)

    assert.ok(deps.unresolved.some((item) => item.specifier === './missing.js'))
    const edge = deps.edges.find((item) => item.to === './missing.js')
    assert.equal(edge.resolved, false)
    assert.equal(edge.type, 'internal')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('indexDependencies：能发现循环依赖', async () => {
  const root = await makeRepo()
  try {
    const { files } = await listTree(root)
    const deps = await indexDependencies(root, files)

    // a.js -> lib/b.js -> a.js
    assert.ok(deps.cycles.length > 0, '应检出 a↔b 的循环')
    const flat = deps.cycles.flat()
    assert.ok(flat.includes('src/a.js'))
    assert.ok(flat.includes('src/lib/b.js'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('findImportCycles：无环返回空', () => {
  assert.deepEqual(findImportCycles([{ from: 'a.js', to: 'b.js' }]), [])
})

test('explore withDependencies：结果带 summaries', async () => {
  const root = await makeRepo()
  try {
    const result = await explore(root, { withDependencies: true })
    assert.ok(result.dependencies !== undefined)
    assert.equal(result.dependencies.confidence, 'low')
    assert.ok(result.summary.externalPackages >= 2)
    assert.ok(result.summary.importCycles >= 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('explore 默认不建依赖图（省成本）', async () => {
  const root = await makeRepo()
  try {
    const result = await explore(root)
    assert.equal('dependencies' in result, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── craft_run advance ─────────────────────────────────────

const goodRequirements = () => ({
  goal: '复刻设置页的布局与交互',
  scope: { include: ['设置页'], exclude: [] },
  inputs: ['cap'],
  outputs: ['app/a.html'],
  environment: { runtime: 'node >= 20' },
  acceptance: ['自检通过'],
  open_questions: [],
})

const makeProject = async ({ spec = false, capture = false, evidence = false } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'craft-advance-'))
  await writeFile(join(root, 'craft.json'), JSON.stringify({ mode: 'deep', stage: 'study', round: 3, request: 'x' }), 'utf8')
  if (spec) {
    await writeFile(join(root, 'spec.md'), [
      '## 项目目标', 'x', '## 功能清单', '1. a', '## 非功能需求', 'x', '## 架构设计', 'x',
      '## 数据结构', 'x', '## 接口设计', 'x', '## 安全要求', 'x', '## 测试要求', 'x',
      '## 验收标准', '- [ ] x', '## 风险和限制', '- x',
    ].join('\n'), 'utf8')
  }
  if (capture) {
    await mkdir(join(root, 'capture'), { recursive: true })
    await writeFile(join(root, 'capture', 'a.png'), 'x', 'utf8')
  }
  if (evidence) {
    await mkdir(join(root, 'investigation'), { recursive: true })
    await writeFile(join(root, 'investigation', 'evidence.jsonl'), JSON.stringify({ id: 'ev-0001' }), 'utf8')
  }
  return root
}

test('advance：没有 confirmWrite 拒绝（不写文件）', async () => {
  const root = await makeProject()
  try {
    const before = await readFile(join(root, 'craft.json'), 'utf8')
    const result = await pipelineToolDefinition().execute({ path: root, action: 'advance', stage: 'requirements' })

    assert.equal(result.ok, false)
    assert.match(result.error, /confirmWrite/)
    assert.equal(await readFile(join(root, 'craft.json'), 'utf8'), before, 'craft.json 不得被改动')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('advance：未知阶段拒绝', async () => {
  const root = await makeProject()
  try {
    const result = await pipelineToolDefinition().execute({
      path: root, action: 'advance', stage: 'nope', confirmWrite: true,
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /未知阶段/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('advance：不许跳步（上游未完成时拒绝）', async () => {
  const root = await makeProject()
  try {
    const result = await pipelineToolDefinition().execute({
      path: root, action: 'advance', stage: 'build', confirmWrite: true,
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /不能跳到/)
    assert.match(result.error, /上游未完成/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('advance：条件满足时写回 stage，且保留其它字段', async () => {
  const root = await makeProject()
  try {
    const definition = pipelineToolDefinition()
    // requirements 阶段的条件是"提供了通过校验的需求"
    const result = await definition.execute({
      path: root,
      action: 'advance',
      stage: 'spec',
      confirmWrite: true,
      requirements: goodRequirements(),
    })

    assert.equal(result.ok, true, JSON.stringify(result.error))
    assert.equal(result.advanced.from, 'study')
    assert.equal(result.advanced.to, 'spec')
    assert.equal(result.next, 'plan')

    const record = JSON.parse(await readFile(join(root, 'craft.json'), 'utf8'))
    assert.equal(record.stage, 'spec', '已写回目标阶段')
    assert.equal(record.mode, 'deep', '其它字段必须原样保留')
    assert.equal(record.round, 3)
    assert.equal(record.request, 'x')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('advance：craft.json 坏掉时拒绝改动', async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-bad-'))
  try {
    await writeFile(join(root, 'craft.json'), '{broken', 'utf8')
    const result = await pipelineToolDefinition().execute({
      path: root, action: 'advance', stage: 'requirements', confirmWrite: true,
    })
    // 上游为空 → 先把 craft.json 解析失败的路径走到：requirements 未满足会先被拦
    assert.equal(result.ok, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('status 仍然是默认行为（不写文件）', async () => {
  const root = await makeProject()
  try {
    const before = await readFile(join(root, 'craft.json'), 'utf8')
    const result = await pipelineToolDefinition().execute({ path: root })
    assert.equal(result.ok, true)
    assert.equal('stages' in result, true)
    assert.equal(await readFile(join(root, 'craft.json'), 'utf8'), before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
