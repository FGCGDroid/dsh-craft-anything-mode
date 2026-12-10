/**
 * Policy Engine（对应 V2.0 规格 §6.3 / §6.4 / §9.3）。
 *
 * 规格要求（原文要点）：
 *   · 未登记工具默认拒绝；**策略异常、策略服务不可用或资源范围无法解析时不得降级为允许**
 *   · 决策结构：decision（ALLOW / DENY / REQUIRE_APPROVAL）、reason_code、policy_id、scope、expires_at
 *   · 风险分类采用**显式工具注册表**与能力声明；名称正则只能作为补充
 *   · 文件访问用规范化后的真实路径做边界校验
 *   · 审批绑定具体操作，参数变化需重新审批
 *
 * 本模块只实现"默认拒绝 + 显式登记 + 失败关闭"这一层，
 * 不假装它是操作系统沙箱（规格 §6.1 明确说沙箱要靠 OS/容器，不能靠提示词）。
 */

import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** 能力声明（规格 §7.2 adapter 清单里的 permissions 字段类别） */
export const CAPABILITIES = Object.freeze(['READ', 'WRITE', 'EXECUTE', 'NETWORK', 'SYSTEM'])

/** 决策值（规格 §6.3） */
export const DECISIONS = Object.freeze(['ALLOW', 'DENY', 'REQUIRE_APPROVAL'])

/**
 * 工具注册表：**默认拒绝**。只有登记在册的工具才能被策略判定通过。
 *
 * 每一项声明：需要哪些能力、写操作还是读操作、是否需要显式确认。
 * 未登记 → DENY（reason_code: TOOL_NOT_REGISTERED）。
 */
export const TOOL_REGISTRY = Object.freeze({
  craft_explore: { capabilities: ['READ'], write: false },
  craft_checkpoint: { capabilities: ['READ', 'EXECUTE'], write: false, note: '只读 git 子命令' },
  craft_run: { capabilities: ['READ'], write: false },
  craft_requirements: { capabilities: [], write: false },
  craft_spec: { capabilities: ['READ'], write: false, conditional: 'action=write 时按写操作判定' },
  craft_plan: { capabilities: [], write: false },
  craft_edit: { capabilities: ['READ', 'WRITE'], write: true },
  craft_test: { capabilities: ['EXECUTE'], write: false, note: '可能产生构建产物' },
  craft_review: { capabilities: ['READ'], write: false },
  craft_evidence: { capabilities: ['READ', 'WRITE'], write: true, note: '只追加 investigation/evidence.jsonl' },
  craft_mode: { capabilities: ['READ', 'WRITE'], write: true, note: '只写 craft.json 的模式与审计行' },
  craft_task: { capabilities: ['READ', 'WRITE'], write: true, note: '只写 craft.json.project 与 audit/tasks.jsonl' },
})

const decision = (value, reasonCode, extra = {}) => ({
  decision: value,
  reason_code: reasonCode,
  policy_id: 'dsh-craft-anything-mode/policy@1',
  scope: extra.scope ?? null,
  expires_at: extra.expiresAt ?? null,
  ...extra.detail === undefined ? {} : { detail: extra.detail },
})

/**
 * 判定一次操作。
 *
 * **失败关闭**：任何异常都返回 DENY，不是 ALLOW。
 *
 * @param {{tool: string, action?: string, capability?: string, write?: boolean, network?: boolean, approval?: boolean}} input
 * @returns {{decision: 'ALLOW'|'DENY'|'REQUIRE_APPROVAL', reason_code: string, policy_id: string, scope: string|null, expires_at: string|null}}
 */
export function decide(input = {}) {
  try {
    const tool = typeof input.tool === 'string' ? input.tool.trim() : ''
    if (tool === '') return decision('DENY', 'TOOL_MISSING')

    const entry = TOOL_REGISTRY[tool]
    if (entry === undefined) return decision('DENY', 'TOOL_NOT_REGISTERED', { scope: tool })

    // 能力必须被登记表覆盖；声明越界能力 → 拒绝（不靠名字正则）
    if (typeof input.capability === 'string' && input.capability !== '') {
      if (!CAPABILITIES.includes(input.capability)) return decision('DENY', 'CAPABILITY_UNKNOWN', { scope: tool })
      if (!entry.capabilities.includes(input.capability)) {
        return decision('DENY', 'CAPABILITY_NOT_DECLARED', { scope: tool })
      }
    }

    // 网络：本插件全部工具都不声明 NETWORK → 一律拒绝
    if (input.network === true && !entry.capabilities.includes('NETWORK')) {
      return decision('DENY', 'NETWORK_NOT_DECLARED', { scope: tool })
    }

    // 写操作：工具不声明 WRITE 却要求写 → 拒绝
    const wantsWrite = input.write === true || (entry.write === true && input.action === 'write')
    if (wantsWrite && !entry.capabilities.includes('WRITE')) {
      return decision('DENY', 'WRITE_NOT_DECLARED', { scope: tool })
    }

    // 写操作：需要显式确认；未确认 → 要求审批（不是允许）
    if (wantsWrite && input.approval !== true) {
      return decision('REQUIRE_APPROVAL', 'WRITE_NEEDS_CONFIRMATION', { scope: tool })
    }

    return decision('ALLOW', 'REGISTERED')
  } catch (error) {
    // 规格 §6.3：策略异常不得降级为允许
    return decision('DENY', 'POLICY_ERROR', { detail: error instanceof Error ? error.message : String(error) })
  }
}

/** 把相对/绝对路径规范化成真实路径（解析符号链接）；不存在时回退到 resolve */
export function realPath(path, base = process.cwd()) {
  const absolute = isAbsolute(path) ? path : resolve(base, path)
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

/**
 * 路径边界校验（规格 §6.4：文件访问使用规范化后的真实路径进行边界校验，并考虑符号链接）。
 *
 * @param {string} root 允许写入的根目录
 * @param {string} target 待写路径
 * @returns {{ok: boolean, reason?: string, resolved?: string}}
 */
export function withinRoot(root, target) {
  const rootReal = realPath(root)
  const targetReal = realPath(target, rootReal)
  const rel = relative(rootReal, targetReal)

  if (rel === '') return { ok: false, reason: '目标就是根目录本身' }
  if (rel.startsWith('..') || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, reason: `越界：${targetReal} 不在 ${rootReal} 内` }
  }
  return { ok: true, resolved: targetReal }
}
