/**
 * 模式锁与构建隔离（对应 V2.0 规格 CRAFT-F-003 / CRAFT-F-004）。
 *
 * CRAFT-F-003：净室与深度模式显式区分；**模式策略在任务开始前固定并写入审计**。
 * CRAFT-F-004：Build 阶段使用独立工作目录，**不能写入原始目标目录**。
 *
 * 规格同时要求（§6.1）：安全边界必须由代码/OS/容器实施，不能只依赖提示词。
 * 本模块能保证的是：
 *   · 模式必须在动工前写入并留痕（改模式要二次确认）
 *   · 深度模式必须有显式授权与理由
 *   · 干净构建：写入只允许落在 buildDir 内，目标资料目录一律拒写
 *   · 净室模式下读取目标目录被拒
 *
 * **它不能保证的**（必须如实说明，不夸大）：
 *   · 它不是操作系统沙箱。模型若绕过本插件直接用 fs 工具写文件，本模块拦不住。
 *   · 目标目录的判定依赖 craft.json 里声明的 `target`；没声明就只按目录名兜底。
 */

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { readJsonFile } from './boundary.js'
import { realPath } from './policy.js'

export const MODES = Object.freeze(['clean-room', 'deep'])

/** 默认构建目录与禁止写入的目标资料目录 */
export const DEFAULT_BUILD_DIR = 'app'
export const TARGET_DIRS = Object.freeze(['target', 'inputs', 'capture', 'samples'])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

export const auditPath = (root) => join(root, 'audit', 'policy.jsonl')

/** 追加一条策略审计事件（只追加） */
export async function appendAudit(root, event) {
  const line = {
    timestamp: new Date().toISOString(),
    ...event,
  }
  const target = auditPath(root)
  try {
    await mkdir(dirname(target), { recursive: true })
    await appendFile(target, `${JSON.stringify(line)}\n`, 'utf8')
    return { ok: true, path: target, event: line }
  } catch (error) {
    return { ok: false, error: `审计写入失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** 读 craft.json（不存在或损坏都返回 null，不抛错） */
export async function readCraftRecord(root) {
  const result = await readJsonFile(join(root, 'craft.json'))
  return result.state === 'ok' && isObject(result.value) ? result.value : null
}

/**
 * 读 craft.json 并保留失败原因。
 *
 * 区分 `missing` 与 `malformed` 是刻意的：把「文件损坏」报成「文件不存在」
 * 会把人往完全错误的方向带（实测：BOM 导致解析失败，却提示"先建立工程"）。
 *
 * @returns {Promise<{state: 'ok'|'missing'|'malformed'|'unreadable', record: object|null, error: string|null}>}
 */
export async function craftState(root) {
  const result = await readJsonFile(join(root, 'craft.json'))
  if (result.state === 'ok') {
    return isObject(result.value)
      ? { state: 'ok', record: result.value, error: null }
      : { state: 'malformed', record: null, error: 'craft.json 顶层不是对象' }
  }
  return { state: result.state, record: null, error: result.error }
}

/** 当前模式（未锁则 null） */
export async function currentMode(root) {
  const record = await readCraftRecord(root)
  const mode = typeof record?.mode === 'string' ? record.mode : null
  return MODES.includes(mode) ? mode : null
}

/**
 * 锁定模式（任务开始前调用一次）。
 *
 * @param {string} root
 * @param {{mode: string, authorize?: boolean, reason?: string, actor?: string, relock?: boolean}} input
 */
export async function lockMode(root, input = {}) {
  const mode = typeof input.mode === 'string' ? input.mode : ''
  if (!MODES.includes(mode)) {
    return { ok: false, reason_code: 'MODE_INVALID', error: `mode 必须是 ${MODES.join(' / ')}，实际 ${JSON.stringify(input.mode)}` }
  }

  const state = await craftState(root)
  if (state.state === 'malformed') {
    return {
      ok: false,
      reason_code: 'PROJECT_MALFORMED',
      error: `craft.json 无法解析：${state.error}`,
      remedy: '修好 craft.json 的 JSON 语法（注意别存成带 BOM 的 UTF-8，工具已兼容 BOM，但语法错仍需人工修）。',
    }
  }
  if (state.state !== 'ok') {
    return {
      ok: false,
      reason_code: 'PROJECT_MISSING',
      error: 'craft.json 不存在：先建立工程再锁模式',
      remedy: '两种方式：① 手写一个 craft.json（最小内容 {"target":"<目标>"}）；② 用 craft_task action=project-init 生成。',
    }
  }
  const record = state.record

  const previous = MODES.includes(record.mode) ? record.mode : null
  if (previous !== null && previous !== mode && input.relock !== true) {
    return {
      ok: false,
      reason_code: 'MODE_ALREADY_LOCKED',
      error: `模式已锁定为 ${previous}；改模式需显式 relock:true（会写审计）`,
      previous,
    }
  }

  // 深度模式：必须显式授权 + 理由（CRAFT-F-003）
  if (mode === 'deep') {
    if (input.authorize !== true) {
      return { ok: false, reason_code: 'DEEP_REQUIRES_AUTHORIZATION', error: '深度模式必须有 authorize:true（用户明确授权）' }
    }
    if (!nonEmpty(input.reason)) {
      return { ok: false, reason_code: 'DEEP_REQUIRES_REASON', error: '深度模式必须给出 reason（授权依据）' }
    }
  }

  const next = { ...record, mode }
  if (previous !== mode) {
    next.mode_locked_at = new Date().toISOString()
    next.mode_audit = { actor: nonEmpty(input.actor) ? input.actor : null, reason: nonEmpty(input.reason) ? input.reason : null }
  }

  try {
    await writeFile(join(root, 'craft.json'), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, reason_code: 'WRITE_FAILED', error: `写 craft.json 失败：${error instanceof Error ? error.message : String(error)}` }
  }

  const audit = await appendAudit(root, {
    event: 'mode.lock',
    mode,
    previous,
    actor: nonEmpty(input.actor) ? input.actor : null,
    reason: nonEmpty(input.reason) ? input.reason : null,
  })

  const result = {
    ok: true,
    mode,
    previous,
    audit_written: audit.ok,
  }
  // 只在审计失败时带 note：成功路径不出现 undefined（宿主会把带 undefined 的结果整条丢弃）
  if (!audit.ok) result.note = `mode 已写入，但审计写入失败：${audit.error}`
  return result
}

/** 构建目录（craft.json.buildDir 可覆盖） */
export async function buildRoot(root) {
  const record = await readCraftRecord(root)
  const dir = typeof record?.buildDir === 'string' && record.buildDir.trim() !== '' ? record.buildDir : DEFAULT_BUILD_DIR
  return resolve(root, dir)
}

const isInside = (parent, child) => {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 写入目标校验（CRAFT-F-004）。
 *
 * @param {string} root 工程根
 * @param {string} target 待写路径（相对工程根或绝对）
 * @returns {{ok: boolean, reason_code?: string, error?: string, resolved?: string}}
 */
export async function checkWriteTarget(root, target) {
  if (!nonEmpty(target)) return { ok: false, reason_code: 'TARGET_EMPTY', error: 'target 不能为空' }

  const build = await buildRoot(root)
  const resolvedTarget = realPath(isAbsolute(target) ? target : resolve(root, target), root)

  // 先判目标资料目录（无论模式都禁止写入）
  const targetDirs = TARGET_DIRS.map((dir) => realPath(resolve(root, dir), root))
  for (const [index, dir] of targetDirs.entries()) {
    if (isInside(dir, resolvedTarget)) {
      return {
        ok: false,
        reason_code: 'TARGET_DIR_READONLY',
        error: `拒绝写入 ${TARGET_DIRS[index]}/：原始目标资料目录只读（CRAFT-F-004）`,
      }
    }
  }

  // 必须落在 buildDir 内
  if (!isInside(build, resolvedTarget)) {
    return {
      ok: false,
      reason_code: 'OUTSIDE_BUILD_DIR',
      error: `拒绝写入 ${resolvedTarget}：Build 阶段只允许写入 ${build} 内（CRAFT-F-004）`,
    }
  }

  return { ok: true, resolved: resolvedTarget }
}

/**
 * 读取目标校验（CRAFT-F-003）：净室模式下不得读目标目录。
 *
 * @returns {{ok: boolean, reason_code?: string, error?: string}}
 */
export async function checkReadTarget(root, target) {
  const mode = await currentMode(root)
  if (mode === null) {
    return { ok: false, reason_code: 'MODE_NOT_LOCKED', error: '模式未锁定：动工前先调用 craft_mode action=lock（CRAFT-F-003）' }
  }
  if (mode !== 'clean-room') return { ok: true }

  const resolvedTarget = realPath(isAbsolute(target) ? target : resolve(root, target), root)
  for (const dir of TARGET_DIRS) {
    if (isInside(realPath(resolve(root, dir), root), resolvedTarget)) {
      return { ok: false, reason_code: 'CLEAN_ROOM_BLOCKS_TARGET', error: `净室模式下拒绝读取 ${dir}/（目标内部资料）` }
    }
  }
  return { ok: true }
}

export { isInside, sep }
