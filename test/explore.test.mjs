/**
 * §32 Repository Explorer 与 §36 Checkpoint Manager 的测试。
 *
 * Checkpoint 的关键不是"能记录"，而是**永远不做破坏性操作**——
 * 所以测试里专门验证：白名单外的 git 子命令会被直接拒绝。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_EXCLUDES,
  LIMITS,
  classifyFile,
  explore,
  indexSymbols,
  listTree,
} from '../explore.js'
import { READ_ONLY_GIT_COMMANDS, createCheckpointManager, defaultRun } from '../checkpoint.js'
import { checkpointToolDefinition, exploreToolDefinition } from '../index.js'

const HERE = process.cwd()

const makeRepo = async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-explore-'))
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'x'), { recursive: true })
  await mkdir(join(root, 'tests'), { recursive: true })
  await mkdir(join(root, '.git'), { recursive: true })
  await mkdir(join(root, '.ssh'), { recursive: true })

  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'demo', main: 'src/index.js' }), 'utf8')
  await writeFile(join(root, 'src', 'index.js'), 'export function boot() {}\nexport const VERSION = "1"\nclass Impl {}\n', 'utf8')
  await writeFile(join(root, 'src', 'util.ts'), 'export interface Opt { a: string }\nexport type Alias = string\n', 'utf8')
  await writeFile(join(root, 'tests', 'boot.test.js'), 'test()\n', 'utf8')
  await writeFile(join(root, 'src', 'app.test.ts'), 'spec()\n', 'utf8')
  await writeFile(join(root, 'README.md'), '# demo\n', 'utf8')
  // 应被排除的目录
  await writeFile(join(root, 'node_modules', 'x', 'index.js'), 'x\n', 'utf8')
  await writeFile(join(root, '.git', 'config'), 'x\n', 'utf8')
  await writeFile(join(root, '.ssh', 'id_rsa'), 'PRIVATE\n', 'utf8')

  return root
}

// ── §32 ───────────────────────────────────────────────────

test('classifyFile：入口/测试/配置/代码/文档分得清', () => {
  assert.equal(classifyFile('index.js'), 'entry')
  assert.equal(classifyFile('boot.test.js'), 'test')
  assert.equal(classifyFile('app.spec.ts'), 'test')
  assert.equal(classifyFile('package.json'), 'config')
  assert.equal(classifyFile('cordis.patch.yml'), 'config')
  assert.equal(classifyFile('util.ts'), 'code')
  assert.equal(classifyFile('README.md'), 'doc')
  assert.equal(classifyFile('blob.bin'), 'other')
})

test('默认排除包含文档点名的目录与凭据目录', () => {
  for (const name of ['.git', 'node_modules', 'dist', 'build', '.ssh', '.aws', '.gnupg', '.kube']) {
    assert.ok(DEFAULT_EXCLUDES.includes(name), `默认排除缺少 ${name}`)
  }
})

test('listTree：排除生效、不跟随符号链接', async () => {
  const root = await makeRepo()
  try {
    const { files, skipped } = await listTree(root)
    const paths = files.map((file) => file.path)

    assert.ok(paths.includes('src/index.js'))
    assert.ok(paths.includes('package.json'))
    assert.equal(paths.some((path) => path.startsWith('node_modules/')), false, 'node_modules 必须被排除')
    assert.equal(paths.some((path) => path.startsWith('.git/')), false, '.git 必须被排除')
    assert.equal(paths.some((path) => path.startsWith('.ssh/')), false, '凭据目录必须被排除')
    assert.ok(skipped.some((item) => item.reason === 'excluded'))

    // 符号链接：不跟随
    const linkPath = join(root, 'link-to-src')
    try {
      await symlink(join(root, 'src'), linkPath, 'dir')
      const second = await listTree(root)
      assert.equal(second.files.some((file) => file.path.startsWith('link-to-src/')), false, '不得跟随符号链接')
      assert.ok(second.skipped.some((item) => item.reason === 'symlink'))
    } catch {
      // Windows 上无权限创建符号链接时跳过这部分断言
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('listTree：exclude 可追加', async () => {
  const root = await makeRepo()
  try {
    const { files } = await listTree(root, { exclude: ['tests'] })
    assert.equal(files.some((file) => file.path.startsWith('tests/')), false, '追加的排除项应生效')
    assert.ok(files.some((file) => file.path.startsWith('src/')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('listTree：超深或超量时如实标记 truncated', async () => {
  const root = await makeRepo()
  try {
    const limited = await listTree(root, { maxFiles: 1 })
    assert.equal(limited.files.length, 1)
    assert.equal(limited.truncated, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('explore：给出入口/测试/配置与类型分布', async () => {
  const root = await makeRepo()
  try {
    const result = await explore(root)
    assert.ok(result.entryCandidates.includes('src/index.js'))
    assert.ok(result.testFiles.includes('tests/boot.test.js'))
    assert.ok(result.testFiles.includes('src/app.test.ts'))
    assert.ok(result.configFiles.includes('package.json'))
    assert.equal(result.summary.truncated, false)
    assert.ok(Object.keys(result.summary.byKind).length >= 3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('indexSymbols：提取函数/类/接口/类型', async () => {
  const root = await makeRepo()
  try {
    const { files } = await listTree(root)
    const { symbols } = await indexSymbols(root, files)
    const names = symbols.map((symbol) => symbol.name)
    assert.ok(names.includes('boot'), '应识别导出函数')
    assert.ok(names.includes('VERSION'), '应识别导出常量')
    assert.ok(names.includes('Impl'), '应识别类')
    assert.ok(names.includes('Opt'), '应识别 interface')
    assert.ok(names.includes('Alias'), '应识别 type')

    const boot = symbols.find((symbol) => symbol.name === 'boot')
    assert.equal(boot.line, 1)
    assert.equal(boot.path, 'src/index.js')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('craft_explore 工具：参数校验与 withSymbols', async () => {
  const definition = exploreToolDefinition()
  assert.equal(definition.name, 'craft_explore')
  assert.deepEqual(definition.parameters.required, [])

  const root = await makeRepo()
  try {
    const plain = await definition.execute({ path: root })
    assert.equal(plain.ok, true)
    assert.equal('symbols' in plain, false, '默认不提取符号')

    const withSymbols = await definition.execute({ path: root, withSymbols: true })
    assert.equal(withSymbols.ok, true)
    assert.ok(Array.isArray(withSymbols.symbols))
    assert.ok(withSymbols.symbols.length > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── §36 ───────────────────────────────────────────────────

test('白名单里没有破坏性子命令', () => {
  assert.deepEqual([...READ_ONLY_GIT_COMMANDS].sort(), ['cat-file', 'diff', 'log', 'ls-files', 'rev-parse', 'show', 'status'])
  for (const bad of ['reset', 'checkout', 'clean', 'stash', 'push', 'commit', 'add', 'rm']) {
    assert.equal(READ_ONLY_GIT_COMMANDS.includes(bad), false, `${bad} 绝不能进白名单`)
  }
})

test('defaultRun：白名单外的子命令直接拒绝（不执行）', async () => {
  for (const bad of ['reset', 'checkout', 'clean', 'push']) {
    await assert.rejects(
      () => defaultRun('.', [bad, '--hard']),
      /不在只读白名单内|破坏性操作/,
      `${bad} 应被拒绝`,
    )
  }
})

test('createCheckpointManager：用注入执行器时行为可测（不依赖真实 git）', async () => {
  const outputs = {
    'rev-parse HEAD': 'abc123\n',
    'rev-parse --abbrev-ref HEAD': 'main\n',
    'status --porcelain': ' M src/index.js\n?? src/new.js\n',
  }
  const run = async (_root, args) => outputs[args.join(' ')] ?? ''

  const manager = createCheckpointManager({ run })
  const checkpoint = await manager.record('/repo', '修改前')

  assert.equal(checkpoint.head, 'abc123')
  assert.equal(checkpoint.branch, 'main')
  assert.equal(checkpoint.dirty, true)
  assert.deepEqual(checkpoint.changed_files, [
    { status: 'M', path: 'src/index.js' },
    { status: '??', path: 'src/new.js' },
  ])
  assert.equal(checkpoint.label, '修改前')
  assert.match(checkpoint.note, /不会提交/)
})

test('compare：给出 added/removed/modified 与恢复说明', () => {
  const manager = createCheckpointManager({ run: async () => '' })
  const before = {
    head: 'aaa',
    dirty: true,
    changed_files: [{ status: 'M', path: 'a.js' }, { status: 'M', path: 'b.js' }],
  }
  const after = {
    head: 'bbb',
    dirty: true,
    // a.js 的状态从 M 变成 MM（既是暂存又有未暂存改动）→ 应算 modified
    changed_files: [{ status: 'MM', path: 'a.js' }, { status: '??', path: 'c.js' }],
  }

  const diff = manager.compare(before, after)
  assert.equal(diff.head_changed, true)
  assert.deepEqual(diff.added, [{ path: 'c.js', status: '??' }])
  assert.deepEqual(diff.removed, [{ path: 'b.js', status: 'M' }])
  assert.deepEqual(diff.modified, [{ path: 'a.js', from: 'M', to: 'MM' }])
  assert.equal(diff.unchanged, false)
  assert.match(diff.restore_hint, /git diff aaa/)
  assert.match(diff.restore_hint, /不会替你执行/)
})

test('compare：完全相同则 unchanged=true', () => {
  const manager = createCheckpointManager({ run: async () => '' })
  const same = { head: 'x', dirty: false, changed_files: [] }
  const diff = manager.compare(same, same)
  assert.equal(diff.unchanged, true)
})

test('compare：无提交时恢复说明给出替代方案', () => {
  const manager = createCheckpointManager({ run: async () => '' })
  const diff = manager.compare({ head: null, dirty: true, changed_files: [] }, { head: null, dirty: false, changed_files: [] })
  assert.match(diff.restore_hint, /文件级备份/)
})

test('craft_checkpoint 工具：status/record/compare/未知动作', async () => {
  const outputs = {
    'rev-parse HEAD': 'deadbeef\n',
    'rev-parse --abbrev-ref HEAD': 'main\n',
    'status --porcelain': '',
  }
  const definition = checkpointToolDefinition({ run: async (_root, args) => outputs[args.join(' ')] ?? '' })

  const status = await definition.execute({ action: 'status', path: HERE })
  assert.equal(status.ok, true)
  assert.equal(status.available, true)

  const record = await definition.execute({ action: 'record', label: '阶段完成', path: HERE })
  assert.equal(record.ok, true)
  assert.equal(record.checkpoint.head, 'deadbeef')
  assert.equal(record.checkpoint.dirty, false)

  const compare = await definition.execute({ action: 'compare', before: record.checkpoint, path: HERE })
  assert.equal(compare.ok, true)
  assert.equal(compare.unchanged, true)

  const missingBefore = await definition.execute({ action: 'compare', path: HERE })
  assert.equal(missingBefore.ok, false)
  assert.match(missingBefore.error, /before/)

  const unknown = await definition.execute({ action: 'nope', path: HERE })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /未知 action/)
})

test('craft_checkpoint：git 不可用时给可操作报错（不崩）', async () => {
  const definition = checkpointToolDefinition({
    run: async () => { throw new Error('当前沙箱禁止子进程管道（EPERM）：无法调用 git。') },
  })
  const result = await definition.execute({ action: 'record', path: HERE })
  assert.equal(result.ok, false)
  assert.match(result.error, /EPERM/)
})

test('LIMITS 常量合理', () => {
  assert.equal(LIMITS.maxFiles, 4000)
  assert.equal(LIMITS.maxFileBytes, 512 * 1024)
  assert.equal(LIMITS.maxDepth, 12)
})
