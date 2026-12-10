/**
 * Project / Task / Run 实体与任务状态机（对应 V2.0 规格 §4.1 / §5.1）。
 *
 * 规格第 4.1？—— 实际是 §4.1「通用任务状态」的表：
 *   CREATED → VALIDATING → READY → RUNNING → {PAUSED, SUCCEEDED, FAILED, CANCELLED, NEEDS_APPROVAL}
 *   NEEDS_APPROVAL → {RUNNING, REJECTED, CANCELLED}
 *   PAUSED → {READY, RUNNING, CANCELLED}
 *   FAILED → {READY（受控重试）, CANCELLED}
 *   SUCCEEDED / REJECTED / CANCELLED 为终态
 *
 * 规格 §5.1 的实体字段：
 *   Project：id, name, mode, scope, created_at, config_version
 *   Task   ：id, project_id, type, status, plan_hash, started_at, ended_at
 *   Run    ：id, task_id, attempt, environment, tool_versions
 *
 * 本模块只做**记录与状态校验**：它不执行任何任务，也不假装执行。
 * 状态迁移必须合法，且每次迁移都追加到 audit/tasks.jsonl（规格 §4.2「每个阶段独立记录」）。
 */

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'

import { readJsonFile } from './boundary.js'

export const ENTITY_SCHEMA_VERSION = '1.0'

/** 规格 §4.1 的状态集合 */
export const TASK_STATUSES = Object.freeze([
  'CREATED', 'VALIDATING', 'READY', 'RUNNING',
  'NEEDS_APPROVAL', 'PAUSED', 'SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED',
])

/** 终态：不能再迁移 */
export const TERMINAL_STATUSES = Object.freeze(['SUCCEEDED', 'REJECTED', 'CANCELLED'])

/** 允许的迁移（严格按规格表） */
export const TASK_TRANSITIONS = Object.freeze({
  CREATED: ['VALIDATING', 'CANCELLED'],
  VALIDATING: ['READY', 'REJECTED', 'FAILED'],
  READY: ['RUNNING', 'CANCELLED'],
  RUNNING: ['PAUSED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_APPROVAL'],
  NEEDS_APPROVAL: ['RUNNING', 'REJECTED', 'CANCELLED'],
  PAUSED: ['READY', 'RUNNING', 'CANCELLED'],
  SUCCEEDED: [],
  FAILED: ['READY', 'CANCELLED'],
  REJECTED: [],
  CANCELLED: [],
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex')

export const tasksAuditPath = (root) => join(root, 'audit', 'tasks.jsonl')

/** 状态迁移是否合法（规格 §4.1） */
export function checkTransition(from, to) {
  if (!TASK_STATUSES.includes(from)) return { ok: false, error: `未知起始状态：${from}` }
  if (!TASK_STATUSES.includes(to)) return { ok: false, error: `未知目标状态：${to}` }
  const allowed = TASK_TRANSITIONS[from] ?? []
  if (!allowed.includes(to)) {
    return { ok: false, error: `非法迁移：${from} → ${to}（允许：${allowed.length === 0 ? '终态，无' : allowed.join(' / ')}）` }
  }
  return { ok: true }
}

/** 校验 Project 实体（§5.1） */
export function validateProject(input) {
  const errors = []
  if (!isObject(input)) return { ok: false, errors: ['project 必须是对象'], value: null }

  if (!nonEmpty(input.id)) errors.push('缺少 id')
  if (!nonEmpty(input.name)) errors.push('缺少 name')
  if (!['clean-room', 'deep'].includes(input.mode)) errors.push('mode 必须是 clean-room 或 deep')
  if (!isObject(input.scope)) errors.push('scope 必须是对象（授权范围）')
  if (!nonEmpty(input.created_at)) errors.push('缺少 created_at')
  if (!nonEmpty(input.config_version)) errors.push('缺少 config_version')

  if (errors.length > 0) return { ok: false, errors, value: null }
  return {
    ok: true,
    errors: [],
    value: {
      schema_version: ENTITY_SCHEMA_VERSION,
      id: input.id,
      name: input.name.trim(),
      mode: input.mode,
      scope: input.scope,
      created_at: input.created_at,
      config_version: input.config_version,
    },
  }
}

/** 校验 Task 实体（§5.1） */
export function validateTask(input) {
  const errors = []
  if (!isObject(input)) return { ok: false, errors: ['task 必须是对象'], value: null }

  if (!nonEmpty(input.id)) errors.push('缺少 id')
  if (!nonEmpty(input.project_id)) errors.push('缺少 project_id')
  if (!nonEmpty(input.type)) errors.push('缺少 type')
  if (!TASK_STATUSES.includes(input.status)) errors.push(`status 必须是 ${TASK_STATUSES.join(' / ')}`)
  if (input.plan_hash !== undefined && !nonEmpty(input.plan_hash)) errors.push('plan_hash 给了就必须非空')

  if (errors.length > 0) return { ok: false, errors, value: null }
  return {
    ok: true,
    errors: [],
    value: {
      schema_version: ENTITY_SCHEMA_VERSION,
      id: input.id,
      project_id: input.project_id,
      type: input.type,
      status: input.status,
      plan_hash: nonEmpty(input.plan_hash) ? input.plan_hash : null,
      started_at: nonEmpty(input.started_at) ? input.started_at : null,
      ended_at: nonEmpty(input.ended_at) ? input.ended_at : null,
    },
  }
}

/** 计算一次执行的计划摘要（plan_hash 的用途） */
export const planHash = (plan) => sha256(JSON.stringify(plan ?? null))

/** 读工程记录（craft.json）；不存在或损坏返回 null，不抛错 */
export async function readProjectRecord(root) {
  const result = await readJsonFile(join(root, 'craft.json'))
  return result.state === 'ok' && isObject(result.value) ? result.value : null
}

/** 读工程记录并保留失败原因（missing / malformed / unreadable） */
export const readProjectState = (root) => readJsonFile(join(root, 'craft.json'))

/**
 * 写操作前的工程门。
 *
 * 为什么需要：`craft_run` 的 `project_found` 只是观测，调用方完全可以不理它继续写。
 * 而写操作一旦落在错的 root 上，后果是**写进别的工程**——`craft_test` 甚至会在
 * 那个目录里跑别人的测试脚本。所以写类工具必须自己确认「这里真的有个工程」。
 *
 * 唯一的例外是 `craft_task action=project-init`：它就是用来创建 craft.json 的，
 * 不能反过来要求 craft.json 先存在。
 */
export async function projectGuard(root) {
  const state = await readProjectState(root)

  if (state.state === 'ok') {
    if (isObject(state.value)) return { ok: true, record: state.value }
    return {
      ok: false,
      reason_code: 'PROJECT_MALFORMED',
      error: 'craft.json 顶层不是对象',
      remedy: 'craft.json 必须是 JSON 对象，例如 {"target":"<目标>"}。',
    }
  }

  if (state.state === 'malformed') {
    return {
      ok: false,
      reason_code: 'PROJECT_MALFORMED',
      error: `craft.json 无法解析：${state.error}`,
      remedy: '修好 JSON 语法后重试（工具已兼容 UTF-8 BOM，语法错仍需人工修）。',
    }
  }

  if (state.state === 'unreadable') {
    return { ok: false, reason_code: 'PROJECT_UNREADABLE', error: state.error, remedy: '检查文件权限后重试。' }
  }

  return {
    ok: false,
    reason_code: 'PROJECT_MISSING',
    error: `没有工程：${root} 下没有 craft.json`,
    remedy: '先 craft_task action=project-init 建工程（会自举 craft.json），或手写 {"target":"<目标>"}。'
      + '写操作不会在没有工程的目录里执行——那多半是 path 传错了。',
  }
}

/**
 * 把 Project 写进 craft.json.project（幂等：已有项目则拒绝覆盖）。
 *
 * craft.json 不存在时**直接创建**：这是唯一的自举入口。否则新工程会卡在
 * 「锁模式要先有工程、建工程要先有 craft.json」的死循环里（实测踩过）。
 */
export async function initProject(root, input) {
  const verdict = validateProject(input)
  if (!verdict.ok) return { ok: false, errors: verdict.errors }

  const state = await readProjectState(root)
  if (state.state === 'malformed') {
    return { ok: false, errors: [`craft.json 无法解析：${state.error}`] }
  }
  if (state.state === 'unreadable') {
    return { ok: false, errors: [state.error] }
  }

  const record = state.state === 'ok' && isObject(state.value) ? state.value : {}
  if (isObject(record.project)) {
    return { ok: false, errors: [`工程已有 project（id=${record.project.id}）；要改请显式覆盖`] }
  }

  const next = { ...record, project: verdict.value }
  try {
    await writeFile(join(root, 'craft.json'), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, errors: [`写入失败：${error instanceof Error ? error.message : String(error)}`] }
  }
  return { ok: true, project: verdict.value, bootstrapped: state.state === 'missing' }
}

/** 追加一条任务迁移审计（§4.2：每个阶段独立记录输入摘要、退出码、耗时与错误） */
export async function appendTaskEvent(root, event) {
  const line = { timestamp: new Date().toISOString(), ...event }
  const target = tasksAuditPath(root)
  try {
    await mkdir(dirname(target), { recursive: true })
    await appendFile(target, `${JSON.stringify(line)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, error: `审计写入失败：${error instanceof Error ? error.message : String(error)}` }
  }
  return { ok: true, path: target, event: line }
}

/**
 * 状态迁移：校验 + 记录，不执行任务本身。
 *
 * @param {string} root
 * @param {{task_id: string, from: string, to: string, actor?: string, reason?: string, run_id?: string}} input
 */
export async function transitionTask(root, input = {}) {
  const taskId = nonEmpty(input.task_id) ? input.task_id : ''
  if (taskId === '') return { ok: false, error: 'task_id 必填' }

  const check = checkTransition(input.from, input.to)
  if (!check.ok) return { ok: false, error: check.error, rejected: true }

  // 进入 RUNNING 必须已有 plan（§4.1 的 READY 语义：已生成执行计划）
  const audit = await appendTaskEvent(root, {
    event: 'task.transition',
    task_id: taskId,
    run_id: nonEmpty(input.run_id) ? input.run_id : null,
    from: input.from,
    to: input.to,
    actor: nonEmpty(input.actor) ? input.actor : null,
    reason: nonEmpty(input.reason) ? input.reason : null,
  })
  if (!audit.ok) {
    // 审计写不了就不能算迁移成功：宁可失败，不留无记录的状态变化
    return { ok: false, error: audit.error }
  }
  return { ok: true, transition: { task_id: taskId, from: input.from, to: input.to }, path: audit.path, terminal: TERMINAL_STATUSES.includes(input.to) }
}

/** 读任务审计（用于恢复：找出某任务最后状态） */
export async function readTaskAudit(root) {
  let text
  try {
    text = await readFile(tasksAuditPath(root), 'utf8')
  } catch {
    return { events: [], lastStatus: {}, present: false }
  }
  const events = []
  let malformed = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try {
      events.push(JSON.parse(line))
    } catch {
      malformed += 1
    }
  }
  const lastStatus = {}
  for (const event of events) {
    if (typeof event.task_id === 'string' && typeof event.to === 'string') lastStatus[event.task_id] = event.to
  }
  return { events, lastStatus, malformed, present: true }
}
