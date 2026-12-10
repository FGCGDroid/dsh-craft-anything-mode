/**
 * 工具边界回归测试。
 *
 * 这些用例覆盖的是「单元测试测不到的那一层」：
 *   · 返回对象里带 undefined → 宿主判定 value is not lossless JSON，整条结果被丢弃
 *   · UTF-8 BOM 的 craft.json / package.json → JSON.parse 抛错，被误报成「文件不存在」
 *   · craft.json 缺失时能否自举
 *
 * 实测踩过的三个工具：craft_mode（note）、craft_checkpoint（label）、craft_task（last_status）。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readJsonFile, stripBom, toJsonSafe, wrapTool } from '../boundary.js'
import { lockMode } from '../scope.js'
import { initProject } from '../project.js'
import { buildEngineTools } from '../tools.js'
import { pipelineToolDefinition } from '../index.js'

const toolByName = (name) => wrapTool(buildEngineTools().find((d) => d.name === name))

const TEN_SECTIONS = [
  '项目目标', '功能清单', '非功能需求', '架构设计', '数据结构',
  '接口设计', '安全要求', '测试要求', '验收标准', '风险和限制',
]
const tenSectionSpec = () =>
  ['# 规格', ...TEN_SECTIONS.map((t) => `## ${t}\n内容 ev-0001 [待确认]`), '## 证据索引\n- ev-0001'].join('\n\n')

const lab = async () => mkdtemp(join(tmpdir(), 'craft-boundary-'))

test('stripBom 只剥 BOM，不动正文', () => {
  assert.equal(stripBom('\uFEFF{"a":1}'), '{"a":1}')
  assert.equal(stripBom('{"a":1}'), '{"a":1}')
  assert.equal(stripBom(''), '')
})

test('readJsonFile：带 BOM 的文件应当解析成功', async () => {
  const dir = await lab()
  const file = join(dir, 'craft.json')
  await writeFile(file, '\uFEFF{"mode":"clean-room"}', 'utf8')
  assert.deepEqual(await readJsonFile(file), { state: 'ok', value: { mode: 'clean-room' }, error: null })
})

test('readJsonFile：区分 missing / malformed / empty', async () => {
  const dir = await lab()
  assert.equal((await readJsonFile(join(dir, 'nope.json'))).state, 'missing')

  const bad = join(dir, 'bad.json')
  await writeFile(bad, '\uFEFF{ nope', 'utf8')
  const badResult = await readJsonFile(bad)
  assert.equal(badResult.state, 'malformed')
  assert.match(badResult.error, /JSON 解析失败/)

  const empty = join(dir, 'empty.json')
  await writeFile(empty, '', 'utf8')
  assert.equal((await readJsonFile(empty)).state, 'malformed')
})

test('toJsonSafe：对象里的 undefined 键被丢弃，数组里的变 null', () => {
  assert.deepEqual(toJsonSafe({ a: 1, b: undefined, c: { d: undefined, e: null } }), { a: 1, c: { e: null } })
  assert.deepEqual(toJsonSafe([1, undefined, 3]), [1, null, 3])
  assert.deepEqual(toJsonSafe({ keep: [false, 0, ''] }), { keep: [false, 0, ''] })
  assert.equal(toJsonSafe(new Date('2026-01-01T00:00:00.000Z')), '2026-01-01T00:00:00.000Z')
})

test('wrapTool：工具结果不再携带 undefined，且与 JSON 往返一致', async () => {
  const definition = {
    name: 'demo',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      return { ok: true, note: undefined, nested: { label: undefined, value: 1 } }
    },
  }
  const wrapped = wrapTool(definition)
  const result = await wrapped.execute({})

  assert.equal(Object.hasOwn(result, 'note'), false)
  assert.deepEqual(result, { ok: true, nested: { value: 1 } })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
  assert.equal(wrapped.name, 'demo')
  assert.equal(wrapped.parameters, definition.parameters)
})

test('craft_mode lock 成功时返回值可无损序列化（回归：note: undefined）', async () => {
  const dir = await lab()
  await writeFile(join(dir, 'craft.json'), '\uFEFF{"target":"https://example.com"}', 'utf8')

  const result = await lockMode(dir, { mode: 'clean-room', actor: 'test' })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'clean-room')
  assert.equal(Object.hasOwn(result, 'note'), false, '成功路径不该出现 note 键')

  const roundTrip = JSON.parse(JSON.stringify(result))
  assert.deepEqual(roundTrip, result)

  const written = JSON.parse(stripBom(await readFile(join(dir, 'craft.json'), 'utf8')))
  assert.equal(written.mode, 'clean-room')
})

test('craft_mode lock：craft.json 损坏时报 MALFORMED 而不是 MISSING', async () => {
  const dir = await lab()
  await writeFile(join(dir, 'craft.json'), '\uFEFF{ broken', 'utf8')

  const result = await lockMode(dir, { mode: 'clean-room' })
  assert.equal(result.ok, false)
  assert.equal(result.reason_code, 'PROJECT_MALFORMED')
  assert.match(result.error, /无法解析/)
})

test('craft_task project-init：craft.json 缺失时自举创建（解除先有鸡还是先有蛋）', async () => {
  const dir = await lab()
  const project = {
    id: 'p1',
    name: 'demo',
    mode: 'clean-room',
    scope: { target: 'example.com' },
    created_at: '2026-12-10T00:00:00Z',
    config_version: '1.0',
  }

  const result = await initProject(dir, project)
  assert.equal(result.ok, true)
  assert.equal(result.bootstrapped, true)

  const written = JSON.parse(stripBom(await readFile(join(dir, 'craft.json'), 'utf8')))
  assert.equal(written.project.id, 'p1')

  // 幂等：已有 project 时再 init 必须拒绝，而不是覆盖
  const again = await initProject(dir, project)
  assert.equal(again.ok, false)
  assert.match(again.errors[0], /已有 project/)
})

test('craft_spec validate：schema 必须暴露 path，才能读到工程的 evidence.jsonl', async () => {
  const dir = await lab()
  await mkdir(join(dir, 'investigation'), { recursive: true })
  await writeFile(
    join(dir, 'investigation', 'evidence.jsonl'),
    `${JSON.stringify({ id: 'ev-0001', claim: 'x', status: 'OBSERVED' })}\n`,
    'utf8',
  )

  const spec = toolByName('craft_spec')
  assert.ok(spec.parameters.properties.path, 'craft_spec 的 schema 必须声明 path（否则永远只会校验 cwd）')

  const result = await spec.execute({ action: 'validate', path: dir, markdown: tenSectionSpec() })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(result.evidence_known, 1)
})

test('craft_spec validate：引用不存在的 ev- 会被拒（悬空引用）', async () => {
  const dir = await lab()
  const spec = toolByName('craft_spec')
  const result = await spec.execute({ action: 'validate', path: dir, markdown: tenSectionSpec() })
  assert.equal(result.ok, false)
  assert.match(String(result.dangling ?? result.errors), /ev-0001/)
})

test('craft_task status：字段齐全，空工程也必须是可无损序列化的对象', async () => {
  const dir = await lab()
  const task = toolByName('craft_task')
  const result = await task.execute({ action: 'status', path: dir })

  assert.equal(result.ok, true)
  assert.deepEqual(result.last_status, {}) // 既有契约：按 task_id 的分布表
  assert.equal(result.latest_status, null) // 没有事件时是 null，不是 undefined
  assert.equal(result.latest_task_id, null)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
})

test('craft_task status：有迁移时 latest_status 跟随最后一次事件', async () => {
  const dir = await lab()
  const task = toolByName('craft_task')
  const project = { id: 'p3', name: 'demo3', mode: 'clean-room', scope: {}, created_at: '2026-12-10T00:00:00Z', config_version: '1.0' }
  await task.execute({ action: 'project-init', path: dir, project })
  await task.execute({ action: 'transition', path: dir, taskId: 't1', from: 'CREATED', to: 'VALIDATING' })

  const result = await task.execute({ action: 'status', path: dir })
  assert.deepEqual(result.last_status, { t1: 'VALIDATING' })
  assert.equal(result.latest_status, 'VALIDATING')
  assert.equal(result.latest_task_id, 't1')
})

test('craft_task project-init：bootstrapped 标记要透传到工具层', async () => {
  const dir = await lab()
  const task = toolByName('craft_task')
  const project = {
    id: 'p2',
    name: 'demo2',
    mode: 'clean-room',
    scope: {},
    created_at: '2026-12-10T00:00:00Z',
    config_version: '1.0',
  }

  const result = await task.execute({ action: 'project-init', path: dir, project })
  assert.equal(result.ok, true)
  assert.equal(result.bootstrapped, true)
})
test('不给 path 且 context 没有会话目录时：ROOT_UNRESOLVED，绝不回退 process.cwd()', async () => {
  const task = toolByName('craft_task')
  const result = await task.execute({ action: 'status' })

  assert.equal(result.ok, false)
  assert.equal(result.reason_code, 'ROOT_UNRESOLVED')
  assert.ok(Array.isArray(result.tried), '要告诉调用方试过哪些候选字段')
})

test('显式 path 永远优先：即使 context 里有别的目录', async () => {
  const dir = await lab()
  const task = toolByName('craft_task')
  const result = await task.execute({ action: 'status', path: dir }, { cwd: 'C:/definitely/not/here' })
  assert.equal(result.ok, true)
})

test('craft_run status：project_found 与 craft_json_state 如实反映工程根', async () => {
  const dir = await lab()
  const run = wrapTool(pipelineToolDefinition())

  const empty = await run.execute({ action: 'status', path: dir })
  assert.equal(empty.project_found, false)
  assert.equal(empty.craft_json_state, 'missing')

  await writeFile(join(dir, 'craft.json'), '\uFEFF{"mode":"clean-room"}', 'utf8')
  const found = await run.execute({ action: 'status', path: dir })
  assert.equal(found.project_found, true)
  assert.equal(found.craft_json_state, 'ok')

  await writeFile(join(dir, 'craft.json'), '{ broken', 'utf8')
  const broken = await run.execute({ action: 'status', path: dir })
  assert.equal(broken.project_found, false)
  assert.equal(broken.craft_json_state, 'malformed')
})