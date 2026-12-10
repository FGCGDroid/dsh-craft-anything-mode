/**
 * 工具边界层：把「函数返回值」变成「工具返回值」。
 *
 * 两个必须在边界上解决的问题（都实测踩过）：
 *
 * 1. **`undefined` 会毒掉整个响应。**
 *    工具返回的对象里只要有一个 `undefined` 值，宿主就可能判定
 *    `value is not lossless JSON` 并**丢弃整条结果**——而磁盘副作用已经发生。
 *    实测受影响：`craft_mode`（note）、`craft_checkpoint`（label）、`craft_task`（last_status）。
 *    三个工具在「单元测试里通过、走工具接口就报错」。
 *
 * 2. **UTF-8 BOM 会让 JSON.parse 直接抛错。**
 *    Windows 上 PowerShell 5.1 的 `Set-Content -Encoding utf8`、
 *    记事本另存为、部分编辑器都会带 BOM；随后 `JSON.parse` 失败被 `catch` 吞掉，
 *    错误被说成「文件不存在」——方向完全错了。
 *
 * 本模块不改变任何业务语义：只做 strip BOM、区分 missing/malformed、剥 undefined。
 */

import { readFile } from 'node:fs/promises'

/** 去掉 UTF-8 BOM（U+FEFF）；同时容忍零宽空格被误写入的情况 */
export const stripBom = (text) =>
  typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text

/**
 * 读一个 JSON 文件，并**区分**三种失败：
 *
 *   { state: 'ok', value, error: null }
 *   { state: 'missing', value: null, error: null }        // ENOENT
 *   { state: 'unreadable', value: null, error }           // EACCES / EISDIR …
 *   { state: 'malformed', value: null, error }            // 空文件 / JSON 语法错（含 BOM 已剥）
 *
 * @param {string} file
 */
export async function readJsonFile(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing', value: null, error: null }
    return {
      state: 'unreadable',
      value: null,
      error: `读取失败（${code ?? 'UNKNOWN'}）：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const text = stripBom(raw)
  if (text.trim() === '') return { state: 'malformed', value: null, error: '文件为空' }

  try {
    return { state: 'ok', value: JSON.parse(text), error: null }
  } catch (error) {
    return {
      state: 'malformed',
      value: null,
      error: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * 深度剥掉 `undefined`：对象里的键直接删除，数组里的元素变成 `null`。
 * 其余值原样保留（含 null / false / 0 / ''）。
 *
 * 不改变顺序，不折叠结构；遇到循环引用终止展开（工具结果本不该有，防御性处理）。
 */
export function toJsonSafe(value, seen = new WeakSet()) {
  if (value === undefined) return undefined // 由调用方决定丢弃还是置 null
  if (value === null) return null

  const type = typeof value
  if (type !== 'object') return type === 'bigint' ? value.toString() : value
  if (value instanceof Date) return value.toISOString()
  if (seen.has(value)) return null
  seen.add(value)

  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const safe = toJsonSafe(item, seen)
        return safe === undefined ? null : safe
      })
    }
    if (typeof value.toJSON === 'function') return toJsonSafe(value.toJSON(), seen)

    const out = {}
    for (const [key, item] of Object.entries(value)) {
      const safe = toJsonSafe(item, seen)
      if (safe === undefined) continue // 关键：丢掉 undefined 键，而不是留一个空洞
      out[key] = safe
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * 包一层 `execute`：任何工具结果先过边界，再交给宿主。
 * 业务函数本身不必关心 JSON 可序列化问题。
 */
export function wrapTool(definition) {
  if (!definition || typeof definition.execute !== 'function') return definition
  return {
    ...definition,
    async execute(args, context) {
      const result = await definition.execute(args, context)
      const safe = toJsonSafe(result)
      return safe === undefined ? null : safe
    },
  }
}
