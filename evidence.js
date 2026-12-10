/**
 * Evidence 契约（对应 V2.0 规格 §5.2 / §5.3 / CRAFT-F-001）。
 *
 * 规格要求：
 *   · Evidence 必须有 schema_version、source、status、claim、timestamp、环境与限制
 *   · 状态只允许 OBSERVED / DERIVED / INFERRED / UNKNOWN
 *   · OBSERVED 必须有直接观测或原始记录；confidence 不能替代证据
 *   · DERIVED 必须列出父证据 ID 与推导说明
 *   · INFERRED 必须给出推测依据、替代解释与验证建议
 *   · UNKNOWN 必须说明缺少什么证据，**不得自动推断为安全或恶意**
 *   · 报告生成器不得自动升级状态；状态变更必须保留操作者、原因、时间
 *
 * 本模块只做两件事：**校验**与**追加**。它不判断内容真假——那需要证据本身。
 */

import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const EVIDENCE_SCHEMA_VERSION = '1.0'

/** 规格 §5.3 的四种状态，顺序即"证据强度"从高到低 */
export const EVIDENCE_STATUSES = Object.freeze(['OBSERVED', 'DERIVED', 'INFERRED', 'UNKNOWN'])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex')

/** 相对强度：用于"不得自动升级"的判定（数值越小越强） */
const strength = (status) => EVIDENCE_STATUSES.indexOf(status)

/**
 * 校验一条证据记录。
 * @returns {{ok: boolean, errors: string[], record: object | null}}
 */
export function validateEvidence(input) {
  const errors = []

  if (!isObject(input)) {
    return { ok: false, errors: ['evidence 必须是对象'], record: null }
  }

  // schema_version 必须显式（§5.4：消费者遇到未知主版本应拒绝）
  if (input.schema_version === undefined) {
    errors.push('缺少 schema_version')
  } else if (typeof input.schema_version !== 'string') {
    errors.push('schema_version 必须是字符串')
  } else if (input.schema_version.split('.')[0] !== EVIDENCE_SCHEMA_VERSION.split('.')[0]) {
    errors.push(`schema_version 主版本不兼容：${input.schema_version}（支持 ${EVIDENCE_SCHEMA_VERSION}）`)
  }

  if (!nonEmpty(input.id)) errors.push('缺少 id')
  if (!EVIDENCE_STATUSES.includes(input.status)) {
    errors.push(`status 必须是 ${EVIDENCE_STATUSES.join(' / ')}，实际 ${JSON.stringify(input.status)}`)
  }
  if (!nonEmpty(input.claim)) errors.push('缺少 claim（这条证据支持什么结论）')

  // source：规格要求包含来源与工具版本
  if (!isObject(input.source)) {
    errors.push('source 必须是对象（product / adapter / tool_version）')
  } else {
    if (!nonEmpty(input.source.product)) errors.push('source.product 不能为空')
    if (input.source.tool_version !== undefined && !nonEmpty(input.source.tool_version)) {
      errors.push('source.tool_version 给了就必须是非空字符串')
    }
  }

  // 时间与环境（CRAFT-F-001 要求每项观测包含来源、时间和环境）
  if (!nonEmpty(input.timestamp)) errors.push('缺少 timestamp')
  else if (Number.isNaN(Date.parse(input.timestamp))) errors.push('timestamp 不是可解析的时间')
  if (!isObject(input.environment)) {
    errors.push('缺少 environment（规格要求记录观测环境）')
  } else if (!nonEmpty(input.environment.os) || !nonEmpty(input.environment.runtime)) {
    errors.push('environment 至少要有 os 与 runtime')
  }

  if (!Array.isArray(input.limitations)) errors.push('limitations 必须是数组（没有就写 []）')

  // 分状态强约束（§5.3）
  if (input.status === 'OBSERVED') {
    if (!nonEmpty(input.location?.path) && !nonEmpty(input.raw_reference)) {
      errors.push('OBSERVED 必须有 location.path 或 raw_reference（直接观测/原始记录）')
    }
  }
  if (input.status === 'DERIVED') {
    if (!Array.isArray(input.related_evidence) || input.related_evidence.length === 0) {
      errors.push('DERIVED 必须列出 related_evidence（父证据 ID）')
    }
    if (!nonEmpty(input.derivation)) errors.push('DERIVED 必须说明 derivation（如何推导出来）')
  }
  if (input.status === 'INFERRED') {
    if (!nonEmpty(input.inference_basis)) errors.push('INFERRED 必须说明 inference_basis（推测依据）')
    if (!Array.isArray(input.alternatives) || input.alternatives.length === 0) {
      errors.push('INFERRED 必须列出 alternatives（替代解释）')
    }
    if (!Array.isArray(input.verification) || input.verification.length === 0) {
      errors.push('INFERRED 必须给出 verification（验证建议）')
    }
  }
  if (input.status === 'UNKNOWN') {
    if (!nonEmpty(input.missing)) errors.push('UNKNOWN 必须说明 missing（缺什么证据）')
  }

  if (errors.length > 0) return { ok: false, errors, record: null }

  const record = {
    schema_version: input.schema_version,
    id: input.id,
    project_id: input.project_id ?? null,
    run_id: input.run_id ?? null,
    source: {
      product: input.source.product,
      adapter: input.source.adapter ?? null,
      tool_version: input.source.tool_version ?? null,
    },
    evidence_type: input.evidence_type ?? 'observation',
    claim: input.claim.trim(),
    status: input.status,
    timestamp: input.timestamp,
    environment: {
      // 先保留调用方给的其它环境字段（viewport / device / locale…），
      // 再用规范字段覆盖；否则像 viewport 这样的观测条件会被静默丢掉（实测踩过）。
      ...input.environment,
      os: input.environment.os,
      runtime: input.environment.runtime,
      ...(nonEmpty(input.environment.notes) ? { notes: input.environment.notes } : {}),
    },
    location: isObject(input.location)
      ? { artifact_id: input.location.artifact_id ?? null, path: input.location.path ?? null }
      : { artifact_id: null, path: null },
    ...(nonEmpty(input.raw_reference) ? { raw_reference: input.raw_reference } : {}),
    limitations: input.limitations,
    related_evidence: Array.isArray(input.related_evidence) ? input.related_evidence : [],
    ...(nonEmpty(input.derivation) ? { derivation: input.derivation } : {}),
    ...(nonEmpty(input.inference_basis) ? { inference_basis: input.inference_basis } : {}),
    ...(Array.isArray(input.alternatives) ? { alternatives: input.alternatives } : {}),
    ...(Array.isArray(input.verification) ? { verification: input.verification } : {}),
    ...(nonEmpty(input.missing) ? { missing: input.missing } : {}),
    integrity: {
      artifact_sha256: nonEmpty(input.integrity?.artifact_sha256) ? input.integrity.artifact_sha256 : null,
      record_sha256: null,
    },
  }

  // 记录自身摘要：便于事后发现篡改
  record.integrity.record_sha256 = sha256(JSON.stringify({ ...record, integrity: { artifact_sha256: record.integrity.artifact_sha256 } }))
  return { ok: true, errors: [], record }
}

/**
 * 状态变更守卫（§5.3「不得自动升级」）。
 *
 * @param {string} from 原状态
 * @param {string} to 新状态
 * @param {{actor?: string, reason?: string}} audit
 * @returns {{ok: boolean, error?: string}}
 */
export function checkStatusChange(from, to, audit = {}) {
  if (!EVIDENCE_STATUSES.includes(from) || !EVIDENCE_STATUSES.includes(to)) {
    return { ok: false, error: `状态非法：${from} -> ${to}` }
  }
  if (from === to) return { ok: true }
  if (strength(to) < strength(from)) {
    // 变强（例如 INFERRED → OBSERVED）：必须有人、有原因、有时间
    if (!nonEmpty(audit.actor) || !nonEmpty(audit.reason)) {
      return { ok: false, error: `状态升级 ${from} -> ${to} 必须提供 actor 与 reason（报告生成器不得自动升级）` }
    }
  }
  return { ok: true }
}

/** 证据文件路径（项目内 investigation/evidence.jsonl） */
export const evidencePath = (root) => join(root, 'investigation', 'evidence.jsonl')

/** 读全部证据；坏行不吞，单独返回 */
export async function loadEvidence(root) {
  let text
  try {
    text = await readFile(evidencePath(root), 'utf8')
  } catch {
    return { records: [], malformed: 0, present: false }
  }
  const records = []
  let malformed = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try {
      records.push(JSON.parse(line))
    } catch {
      malformed += 1
    }
  }
  return { records, malformed, present: true }
}

/**
 * 追加一条证据（只追加，不改写——§5.3「不得静默覆盖原始证据」）。
 * @returns {{ok: boolean, errors?: string[], record?: object, path?: string}}
 */
export async function appendEvidence(root, input) {
  const verdict = validateEvidence(input)
  if (!verdict.ok) return { ok: false, errors: verdict.errors }

  const existing = await loadEvidence(root)
  if (existing.records.some((record) => record.id === verdict.record.id)) {
    return { ok: false, errors: [`证据 id 重复：${verdict.record.id}（证据不可覆盖，请用新 id）`] }
  }

  const target = evidencePath(root)
  try {
    await mkdir(dirname(target), { recursive: true })
    await appendFile(target, `${JSON.stringify(verdict.record)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, errors: [`写入失败：${error instanceof Error ? error.message : String(error)}`] }
  }
  return { ok: true, record: verdict.record, path: target }
}
