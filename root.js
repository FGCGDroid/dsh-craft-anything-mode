/**
 * 工程根目录解析（修 0.11.1 的真实缺陷）。
 *
 * 问题：以前所有工具都是 `resolve(args?.path ?? '.')`。
 * `resolve('.')` 等于**宿主进程启动时的 cwd**——DSH 桌面版这里是 profile 目录
 * （`…\.dsh\profiles\desktop`），而会话工作目录是另一个概念。
 * 于是"不给 path"的调用会去读 profile：`craft_test` 会看 profile 的 package.json，
 * `craft_mode`/`craft_task` 可能在 profile 里建 craft.json，`craft_run` 永远全 blocked。
 *
 * 现在的解析顺序（先到先用，且**说明来源**）：
 *   1. `args.path`            → 显式指定，永远优先（调用方意图最明确）
 *   2. 宿主 context 里的工作目录 → 逐个候选字段探测，取第一个"存在的绝对目录"
 *   3. 都没有 → **拒绝**，不回退到 process.cwd()
 *
 * 为什么不在 3 里兜底：静默读错目录比报错危险得多。报错还能改，读错会写错地方。
 *
 * context 的字段名在各 DSH 版本可能不同，所以这里按候选表探测，
 * 并把真正命中的字段名（`source`）带进返回值，便于事后核对。
 */

import { existsSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

/** 宿主 context 上可能承载"会话工作目录"的字段，按可信度排序 */
export const CONTEXT_CANDIDATES = Object.freeze([
  'cwd',
  'workspace',
  'workspaceDir',
  'workspacePath',
  'projectDir',
  'session.cwd',
  'session.workspace',
  'session.workspaceDir',
  'agent.cwd',
  'agent.workspace',
  'context.cwd',
])

const readPath = (object, dotted) => {
  let current = object
  for (const key of dotted.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    current = current[key]
  }
  return current
}

const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 解析工程根目录。
 *
 * @param {{path?: string}} args 工具参数
 * @param {object} [context] 宿主传给 execute 的第二参数
 * @returns {{ok: true, root: string, source: string}
 *          | {ok: false, reason_code: string, error: string, tried: string[]}}
 */
export function resolveRoot(args, context) {
  // 1) 显式 path 优先
  const explicit = typeof args?.path === 'string' ? args.path.trim() : ''
  if (explicit !== '') {
    return { ok: true, root: resolve(explicit), source: 'arg:path' }
  }

  // 2) 宿主注入的会话目录（由 index.js 通过 workingDirectory 服务取得，放进 context.__root）
  const injected = context?.__root
  if (injected !== null && typeof injected === 'object' && typeof injected.path === 'string' && injected.path !== '') {
    if (isDirectory(injected.path)) {
      return { ok: true, root: injected.path, source: injected.source ?? 'host:workingDirectory' }
    }
  }

  // 3) 宿主 context 候选字段
  const tried = []
  for (const key of CONTEXT_CANDIDATES) {
    const value = readPath(context, key)
    if (typeof value !== 'string' || value.trim() === '') continue
    const candidate = isAbsolute(value) ? value : resolve(value)
    tried.push(`${key} → ${candidate}`)
    if (isDirectory(candidate)) {
      return { ok: true, root: candidate, source: `context:${key}` }
    }
  }

  // 4) 拒绝（不回退 process.cwd()）
  const hostCwd = process.cwd()
  const hint = `宿主 cwd 是 ${hostCwd}${isDirectory(hostCwd) ? '' : '（不存在）'}，那是 Host 进程的启动目录，不等于会话工作目录。`
  return {
    ok: false,
    reason_code: 'ROOT_UNRESOLVED',
    error:
      '无法确定工程根目录：请显式传 path（例如 path: "D:/work/my-project"）。'
      + hint
      + (tried.length > 0 ? ` 已尝试的 context 字段：${tried.join('；')}` : ' context 里没有可用的工作目录字段。'),
    tried,
  }
}

/** 给"显式 path 但目录不存在"用的辅助判断（工具可据此报更准的错） */
export const directoryExists = isDirectory

/** 所有可能承载工作目录的 context 字段名（诊断用） */
export function describeContext(context) {
  const seen = {}
  for (const key of CONTEXT_CANDIDATES) {
    const value = readPath(context, key)
    if (value !== undefined) seen[key] = typeof value === 'string' ? value : typeof value
  }
  return seen
}
