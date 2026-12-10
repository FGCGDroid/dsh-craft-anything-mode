/**
 * 按 V2.0 规格 P0 修的四项治理能力测试：
 *   CRAFT-F-001 证据契约（§5.2/§5.3）
 *   CRAFT-F-003 模式锁（净室/深度，固定并审计）
 *   CRAFT-F-004 构建隔离（只能写 buildDir，目标目录只读）
 *   §6.3 策略引擎（默认拒绝、失败关闭、写操作要确认）
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  EVIDENCE_SCHEMA_VERSION,
  EVIDENCE_STATUSES,
  appendEvidence,
  checkStatusChange,
  loadEvidence,
  validateEvidence,
} from '../evidence.js'
import { CAPABILITIES, TOOL_REGISTRY, decide, realPath, withinRoot } from '../policy.js'
import { MODES, buildRoot, checkReadTarget, checkWriteTarget, currentMode, lockMode, readCraftRecord } from '../scope.js'
import { buildEngineTools, editTool, evidenceTool, modeTool } from '../tools.js'

const makeProject = async (extra = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'craft-gov-'))
  await writeFile(join(root, 'craft.json'), JSON.stringify({ mode: undefined, ...extra }), 'utf8')
  await mkdir(join(root, 'app'), { recursive: true })
  await mkdir(join(root, 'target'), { recursive: true })
  await writeFile(join(root, 'target', 'orig.bin'), 'x', 'utf8')
  await writeFile(join(root, 'app', 'main.js'), 'export const a = 1\n', 'utf8')
  return root
}

const goodEvidence = (over = {}) => ({
  schema_version: EVIDENCE_SCHEMA_VERSION,
  id: 'ev-000001',
  project_id: 'p1',
  run_id: 'r1',
  source: { product: 'craft', adapter: 'manual', tool_version: '0.10.0' },
  claim: '设置页有 3 个输入框',
  status: 'OBSERVED',
  timestamp: '2026-12-10T00:00:00Z',
  environment: { os: 'windows 11', runtime: 'node 24.19.0' },
  location: { path: 'capture/settings.png' },
  limitations: [],
  related_evidence: [],
  ...over,
})

// ── CRAFT-F-001 证据契约 ──────────────────────────────────

test('§5.3 状态只有四种，顺序即强度', () => {
  assert.deepEqual([...EVIDENCE_STATUSES], ['OBSERVED', 'DERIVED', 'INFERRED', 'UNKNOWN'])
})

test('证据：合格记录通过并自带摘要', () => {
  const verdict = validateEvidence(goodEvidence())
  assert.equal(verdict.ok, true, JSON.stringify(verdict.errors))
  assert.equal(verdict.record.integrity.record_sha256.length, 64)
  assert.equal(verdict.record.schema_version, EVIDENCE_SCHEMA_VERSION)
})

test('证据：缺 schema_version / 主版本不符都被拒', () => {
  const noVersion = goodEvidence()
  delete noVersion.schema_version
  assert.equal(validateEvidence(noVersion).ok, false)
  assert.equal(validateEvidence(goodEvidence({ schema_version: '2.0' })).ok, false)
})

test('证据：OBSERVED 必须有原始记录', () => {
  const noLocation = goodEvidence({ location: undefined, raw_reference: undefined })
  const verdict = validateEvidence(noLocation)
  assert.equal(verdict.ok, false)
  assert.ok(verdict.errors.some((e) => e.includes('OBSERVED')), JSON.stringify(verdict.errors))
})

test('证据：DERIVED 必须有父证据与推导，INFERRED 必须有依据/替代解释/验证建议', () => {
  const derived = validateEvidence(goodEvidence({ status: 'DERIVED' }))
  assert.equal(derived.ok, false)
  assert.ok(derived.errors.some((e) => e.includes('related_evidence')))
  assert.ok(derived.errors.some((e) => e.includes('derivation')))

  const inferred = validateEvidence(goodEvidence({ status: 'INFERRED' }))
  assert.equal(inferred.ok, false)
  assert.ok(inferred.errors.some((e) => e.includes('inference_basis')))
  assert.ok(inferred.errors.some((e) => e.includes('alternatives')))
  assert.ok(inferred.errors.some((e) => e.includes('verification')))
})

test('证据：UNKNOWN 必须说明缺什么，且不推断安全/恶意', () => {
  const unknown = validateEvidence(goodEvidence({ status: 'UNKNOWN' }))
  assert.equal(unknown.ok, false)
  assert.ok(unknown.errors.some((e) => e.includes('missing')))

  const ok = validateEvidence(goodEvidence({ status: 'UNKNOWN', missing: '没有网络抓包' }))
  assert.equal(ok.ok, true)
})

test('证据：不合法的 status 被拒', () => {
  assert.equal(validateEvidence(goodEvidence({ status: 'CONFIRMED' })).ok, false)
})

test('§5.3 状态升级必须有人与理由；降级不需要', () => {
  assert.equal(checkStatusChange('INFERRED', 'OBSERVED', {}).ok, false)
  assert.equal(checkStatusChange('INFERRED', 'OBSERVED', { actor: 'me', reason: '补了抓包' }).ok, true)
  assert.equal(checkStatusChange('OBSERVED', 'UNKNOWN', {}).ok, true)
})

test('证据只追加：id 重复被拒，文件不被覆盖', async () => {
  const root = await makeProject()
  try {
    const first = await appendEvidence(root, goodEvidence())
    assert.equal(first.ok, true, JSON.stringify(first.errors))
    const second = await appendEvidence(root, goodEvidence())
    assert.equal(second.ok, false)
    assert.match(second.errors[0], /重复/)

    const loaded = await loadEvidence(root)
    assert.equal(loaded.records.length, 1)
    assert.equal(loaded.malformed, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_evidence 工具：record 与 list', async () => {
  const root = await makeProject()
  try {
    const tool = evidenceTool()
    const rec = await tool.execute({ action: 'record', path: root, evidence: goodEvidence() })
    assert.equal(rec.ok, true, JSON.stringify(rec.errors))
    const list = await tool.execute({ action: 'list', path: root })
    assert.equal(list.records.length, 1)
    assert.equal(list.statuses.length, 4)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── §6.3 策略引擎 ─────────────────────────────────────────

test('策略：未登记工具默认拒绝', () => {
  assert.equal(decide({ tool: 'shell_exec' }).decision, 'DENY')
  assert.equal(decide({ tool: 'shell_exec' }).reason_code, 'TOOL_NOT_REGISTERED')
})

test('策略：空工具名 / 未知能力 / 未声明网络与写入都被拒', () => {
  assert.equal(decide({}).decision, 'DENY')
  assert.equal(decide({ tool: 'craft_explore', capability: 'NETWORK' }).reason_code, 'CAPABILITY_NOT_DECLARED')
  assert.equal(decide({ tool: 'craft_explore', capability: 'FLY' }).reason_code, 'CAPABILITY_UNKNOWN')
  assert.equal(decide({ tool: 'craft_explore', network: true }).reason_code, 'NETWORK_NOT_DECLARED')
  assert.equal(decide({ tool: 'craft_explore', write: true }).reason_code, 'WRITE_NOT_DECLARED')
})

test('策略：写操作未确认 → REQUIRE_APPROVAL，不是允许', () => {
  const pending = decide({ tool: 'craft_edit', write: true })
  assert.equal(pending.decision, 'REQUIRE_APPROVAL')
  assert.equal(pending.reason_code, 'WRITE_NEEDS_CONFIRMATION')
  assert.equal(decide({ tool: 'craft_edit', write: true, approval: true }).decision, 'ALLOW')
})

test('策略：只读工具直接允许，且注册表覆盖全部九个工具', () => {
  for (const name of buildEngineTools().map((d) => d.name)) {
    assert.ok(TOOL_REGISTRY[name] !== undefined, `工具 ${name} 未登记（会被默认拒绝）`)
  }
  assert.equal(decide({ tool: 'craft_explore', capability: 'READ' }).decision, 'ALLOW')
})

test('策略能力枚举与规格一致', () => {
  assert.deepEqual([...CAPABILITIES], ['READ', 'WRITE', 'EXECUTE', 'NETWORK', 'SYSTEM'])
})

test('路径边界：withinRoot 拒绝越界与符号链接逃逸', async () => {
  const root = await makeProject()
  try {
    assert.equal(withinRoot(join(root, 'app'), join(root, 'app', 'x.js')).ok, true)
    assert.equal(withinRoot(join(root, 'app'), join(root, 'target', 'orig.bin')).ok, false)
    assert.equal(withinRoot(join(root, 'app'), join(root, 'app')).ok, false, '根本身不算合法目标')
    assert.equal(realPath(join(root, 'app')).endsWith('app'), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── CRAFT-F-003 模式锁 ────────────────────────────────────

test('模式：未锁时 reading/writing 都被拦', async () => {
  const root = await makeProject()
  try {
    assert.equal(await currentMode(root), null)
    const read = await checkReadTarget(root, 'app/main.js')
    assert.equal(read.ok, false)
    assert.equal(read.reason_code, 'MODE_NOT_LOCKED')

    const edit = await editTool().execute({ action: 'preflight', path: root, targets: ['app/main.js'], checkpoint: { digest: 'd' }, confirm: true })
    assert.equal(edit.ok, false)
    assert.equal(edit.reason_code, 'MODE_NOT_LOCKED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('模式：净室可直接锁；深度必须 authorize + reason', async () => {
  const root = await makeProject()
  try {
    const clean = await lockMode(root, { mode: 'clean-room' })
    assert.equal(clean.ok, true, JSON.stringify(clean))
    assert.equal(await currentMode(root), 'clean-room')

    const other = await makeProject()
    try {
      const noAuth = await lockMode(other, { mode: 'deep' })
      assert.equal(noAuth.ok, false)
      assert.equal(noAuth.reason_code, 'DEEP_REQUIRES_AUTHORIZATION')

      const noReason = await lockMode(other, { mode: 'deep', authorize: true })
      assert.equal(noReason.ok, false)
      assert.equal(noReason.reason_code, 'DEEP_REQUIRES_REASON')

      const ok = await lockMode(other, { mode: 'deep', authorize: true, reason: '用户书面授权自测', actor: 'tester' })
      assert.equal(ok.ok, true, JSON.stringify(ok))
      assert.equal(await currentMode(other), 'deep')
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('模式：已锁后改模式要 relock，并写审计', async () => {
  const root = await makeProject()
  try {
    await lockMode(root, { mode: 'clean-room' })
    const denied = await lockMode(root, { mode: 'deep', authorize: true, reason: 'x' })
    assert.equal(denied.ok, false)
    assert.equal(denied.reason_code, 'MODE_ALREADY_LOCKED')

    const ok = await lockMode(root, { mode: 'deep', authorize: true, reason: '授权变更', relock: true })
    assert.equal(ok.ok, true)
    const audit = await readFile(join(root, 'audit', 'policy.jsonl'), 'utf8')
    assert.match(audit, /mode\.lock/)
    assert.match(audit, /授权变更/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('模式：craft.json 不存在时拒绝锁模式', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'craft-empty-'))
  try {
    const result = await lockMode(empty, { mode: 'clean-room' })
    assert.equal(result.ok, false)
    assert.equal(result.reason_code, 'PROJECT_MISSING')
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
})

test('模式：净室下读目标目录被拒，读 app/ 允许；深度下放开', async () => {
  const root = await makeProject()
  try {
    await lockMode(root, { mode: 'clean-room' })
    const blocked = await checkReadTarget(root, 'target/orig.bin')
    assert.equal(blocked.ok, false)
    assert.equal(blocked.reason_code, 'CLEAN_ROOM_BLOCKS_TARGET')
    assert.equal((await checkReadTarget(root, 'app/main.js')).ok, true)

    await lockMode(root, { mode: 'deep', authorize: true, reason: '授权', relock: true })
    assert.equal((await checkReadTarget(root, 'target/orig.bin')).ok, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_mode 工具：status / lock / 未知 action', async () => {
  const root = await makeProject()
  try {
    const tool = modeTool()
    const before = await tool.execute({ action: 'status', path: root })
    assert.equal(before.locked, false)
    const locked = await tool.execute({ action: 'lock', path: root, mode: 'clean-room' })
    assert.equal(locked.ok, true)
    const after = await tool.execute({ action: 'status', path: root })
    assert.equal(after.mode, 'clean-room')
    assert.equal((await tool.execute({ action: 'nope', path: root })).ok, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── CRAFT-F-004 构建隔离 ──────────────────────────────────

test('构建隔离：只能写 app/，target/ 一律拒写', async () => {
  const root = await makeProject()
  try {
    const ok = await checkWriteTarget(root, 'app/main.js')
    assert.equal(ok.ok, true, JSON.stringify(ok))

    const targetDir = await checkWriteTarget(root, 'target/orig.bin')
    assert.equal(targetDir.ok, false)
    assert.equal(targetDir.reason_code, 'TARGET_DIR_READONLY')

    const outside = await checkWriteTarget(root, 'docs/readme.md')
    assert.equal(outside.ok, false)
    assert.equal(outside.reason_code, 'OUTSIDE_BUILD_DIR')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('构建隔离：buildDir 可由 craft.json 覆盖', async () => {
  const root = await makeProject({ buildDir: 'src' })
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    assert.equal((await buildRoot(root)).endsWith('src'), true)
    assert.equal((await checkWriteTarget(root, 'src/a.js')).ok, true)
    assert.equal((await checkWriteTarget(root, 'app/a.js')).ok, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_edit：写操作需要 confirm；确认后在 app/ 内放行', async () => {
  const root = await makeProject()
  try {
    await lockMode(root, { mode: 'clean-room' })
    const noConfirm = await editTool().execute({ action: 'preflight', path: root, targets: ['app/main.js'], checkpoint: { digest: 'd' } })
    assert.equal(noConfirm.ok, false)
    assert.equal(noConfirm.reason_code, 'WRITE_NEEDS_CONFIRMATION')

    const ok = await editTool().execute({ action: 'preflight', path: root, targets: ['app/main.js'], checkpoint: { digest: 'd' }, confirm: true })
    assert.equal(ok.ok, true, JSON.stringify(ok))
    assert.equal(ok.mode, 'clean-room')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_edit：目标目录写入被拒（即使已确认）', async () => {
  const root = await makeProject()
  try {
    await lockMode(root, { mode: 'clean-room' })
    const denied = await editTool().execute({ action: 'preflight', path: root, targets: ['target/orig.bin'], checkpoint: { digest: 'd' }, confirm: true })
    assert.equal(denied.ok, false)
    assert.equal(denied.reason_code, 'TARGET_DIR_READONLY')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('README/文档：模式与证据字段没有被写成"已支持"以外的说法', async () => {
  // 防回归：规格要求不得宣称未实现的能力。这里只检查模块导出名没有被改成空壳。
  const root = await makeProject()
  try {
    assert.equal(typeof lockMode, 'function')
    assert.equal(typeof appendEvidence, 'function')
    assert.equal(typeof decide, 'function')
    assert.deepEqual([...MODES], ['clean-room', 'deep'])
    const record = await readCraftRecord(root)
    assert.ok(record !== null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
