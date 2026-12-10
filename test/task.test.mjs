/**
 * Project / Task / Run 与任务状态机（规格 §4.1 / §5.1）的测试。
 *
 * 重点：状态迁移必须**严格按规格表**；非法迁移要拒；每次迁移都要留审计。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ENTITY_SCHEMA_VERSION,
  TASK_STATUSES,
  TASK_TRANSITIONS,
  TERMINAL_STATUSES,
  checkTransition,
  initProject,
  planHash,
  readTaskAudit,
  transitionTask,
  validateProject,
  validateTask,
} from '../project.js'
import { taskTool } from '../tools.js'

const makeProject = async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-task-'))
  await writeFile(join(root, 'craft.json'), JSON.stringify({ mode: 'clean-room' }), 'utf8')
  return root
}

const goodProject = () => ({
  id: 'project-001',
  name: '设置页复刻',
  mode: 'clean-room',
  scope: { target: 'https://example.test', allowed: ['可见页面'] },
  created_at: '2026-12-10T00:00:00Z',
  config_version: '1',
})

// ── 状态集合与迁移表 ─────────────────────────────────────

test('§4.1 状态集合与规格一致', () => {
  assert.deepEqual([...TASK_STATUSES], [
    'CREATED', 'VALIDATING', 'READY', 'RUNNING',
    'NEEDS_APPROVAL', 'PAUSED', 'SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED',
  ])
  assert.deepEqual([...TERMINAL_STATUSES], ['SUCCEEDED', 'REJECTED', 'CANCELLED'])
})

test('§4.1 正常路径可迁：CREATED→VALIDATING→READY→RUNNING→SUCCEEDED', () => {
  const path = ['CREATED', 'VALIDATING', 'READY', 'RUNNING', 'SUCCEEDED']
  for (let i = 0; i < path.length - 1; i += 1) {
    assert.equal(checkTransition(path[i], path[i + 1]).ok, true, `${path[i]}→${path[i + 1]}`)
  }
})

test('§4.1 非法迁移被拒（含跳步与终态后迁移）', () => {
  for (const [from, to] of [
    ['CREATED', 'RUNNING'],
    ['READY', 'SUCCEEDED'],
    ['SUCCEEDED', 'RUNNING'],
    ['REJECTED', 'READY'],
    ['CANCELLED', 'RUNNING'],
    ['PAUSED', 'SUCCEEDED'],
  ]) {
    assert.equal(checkTransition(from, to).ok, false, `${from}→${to} 应当被拒`)
  }
})

test('§4.1 每个状态的允许目标与迁移表一致', () => {
  for (const status of TASK_STATUSES) {
    const allowed = TASK_TRANSITIONS[status]
    assert.ok(Array.isArray(allowed), `${status} 缺迁移表`)
    for (const to of allowed) {
      assert.equal(checkTransition(status, to).ok, true, `${status}→${to} 应当允许`)
    }
  }
})

test('§4.1 未知状态被拒', () => {
  assert.equal(checkTransition('DONE', 'READY').ok, false)
  assert.equal(checkTransition('READY', 'DONE').ok, false)
})

// ── 实体校验 ─────────────────────────────────────────────

test('§5.1 Project 校验：缺字段被点名，合格则补 schema_version', () => {
  const ok = validateProject(goodProject())
  assert.equal(ok.ok, true, JSON.stringify(ok.errors))
  assert.equal(ok.value.schema_version, ENTITY_SCHEMA_VERSION)

  for (const field of ['id', 'name', 'mode', 'scope', 'created_at', 'config_version']) {
    const broken = goodProject()
    delete broken[field]
    const verdict = validateProject(broken)
    assert.equal(verdict.ok, false, `缺 ${field} 应失败`)
  }

  assert.equal(validateProject({ ...goodProject(), mode: 'grey' }).ok, false, 'mode 只允许两种')
})

test('§5.1 Task 校验：状态必须在枚举内', () => {
  const ok = validateTask({ id: 't1', project_id: 'p1', type: 'study', status: 'READY' })
  assert.equal(ok.ok, true, JSON.stringify(ok.errors))
  assert.equal(ok.value.started_at, null)

  const bad = validateTask({ id: 't1', project_id: 'p1', type: 'study', status: 'DONE' })
  assert.equal(bad.ok, false)
})

test('planHash 稳定且区分不同计划', () => {
  assert.equal(planHash({ a: 1 }), planHash({ a: 1 }))
  assert.notEqual(planHash({ a: 1 }), planHash({ a: 2 }))
  assert.equal(planHash({ a: 1 }).length, 64)
})

// ── 写入与审计 ───────────────────────────────────────────

test('project-init 写入 craft.json.project，且不可重复初始化', async () => {
  const root = await makeProject()
  try {
    const first = await initProject(root, goodProject())
    assert.equal(first.ok, true, JSON.stringify(first.errors))

    const record = JSON.parse(await readFile(join(root, 'craft.json'), 'utf8'))
    assert.equal(record.project.id, 'project-001')
    assert.equal(record.mode, 'clean-room', '其它字段必须保留')

    const second = await initProject(root, goodProject())
    assert.equal(second.ok, false, '重复初始化应被拒')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('transition 写审计；非法迁移不写', async () => {
  const root = await makeProject()
  try {
    const legal = await transitionTask(root, { task_id: 't1', from: 'CREATED', to: 'VALIDATING', actor: 'me' })
    assert.equal(legal.ok, true, JSON.stringify(legal))

    const illegal = await transitionTask(root, { task_id: 't1', from: 'VALIDATING', to: 'RUNNING' })
    assert.equal(illegal.ok, false)
    assert.match(illegal.error, /非法迁移/)

    const audit = await readTaskAudit(root)
    assert.equal(audit.events.length, 1, '只有合法迁移被记录')
    assert.equal(audit.lastStatus.t1, 'VALIDATING')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('transition：缺 task_id 被拒', async () => {
  const root = await makeProject()
  try {
    const result = await transitionTask(root, { from: 'CREATED', to: 'VALIDATING' })
    assert.equal(result.ok, false)
    assert.match(result.error, /task_id/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('readTaskAudit：多个任务各自保留最后状态', async () => {
  const root = await makeProject()
  try {
    await transitionTask(root, { task_id: 'a', from: 'CREATED', to: 'VALIDATING' })
    await transitionTask(root, { task_id: 'a', from: 'VALIDATING', to: 'READY' })
    await transitionTask(root, { task_id: 'b', from: 'CREATED', to: 'CANCELLED' })
    const audit = await readTaskAudit(root)
    assert.equal(audit.lastStatus.a, 'READY')
    assert.equal(audit.lastStatus.b, 'CANCELLED')
    assert.equal(audit.events.length, 3)
    assert.equal(audit.malformed, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── 工具层 ───────────────────────────────────────────────

test('craft_task 工具：project-init / transition / status', async () => {
  const root = await makeProject()
  try {
    const tool = taskTool()

    const init = await tool.execute({ action: 'project-init', path: root, project: goodProject() })
    assert.equal(init.ok, true, JSON.stringify(init.errors))

    const move = await tool.execute({ action: 'transition', path: root, taskId: 't9', from: 'CREATED', to: 'VALIDATING' })
    assert.equal(move.ok, true, JSON.stringify(move))

    const status = await tool.execute({ action: 'status', path: root })
    assert.equal(status.ok, true)
    assert.equal(status.last_status.t9, 'VALIDATING')

    assert.equal((await tool.execute({ action: 'nope', path: root })).ok, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_task 的 transition 明确只记录，不执行任务', async () => {
  const root = await makeProject()
  try {
    const result = await taskTool().execute({ action: 'transition', path: root, taskId: 't', from: 'READY', to: 'RUNNING' })
    assert.equal(result.ok, true)
    // 没有任何副作用文件被创建（除了 audit/tasks.jsonl）
    const { readdir } = await import('node:fs/promises')
    const entries = (await readdir(root)).sort()
    assert.deepEqual(entries, ['audit', 'craft.json'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
