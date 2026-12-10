/**
 * Checkpoint Manager（V2 文档 §36）。
 *
 * 文档要求：修改前检查点、阶段完成检查点、测试通过检查点、失败状态记录、
 * 恢复说明、变更文件清单；**优先使用 Git diff 与安全的版本管理方式，
 * 不得擅自执行破坏性 Git 操作**。
 *
 * 安全设计（这是本模块最重要的部分）：
 *   1. **子命令白名单**：只允许只读的 git 子命令，任何白名单外的参数组合直接抛错。
 *      不存在 "差点执行了 reset" 的可能——因为 reset 根本不在白名单里。
 *   2. **不做写操作**：本模块从不 commit / add / checkout / stash / clean / push。
 *      检查点只是"记录当时的可比较状态"，不是"提交"。
 *   3. **可注入执行器**：`createCheckpointManager({ run })` 允许测试与受限环境替换
 *      git 调用（DSH 沙箱下 child_process 管道可能 EPERM），失败时给出可操作报错。
 *
 * 为什么检查点用 commit sha + 工作树快照摘要：
 *   这样"恢复说明"能落到具体提交，而"变更文件清单"来自只读的 status/diff，
 *   既满足文档要求，又不需要任何破坏性动作。
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 只读子命令白名单。新增条目必须同样只读。 */
export const READ_ONLY_GIT_COMMANDS = Object.freeze([
  'rev-parse',
  'status',
  'diff',
  'log',
  'show',
  'ls-files',
  'cat-file',
])

const DESTRUCTIVE_HINTS = /^(reset|checkout|restore|clean|stash|push|commit|add|merge|rebase|rm|mv|switch|tag|gc|prune)$/

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex')

/**
 * 默认执行器：调用 git，但不经过 shell（避免注入）。
 * @returns {Promise<string>} stdout
 */
export async function defaultRun(root, args) {
  const [sub, ...rest] = args
  if (!READ_ONLY_GIT_COMMANDS.includes(sub)) {
    throw new Error(`拒绝执行：git ${sub} 不在只读白名单内（§36 禁止破坏性 Git 操作）`)
  }
  if (DESTRUCTIVE_HINTS.test(sub)) {
    throw new Error(`拒绝执行：git ${sub} 属于破坏性操作`)
  }

  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: root,
      timeout: 20000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    })
    return stdout
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('找不到 git 可执行文件：无法创建检查点。请安装 git，或改用 createCheckpointManager({ run }) 注入执行器。')
    }
    if (error?.code === 'EPERM') {
      throw new Error('当前沙箱禁止子进程管道（EPERM）：无法调用 git。'
        + '请在允许子进程的模式下运行，或改用 createCheckpointManager({ run }) 注入执行器。')
    }
    // git 自己返回非零（例如不在仓库里）
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    throw new Error(`git ${args.join(' ')} 失败${stderr === '' ? '' : `：${stderr.split('\n')[0]}`}`)
  }
}

/** 环境级错误必须冒泡，不能当成"空仓库"吞掉 */
const ENVIRONMENT_ERROR = /EPERM|ENOENT|EACCES|找不到 git|禁止子进程|spawn/i

/**
 * 只在"仓库还没提交/不是仓库"这种**预期内**的失败上退化为空值；
 * 环境级失败（找不到 git、沙箱禁管道）必须抛出去，否则会谎报成功。
 */
async function tolerateEmpty(promise) {
  try {
    return await promise
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (ENVIRONMENT_ERROR.test(message)) throw error
    return ''
  }
}

/**
 * 创建检查点管理器。
 * @param {{ run?: (root: string, args: string[]) => Promise<string> }} [deps]
 */
export function createCheckpointManager(deps = {}) {
  const run = typeof deps.run === 'function' ? deps.run : defaultRun

  return {
    /** 记录当前检查点：HEAD + 分支 + 工作树状态 + 摘要 */
    async record(root, label) {
      const [headRaw, branchRaw, statusRaw] = await Promise.all([
        tolerateEmpty(run(root, ['rev-parse', 'HEAD'])),
        tolerateEmpty(run(root, ['rev-parse', '--abbrev-ref', 'HEAD'])),
        tolerateEmpty(run(root, ['status', '--porcelain'])),
      ])

      const changed = statusRaw
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => line !== '')
        .map((line) => ({
          status: line.slice(0, 2).trim(),
          path: line.slice(3).trim(),
        }))

      const head = headRaw.trim()
      const branch = branchRaw.trim()
      const digest = sha256(`${head}\n${branch}\n${changed.map((item) => `${item.status} ${item.path}`).join('\n')}`)

      return {
        // null 而不是 undefined：宿主会把带 undefined 的工具结果整条丢弃
        label: typeof label === 'string' && label !== '' ? label : null,
        head: head === '' ? null : head,
        branch: branch === '' ? null : branch,
        dirty: changed.length > 0,
        changed_files: changed,
        digest,
        note: '检查点只记录状态，不会提交、不会改动工作树（§36）',
      }
    },

    /** 比较两个检查点：变更文件清单 */
    compare(before, after) {
      if (before === null || typeof before !== 'object' || after === null || typeof after !== 'object') {
        throw new TypeError('compare 需要两个检查点对象')
      }

      const beforeMap = new Map((before.changed_files ?? []).map((item) => [item.path, item.status]))
      const afterMap = new Map((after.changed_files ?? []).map((item) => [item.path, item.status]))

      const added = []
      const removed = []
      const modified = []

      for (const [path, status] of afterMap) {
        if (!beforeMap.has(path)) added.push({ path, status })
        else if (beforeMap.get(path) !== status) modified.push({ path, from: beforeMap.get(path), to: status })
      }
      for (const [path, status] of beforeMap) {
        if (!afterMap.has(path)) removed.push({ path, status })
      }

      return {
        head_changed: before.head !== after.head,
        clean_before: before.dirty === false,
        clean_after: after.dirty === false,
        added,
        removed,
        modified,
        unchanged: added.length === 0 && removed.length === 0 && modified.length === 0 && before.head === after.head,
        restore_hint: before.head === null
          ? '没有可回退的提交（仓库尚无提交）。请改用文件级备份。'
          : `如需回到检查点时的内容，用 \`git diff ${before.head}\` 查看差异；`
            + '本模块不会替你执行任何会改动工作树的操作（§36）。',
      }
    },

    /** 能否安全记录（有 git 且是仓库） */
    async status(root) {
      try {
        const branch = await run(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
        return { available: true, branch: branch.trim() }
      } catch (error) {
        return { available: false, reason: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
