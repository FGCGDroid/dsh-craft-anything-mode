/**
 * Test Runner（V2 文档 §34）。
 *
 * 文档要求：支持单元测试、集成测试、类型检查、静态检查、构建测试、安全测试；
 * **测试命令必须先经过项目脚本识别和安全检查；禁止自动执行未知测试脚本。**
 *
 * 因此本模块最重要的一句是：
 *   **不在白名单里的命令一律拒绝，没有 override。**
 * 文档说的是"禁止"，不是"请谨慎"。
 *
 * 白名单是"命令 + 参数前缀"级，不是"包含某个词"级——后者能被
 * `npm test && curl evil` 这样的写法绕过。
 */

import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { readJsonFile } from './boundary.js'

const execFileAsync = promisify(execFile)

/** 允许的测试命令：`[可执行文件, 允许的第一个参数...]` */
export const ALLOWED_COMMANDS = Object.freeze([
  { command: 'node', args: ['--test'], kind: '测试' },
  { command: 'npm', args: ['test'], kind: '测试' },
  { command: 'npm', args: ['run'], kind: '脚本' },
  { command: 'pnpm', args: ['test'], kind: '测试' },
  { command: 'pnpm', args: ['run'], kind: '脚本' },
  { command: 'npx', args: ['tsc'], kind: '类型检查' },
  { command: 'npx', args: ['eslint'], kind: '静态检查' },
  { command: 'tsc', args: [], kind: '类型检查' },
  { command: 'eslint', args: [], kind: '静态检查' },
  { command: 'pytest', args: [], kind: '测试' },
  { command: 'go', args: ['test'], kind: '测试' },
  { command: 'cargo', args: ['test'], kind: '测试' },
  { command: 'cargo', args: ['check'], kind: '类型检查' },
  { command: 'cargo', args: ['clippy'], kind: '静态检查' },
])

/** 能绕过"单命令"假设的 shell 元字符 */
const SHELL_METACHARACTERS = /[;&|<>$`(){}\[\]\n\r]/

/** 项目里可识别的脚本名（按用途归类） */
const SCRIPT_KINDS = [
  { match: /^(test|tests|spec)$/i, kind: '测试' },
  { match: /^test:/i, kind: '测试' },
  { match: /^(lint|eslint)$/i, kind: '静态检查' },
  { match: /^(typecheck|type-check|tsc)$/i, kind: '类型检查' },
  { match: /^build$/i, kind: '构建' },
  { match: /^(audit|security|sast)$/i, kind: '安全测试' },
]

/**
 * 识别项目里**已声明**的测试类脚本。只读 package.json，不执行任何东西。
 */
export async function detectScripts(root) {
  // BOM-safe：Windows 上用 PowerShell / 记事本写出的 package.json 常带 BOM，
  // 裸 JSON.parse 会失败，结果被误报成「没有 manifest」（实测踩过）。
  const state = await readJsonFile(join(root, 'package.json'))
  const record = state.state === 'ok' && state.value !== null && typeof state.value === 'object' ? state.value : null

  const scripts = record !== null && typeof record === 'object' && record.scripts && typeof record.scripts === 'object'
    ? record.scripts
    : {}

  const found = []
  for (const [name, body] of Object.entries(scripts)) {
    if (typeof body !== 'string') continue
    const kind = SCRIPT_KINDS.find((entry) => entry.match.test(name))
    if (kind === undefined) continue
    found.push({ name, kind: kind.kind, body })
  }

  return {
    hasManifest: record !== null,
    scripts: found,
    /** 只有 package.json 里真实存在的脚本名，才算"已知脚本" */
    declared: new Set(found.map((entry) => entry.name)),
  }
}

/**
 * 安全检查 + 白名单判定。
 * @returns {{ allowed: boolean, reason?: string, kind?: string }}
 */
export function checkCommand(command, declaredScripts) {
  if (typeof command !== 'string' || command.trim() === '') {
    return { allowed: false, reason: '命令为空' }
  }

  const trimmed = command.trim()

  if (SHELL_METACHARACTERS.test(trimmed)) {
    return { allowed: false, reason: '命令含 shell 元字符（; & | < > $ ` ( ) 等）：本执行器不经过 shell，且这类写法能绕过单命令假设' }
  }

  const parts = trimmed.split(/\s+/)
  const [exe, ...args] = parts

  const entry = ALLOWED_COMMANDS.find((item) => item.command === exe
    && (item.args.length === 0 || (args[0] !== undefined && item.args[0] === args[0])))
  if (entry === undefined) {
    return {
      allowed: false,
      reason: `命令「${exe}${args[0] === undefined ? '' : ` ${args[0]}`}」不在白名单内（§34 禁止自动执行未知测试脚本，无 override）`,
    }
  }

  // npm/pnpm run <name> 必须是 package.json 里真实声明的脚本
  if ((exe === 'npm' || exe === 'pnpm') && (args[0] === 'run' || args[0] === 'test')) {
    if (args[0] === 'run') {
      const scriptName = args[1]
      if (scriptName === undefined) return { allowed: false, reason: '缺少脚本名' }
      if (!(declaredScripts instanceof Set) || !declaredScripts.has(scriptName)) {
        return { allowed: false, reason: `脚本「${scriptName}」不是 package.json 里声明的测试类脚本` }
      }
    }
  }

  return { allowed: true, kind: entry.kind }
}

/** 默认执行器：不经 shell，超时与输出上限受控 */
export async function defaultRun(root, command, options = {}) {
  const parts = command.trim().split(/\s+/)
  const [exe, ...args] = parts
  const timeout = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 120000

  try {
    const { stdout, stderr } = await execFileAsync(exe, args, {
      cwd: root,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    })
    return { ok: true, exitCode: 0, stdout, stderr }
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`找不到可执行文件「${exe}」`)
    if (error?.code === 'EPERM') {
      throw new Error('当前沙箱禁止子进程管道（EPERM）：无法执行测试。'
        + '请改用允许子进程的模式，或注入自定义执行器。')
    }
    return {
      ok: false,
      exitCode: Number.isInteger(error?.code) ? error.code : 1,
      stdout: typeof error?.stdout === 'string' ? error.stdout : '',
      stderr: typeof error?.stderr === 'string' ? error.stderr : (error instanceof Error ? error.message : ''),
    }
  }
}

const tail = (text, max = 2000) => (typeof text === 'string' && text.length > max ? text.slice(-max) : (text ?? ''))

/**
 * 执行一个**已通过白名单**的测试命令。
 *
 * @param {string} root
 * @param {{ command: string, timeoutMs?: number, run?: Function }} options
 */
export async function runTests(root, options = {}) {
  const detection = await detectScripts(root)
  const verdict = checkCommand(options.command, detection.declared)

  if (!verdict.allowed) {
    return {
      ok: false,
      refused: true,
      command: options.command,
      reason: verdict.reason,
      available_scripts: detection.scripts,
      note: '§34：测试命令必须先经过项目脚本识别与安全检查；未识别或被拒的命令不会执行。',
    }
  }

  const run = typeof options.run === 'function' ? options.run : defaultRun
  let outcome
  try {
    outcome = await run(root, options.command, { timeoutMs: options.timeoutMs })
  } catch (error) {
    return {
      ok: false,
      refused: false,
      command: options.command,
      reason: error instanceof Error ? error.message : String(error),
      available_scripts: detection.scripts,
    }
  }

  return {
    ok: outcome.ok === true,
    refused: false,
    command: options.command,
    kind: verdict.kind,
    exitCode: outcome.exitCode,
    stdout_tail: tail(outcome.stdout),
    stderr_tail: tail(outcome.stderr),
    summary: outcome.ok === true
      ? `${verdict.kind}通过：${options.command}`
      : `${verdict.kind}失败（exit ${outcome.exitCode}）：${options.command}`,
    available_scripts: detection.scripts,
  }
}
