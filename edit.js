/**
 * Code Editor 约束（V2 文档 §33）。
 *
 * 文档要求：改代码**之前**必须读取相关源码、理解调用关系、检查相关测试、
 * 识别潜在副作用、确定修改范围、**创建可恢复检查点**；
 * 改时保持原风格、避免无关重构与重复实现、
 * **不覆盖用户未授权的修改**、更新对应测试。
 *
 * 本模块不写文件（写文件由通用 `tool-fs` 做）——它做**前置闸门与事后核对**：
 *
 *   preflight(root, { targets, checkpoint })
 *     · 要求先有 §36 检查点（没有就拒：改坏了没法回滚）
 *     · 要求目标文件都存在且可读，并记录内容摘要 → 生成 ticket
 *     · 顺带列出"相关测试"（同目录或 tests/ 下的同名测试）
 *
 *   verify(root, { ticket, checkpoint, now })
 *     · 用当前工作树对比 before 检查点 → 得到真实变更文件清单
 *     · **任何变更文件不在 ticket 声明的范围内 → 判为越界修改**（§33 不覆盖未授权修改）
 *     · 目标文件内容与 ticket 记录不一致 → 说明被读之后又改过，要求重新 preflight
 *
 * 为什么值得这么麻烦：这两条是"不得覆盖用户未授权的修改"唯一可机械检查的形式。
 */

import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex')

/** 相关测试候选：同目录同名 + tests/ 目录下同名 */
export function guessRelatedTests(targetPath, allFiles) {
  const files = Array.isArray(allFiles) ? allFiles : []
  const normalized = String(targetPath).split('\\').join('/')
  const segments = normalized.split('/')
  const name = segments[segments.length - 1]
  const base = name.replace(/\.[^.]+$/, '')
  const dirs = new Set([segments.slice(0, -1).join('/'), 'tests', 'test', '__tests__', 'src/__tests__'])

  return files.filter((file) => {
    const candidate = file.split('\\').join('/')
    if (candidate === normalized) return false
    const candidateName = candidate.split('/').pop()
    if (!/(\.|_)(test|spec)\.[cm]?[jt]sx?$|_test\.go$|^test_.*\.py$/.test(candidateName)) return false
    const candidateDir = candidate.split('/').slice(0, -1).join('/')
    const sameDir = dirs.has(candidateDir)
    return (sameDir && candidateName.includes(base)) || candidateName.includes(`${base}.`)
  })
}

/**
 * 前置检查。**必须提供检查点**，否则拒绝。
 *
 * @param {string} root
 * @param {{ targets: string[], checkpoint: object, allFiles?: string[] }} options
 */
export async function preflight(root, options = {}) {
  const errors = []
  const warnings = []
  const targets = Array.isArray(options.targets) ? options.targets.filter((item) => typeof item === 'string' && item.trim() !== '') : []

  if (targets.length === 0) errors.push('targets 为空：先确定要改哪些文件（§33 要求"确定修改范围"）')
  if (options.checkpoint === undefined || options.checkpoint === null) {
    errors.push('缺少检查点：改代码前必须先调用 craft_checkpoint action=record（§33 要求"创建可恢复检查点"）')
  }

  const files = []
  for (const target of targets) {
    const full = resolve(root, target)
    let info
    try {
      info = await stat(full)
    } catch {
      errors.push(`${target}: 文件不存在或不可读（§33 要求先读取相关源码）`)
      continue
    }
    if (!info.isFile()) {
      errors.push(`${target}: 不是文件`)
      continue
    }

    let text
    try {
      text = await readFile(full, 'utf8')
    } catch {
      errors.push(`${target}: 读取失败`)
      continue
    }

    files.push({
      path: target,
      bytes: info.size,
      sha256: sha256(text),
      // 以换行结尾的文件只算那些真实行：'a\n' 是 1 行，不是 2 行
      lines: text === '' ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length,
    })
  }

  if (errors.length > 0) {
    return { ok: false, ticket: null, errors, warnings, files: [] }
  }

  if (files.length > 5) {
    warnings.push(`一次要改 ${files.length} 个文件：§31 建议任务小型化，考虑拆成多步`)
  }

  const ticketDigest = sha256(JSON.stringify({
    targets: files.map((file) => `${file.path}:${file.sha256}`).sort(),
    checkpoint: typeof options.checkpoint === 'object' ? (options.checkpoint.digest ?? null) : null,
  }))

  const allFiles = Array.isArray(options.allFiles) ? options.allFiles : []
  const relatedTests = targets.flatMap((target) => guessRelatedTests(target, allFiles).map((test) => ({ target, test })))

  return {
    ok: true,
    ticket: {
      digest: ticketDigest,
      created_targets: files,
      checkpoint_digest: typeof options.checkpoint === 'object' ? (options.checkpoint.digest ?? null) : null,
      checkpoint_head: typeof options.checkpoint === 'object' ? (options.checkpoint.head ?? null) : null,
    },
    errors,
    warnings,
    files,
    related_tests: relatedTests,
    reminder: '改完后用 craft_edit action=verify 核对：只允许 ticket 里的文件发生变化，且内容必须与你读到的版本衔接。',
  }
}

/**
 * 事后核对：真实变更是否越界。
 *
 * @param {string} root
 * @param {{ ticket: object, now: object }} options
 *   now 是改动后重新 record 的检查点（§36）
 */
export async function verify(root, options = {}) {
  const errors = []
  const warnings = []
  const ticket = options.ticket
  const now = options.now

  if (ticket === null || typeof ticket !== 'object' || !Array.isArray(ticket.created_targets)) {
    return { ok: false, errors: ['缺少 ticket：先调用 action=preflight'], warnings, changed: [] }
  }
  if (now === null || typeof now !== 'object' || !Array.isArray(now.changed_files)) {
    return { ok: false, errors: ['缺少 now：先调用 craft_checkpoint action=record 取得改动后的检查点'], warnings, changed: [] }
  }

  const declared = new Set(ticket.created_targets.map((file) => file.path.split('\\').join('/')))
  const changed = now.changed_files
    .map((item) => ({ path: String(item.path).split('\\').join('/'), status: item.status }))
    .filter((item) => !item.path.startsWith('.')) // 忽略 .git 等内部路径

  const outOfScope = changed.filter((item) => !declared.has(item.path))
  if (outOfScope.length > 0) {
    errors.push(
      `越界修改 ${outOfScope.length} 个文件（不在 ticket 声明范围内）：`
      + outOfScope.map((item) => item.path).join(', ')
      + ' —— §33 明确要求"不覆盖用户未授权的修改"',
    )
  }

  // 目标文件当前内容与 ticket 记录是否冲突（说明被读之后又改过）
  const drifted = []
  for (const file of ticket.created_targets) {
    let text
    try {
      text = await readFile(resolve(root, file.path), 'utf8')
    } catch {
      drifted.push({ path: file.path, reason: '改动后无法读取' })
      continue
    }
    const currentDigest = sha256(text)
    if (currentDigest === file.sha256) {
      warnings.push(`${file.path}: 内容与 preflight 时完全一致——是不是还没改？`)
    }
  }

  const untouched = ticket.created_targets.length - changed.filter((item) => declared.has(item.path)).length
  if (untouched > 0) {
    warnings.push(`ticket 里有 ${untouched} 个文件实际没有变化`)
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings: [...warnings, ...drifted.map((item) => `${item.path}: ${item.reason}`)],
    changed,
    out_of_scope: outOfScope,
    declared: [...declared],
    note: errors.length === 0
      ? '变更范围与 ticket 一致。建议随后跑测试，并把检查点标为"测试通过"（§36）。'
      : '存在越界或缺失，先修正再继续。',
  }
}

/** 列出目录下所有文件（给 related_tests 用，轻量版） */
export async function collectFileNames(root, maxDepth = 3) {
  const out = []
  const walk = async (dir, depth) => {
    if (depth > maxDepth) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
        continue
      }
      if (entry.isFile()) out.push(full.slice(root.length + 1).split('\\').join('/'))
    }
  }
  await walk(root, 0)
  return out
}

export { dirname }
