/**
 * 写操作的工程门（0.12.3）。
 *
 * `craft_run` 的 `project_found` 只是**观测**：它提示路径不对，但不会拦。
 * 写操作一旦落在错的 root 上，后果是写进别的工程——`craft_test` 甚至会在那个
 * 目录里跑别人的测试脚本。所以五个写入口必须自己确认「这里真的有个工程」。
 *
 * 唯一例外：`craft_task action=project-init` 就是用来创建 craft.json 的。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildEngineTools } from '../tools.js'
import { wrapTool } from '../boundary.js'

const tool = (name) => wrapTool(buildEngineTools().find((definition) => definition.name === name))

const lab = async () => mkdtemp(join(tmpdir(), 'craft-gate-'))

/** 一个"看起来像工程但还不是"的目录 */
const emptyDir = async () => {
  const dir = await lab()
  await mkdir(join(dir, 'app'), { recursive: true })
  return dir
}

/** 一个真工程 */
const projectDir = async (extra = {}) => {
  const dir = await lab()
  await writeFile(join(dir, 'craft.json'), JSON.stringify({ target: 'https://example.com', ...extra }), 'utf8')
  await mkdir(join(dir, 'app'), { recursive: true })
  return dir
}

const EVIDENCE = {
  schema_version: '1.0',
  id: 'ev-0001',
  source: { product: 'chrome', adapter: 'computed-style', tool_version: '1.0' },
  claim: '侧栏固定 260px',
  status: 'OBSERVED',
  timestamp: '2026-12-10T00:00:00Z',
  environment: { os: 'windows', runtime: 'chrome 141' },
  limitations: [],
  location: { path: 'capture/a.png' },
}

// ── 无工程：写操作一律拒绝 ────────────────────────────────

test('craft_spec write：没有 craft.json 时拒绝，且不落盘', async () => {
  const dir = await emptyDir()
  try {
    const result = await tool('craft_spec').execute({
      action: 'write',
      path: dir,
      confirmWrite: true,
      outputPath: 'docs/spec.md',
      requirements: { goal: '复刻设置页布局' },
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason_code, 'PROJECT_MISSING')
    assert.match(result.remedy, /project-init/)
    assert.equal(await readFile(join(dir, 'docs', 'spec.md'), 'utf8').catch(() => null), null, '不该写出任何文件')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('craft_evidence record：没有 craft.json 时拒绝，且不追加证据', async () => {
  const dir = await emptyDir()
  try {
    const result = await tool('craft_evidence').execute({ action: 'record', path: dir, evidence: EVIDENCE })
    assert.equal(result.ok, false)
    assert.equal(result.reason_code, 'PROJECT_MISSING')
    assert.equal(await readFile(join(dir, 'investigation', 'evidence.jsonl'), 'utf8').catch(() => null), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('craft_edit preflight：没有 craft.json 时先报 PROJECT_MISSING，而不是"模式未锁定"', async () => {
  const dir = await emptyDir()
  try {
    const result = await tool('craft_edit').execute({ action: 'preflight', path: dir, targets: ['app/index.js'], confirm: true })
    assert.equal(result.ok, false)
    assert.equal(result.reason_code, 'PROJECT_MISSING')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('craft_task transition：没有 craft.json 时拒绝', async () => {
  const dir = await emptyDir()
  try {
    const result = await tool('craft_task').execute({
      action: 'transition',
      path: dir,
      taskId: 't1',
      from: 'CREATED',
      to: 'VALIDATING',
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason_code, 'PROJECT_MISSING')
    assert.equal(await readFile(join(dir, 'audit', 'tasks.jsonl'), 'utf8').catch(() => null), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('craft.json 损坏时：报 PROJECT_MALFORMED，而不是当成"没有工程"', async () => {
  const dir = await emptyDir()
  try {
    await writeFile(join(dir, 'craft.json'), '\uFEFF{ broken', 'utf8')
    const result = await tool('craft_evidence').execute({ action: 'record', path: dir, evidence: EVIDENCE })
    assert.equal(result.ok, false)
    assert.equal(result.reason_code, 'PROJECT_MALFORMED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ── 例外：project-init 必须能在没有工程时自举 ────────────────

test('craft_task project-init：没有 craft.json 时是唯一允许写的情况', async () => {
  const dir = await emptyDir()
  try {
    const result = await tool('craft_task').execute({
      action: 'project-init',
      path: dir,
      project: {
        id: 'p-gate',
        name: 'gate',
        mode: 'clean-room',
        scope: { target: 'example.com' },
        created_at: '2026-12-10T00:00:00Z',
        config_version: '1.0',
      },
    })
    assert.equal(result.ok, true)
    assert.equal(result.bootstrapped, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ── 有工程：放行 ───────────────────────────────────────

test('有 craft.json 时放行：spec write 落到工程根下的相对路径', async () => {
  const dir = await projectDir()
  try {
    const result = await tool('craft_spec').execute({
      action: 'write',
      path: dir,
      confirmWrite: true,
      outputPath: 'docs/spec.md',
      requirements: { goal: '复刻设置页布局' },
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    // 关键：相对路径按工程根解析，不是宿主 cwd
    assert.equal(result.wrote, join(dir, 'docs', 'spec.md'))
    const text = await readFile(result.wrote, 'utf8')
    assert.match(text, /项目目标/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('有 craft.json 时放行：evidence record 与 task transition', async () => {
  const dir = await projectDir({ mode: 'clean-room' })
  try {
    const evidence = await tool('craft_evidence').execute({ action: 'record', path: dir, evidence: EVIDENCE })
    assert.equal(evidence.ok, true, JSON.stringify(evidence.errors))

    const transition = await tool('craft_task').execute({
      action: 'transition',
      path: dir,
      taskId: 't1',
      from: 'CREATED',
      to: 'VALIDATING',
    })
    assert.equal(transition.ok, true, JSON.stringify(transition))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ── 授权门：深度模式必须 authorize + reason ──────────────────

test('craft_mode：深度模式的 authorize / reason 三道判定（工具层，不是只测 lockMode）', async () => {
  const dir = await projectDir()
  try {
    const mode = tool('craft_mode')

    const noAuth = await mode.execute({ action: 'lock', path: dir, mode: 'deep' })
    assert.equal(noAuth.ok, false)
    assert.equal(noAuth.reason_code, 'DEEP_REQUIRES_AUTHORIZATION')

    const noReason = await mode.execute({ action: 'lock', path: dir, mode: 'deep', authorize: true })
    assert.equal(noReason.ok, false)
    assert.equal(noReason.reason_code, 'DEEP_REQUIRES_REASON')

    const granted = await mode.execute({
      action: 'lock',
      path: dir,
      mode: 'deep',
      authorize: true,
      reason: '测试授权：仅验证授权分支',
      actor: 'gate-test',
    })
    assert.equal(granted.ok, true, JSON.stringify(granted))
    assert.equal(granted.mode, 'deep')
    assert.equal(granted.audit_written, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})