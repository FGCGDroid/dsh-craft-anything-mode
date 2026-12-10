/**
 * 六个新工具的定义测试：只验证**形状与委托**，业务逻辑已在各引擎测试里覆盖。
 *
 * 重点：
 *   · 九个工具都能注册、形状同构
 *   · craft_spec write 必须显式确认才落盘
 *   · craft_test 只委派、不绕过白名单
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, buildEngineTools as fromIndex } from '../index.js'
import { buildEngineTools } from '../tools.js'

test('九个引擎工具名字与顺序固定', () => {
  const names = buildEngineTools().map((definition) => definition.name)
  assert.deepEqual(names, [
    'craft_requirements', 'craft_spec', 'craft_plan', 'craft_edit', 'craft_test', 'craft_review',
    'craft_evidence', 'craft_mode', 'craft_task',
  ])
  assert.equal(typeof fromIndex, 'function', 'index.js 也应导出同一入口')
})

test('每个定义形状同构且不暴露实现细节', () => {
  for (const definition of buildEngineTools()) {
    assert.equal(typeof definition.name, 'string')
    assert.ok(definition.description.length > 40, `${definition.name} 描述过短`)
    assert.equal(definition.parameters.type, 'object')
    assert.equal(definition.output.schema.type, 'object')
    assert.equal(typeof definition.output.render, 'function')
    assert.equal(typeof definition.execute, 'function')
    assert.equal(JSON.stringify(definition).includes('pattern'), false, `${definition.name} 不应泄露正则`)
  }
})

test('apply() 注册全部九个工具', () => {
  const tools = new Map()
  const disposers = []
  let provided = null
  const ctx = {
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    logger: { info() {}, warn() {}, error() {} },
    tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    provide(serviceName, value) { provided = { serviceName, value } },
    get() { return undefined },
  }

  apply(ctx)

  const expected = ['craft_explore', 'craft_checkpoint', 'craft_run', ...buildEngineTools().map((d) => d.name)]
  assert.deepEqual([...tools.keys()].sort(), expected.sort(), `实际注册：${[...tools.keys()].join(', ')}`)
  assert.equal(disposers.length, expected.length, '每个工具都应有独立 disposer')

  // 深锻合集用 ctx.get('<包名>') 探测产品能力；不 provide 就会报 products: false
  assert.ok(provided, '必须登记 dsh-craft-anything-mode 服务')
  assert.equal(provided.serviceName, 'dsh-craft-anything-mode')
  assert.equal(provided.value.tools.length, expected.length)
  assert.deepEqual(provided.value.presets, ['craft'])
  assert.match(provided.value.note, /不是沙箱/)

  for (const dispose of disposers) dispose()
  assert.equal(tools.size, 0, 'disposer 应能撤销全部注册')
})

test('craft_requirements：有未澄清问题即禁止继续', async () => {
  const definition = buildEngineTools().find((d) => d.name === 'craft_requirements')
  const result = await definition.execute({
    action: 'check',
    requirements: {
      goal: '把设置页复刻出来',
      scope: { include: ['设置页'], exclude: [] },
      inputs: ['快照'],
      outputs: ['app/settings.html'],
      environment: { runtime: 'node >= 20' },
      acceptance: ['自检通过'],
      open_questions: ['要不要保留付费墙入口？'],
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'needs_clarification')
  assert.equal(result.canProceed, false)
})

test('craft_plan：成环计划被拒且不给顺序', async () => {
  const definition = buildEngineTools().find((d) => d.name === 'craft_plan')
  const step = (id, deps) => ({
    id, goal: 'x', inputs: [], outputs: [`${id}.js`], preconditions: [],
    depends_on: deps, risk: 'low', verification: '能跑', token_budget: 1000,
  })
  const result = await definition.execute({
    action: 'check',
    plan: { steps: [step('A', ['B']), step('B', ['A'])] },
  })

  // ok 表示"计划合格"（与 craft_requirements 语义一致）：成环即不合格
  assert.equal(result.ok, false)
  assert.equal(result.order, null)
  assert.ok(result.errors.some((error) => error.includes('依赖成环')), JSON.stringify(result.errors))
})

test('craft_spec write：没有 confirmWrite 不落盘', async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-tools-'))
  const target = join(root, 'docs', 'specs', 'demo.md')
  try {
    const definition = buildEngineTools().find((d) => d.name === 'craft_spec')
    const refused = await definition.execute({
      action: 'write',
      outputPath: target,
      requirements: { goal: 'demo' },
    })
    assert.equal(refused.ok, false)
    assert.match(refused.error, /confirmWrite/)

    await assert.rejects(() => readFile(target, 'utf8'), '不得写盘')

    // 0.12.3 起写操作要求工程存在：没有 craft.json 的目录会被工程门挡住
    const refusedNoProject = await definition.execute({
      action: 'write',
      path: root,
      outputPath: target,
      confirmWrite: true,
      requirements: { goal: 'demo' },
    })
    assert.equal(refusedNoProject.ok, false)
    assert.equal(refusedNoProject.reason_code, 'PROJECT_MISSING')

    await writeFile(join(root, 'craft.json'), JSON.stringify({ target: 'https://example.com' }), 'utf8')

    const written = await definition.execute({
      action: 'write',
      path: root,
      outputPath: target,
      confirmWrite: true,
      requirements: { goal: 'demo', scope: { include: ['a'], exclude: [] }, acceptance: ['ok'] },
    })
    assert.equal(written.ok, true)
    const text = await readFile(target, 'utf8')
    assert.match(text, /行为规格/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_test：立刻拒绝白名单外命令，不执行', async () => {
  const definition = buildEngineTools().find((d) => d.name === 'craft_test')
  const result = await definition.execute({ action: 'run', command: 'curl http://evil', path: process.cwd() })
  assert.equal(result.ok, false)
  assert.equal(result.refused, true)
  assert.match(result.reason, /不在白名单内/)
})

test('craft_test detect：读 package.json 识别脚本', async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-detect-'))
  try {
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .' } }), 'utf8')
    const definition = buildEngineTools().find((d) => d.name === 'craft_test')
    const result = await definition.execute({ action: 'detect', path: root })
    assert.equal(result.ok, true)
    assert.equal(result.has_manifest, true)
    assert.deepEqual(result.scripts.map((script) => script.name).sort(), ['lint', 'test'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_edit verify：缺 ticket 被拒', async () => {
  const definition = buildEngineTools().find((d) => d.name === 'craft_edit')
  const result = await definition.execute({ action: 'verify', path: process.cwd() })
  assert.equal(result.ok, false)
  assert.match(result.errors[0], /ticket/)
})

test('craft_review：缺输入时三问为 unknown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-review-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'a.js'), 'export const a = 1\n', 'utf8')
    const definition = buildEngineTools().find((d) => d.name === 'craft_review')
    const result = await definition.execute({ path: root, changed: [{ path: 'src/a.js' }] })

    assert.equal(result.counts.unknown, 3)
    assert.match(result.unknowns_note, /不等于"没问题"/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('未知 action 统一报错（仅对带 action 参数的工具）', async () => {
  const withAction = buildEngineTools().filter((definition) => 'action' in definition.parameters.properties)
  assert.ok(withAction.length >= 4, `带 action 的工具应有多个，实际 ${withAction.length}`)

  for (const definition of withAction) {
    const result = await definition.execute({ action: 'nope', path: process.cwd() })
    assert.equal(result.ok, false, `${definition.name} 对未知 action 应报错`)
    assert.match(result.error, /未知 action/)
  }

  // craft_review 没有 action 参数：它的参数本身就是评审输入，不该被当成"未知 action"
  const reviewTool = buildEngineTools().find((definition) => definition.name === 'craft_review')
  assert.equal('action' in reviewTool.parameters.properties, false)
})
