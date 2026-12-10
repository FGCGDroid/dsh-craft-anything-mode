/**
 * 工程根目录解析的回归测试（修 0.11.1 的 cwd 兜底缺陷）。
 *
 * 锁住三条：
 *   1. 显式 path 永远优先（哪怕 context 里有别的）
 *   2. 没有 path 时用宿主 context 里的工作目录，并标出来自哪个字段
 *   3. 都没有 → **拒绝**，绝不回退到 process.cwd()
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CONTEXT_CANDIDATES, describeContext, directoryExists, resolveRoot } from '../root.js'

const lab = async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-root-'))
  await mkdir(join(root, 'app'), { recursive: true })
  return root
}

test('显式 path 优先，来源标成 arg:path', async () => {
  const root = await lab()
  try {
    const verdict = resolveRoot({ path: root }, { cwd: tmpdir() })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.source, 'arg:path')
    assert.equal(verdict.root, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('没有 path 时用 context.cwd，并标出字段名', async () => {
  const root = await lab()
  try {
    const verdict = resolveRoot({}, { cwd: root })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.root, root)
    assert.equal(verdict.source, 'context:cwd')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('候选字段按顺序探测：cwd 不存在则看 workspace', async () => {
  const root = await lab()
  try {
    const verdict = resolveRoot({}, { cwd: join(root, 'nope'), workspace: root })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.source, 'context:workspace')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('嵌套字段 session.cwd 也能识别', async () => {
  const root = await lab()
  try {
    const verdict = resolveRoot({}, { session: { cwd: root } })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.source, 'context:session.cwd')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('没有任何线索 → 拒绝，且不回退 process.cwd()', () => {
  const verdict = resolveRoot({}, {})
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason_code, 'ROOT_UNRESOLVED')
  assert.match(verdict.error, /显式传 path/)
  assert.notEqual(verdict.root, process.cwd())
})

test('context 有字段但目录不存在 → 拒绝并列出尝试过的字段', async () => {
  const missing = join(tmpdir(), 'craft-root-does-not-exist-xyz')
  const verdict = resolveRoot({}, { cwd: missing })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.tried.some((item) => item.startsWith('cwd →')), JSON.stringify(verdict.tried))
})

test('args.path 是空白 → 视为未提供', () => {
  const verdict = resolveRoot({ path: '   ' }, {})
  assert.equal(verdict.ok, false)
})

test('相对 path 由 resolve 归一（不依赖 cwd 语义）', async () => {
  const root = await lab()
  const verdict = resolveRoot({ path: '.' }, { cwd: root })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.source, 'arg:path')
})

test('describeContext 只报告存在的字段', () => {
  const seen = describeContext({ cwd: 'C:/x', workspace: 42, other: 'ignored' })
  assert.deepEqual(Object.keys(seen).sort(), ['cwd', 'workspace'])
  assert.equal(seen.cwd, 'C:/x')
  assert.equal(seen.workspace, 'number')
})

test('directoryExists 区分文件与目录', async () => {
  const root = await lab()
  try {
    assert.equal(directoryExists(root), true)
    assert.equal(directoryExists(join(root, 'nope')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('候选表里包含常见字段名（供诊断）', () => {
  assert.ok(CONTEXT_CANDIDATES.includes('cwd'))
  assert.ok(CONTEXT_CANDIDATES.includes('workspace'))
  assert.ok(CONTEXT_CANDIDATES.includes('session.cwd'))
})

test('宿主注入的 context.__root 优先于候选字段', async () => {
  const root = await lab()
  try {
    const verdict = resolveRoot({}, { __root: { path: root, source: 'host:workingDirectory' }, cwd: join(root, 'nope') })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.root, root)
    assert.equal(verdict.source, 'host:workingDirectory')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('context.__root 指向不存在的目录 → 忽略它，继续走候选字段', async () => {
  const root = await lab()
  try {
    const verdict = resolveRoot({}, { __root: { path: join(root, 'nope') }, cwd: root })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.source, 'context:cwd', '无效的注入值不能直接采用')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('args.path 仍然压过 context.__root', async () => {
  const root = await lab()
  const other = await lab()
  try {
    const verdict = resolveRoot({ path: other }, { __root: { path: root, source: 'host:workingDirectory' } })
    assert.equal(verdict.source, 'arg:path')
    assert.equal(verdict.root, other)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})
