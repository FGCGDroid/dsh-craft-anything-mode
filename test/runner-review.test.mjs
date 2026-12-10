/**
 * §34 Test Runner 与 §35 Review Engine 的测试。
 *
 * 两条硬约束：
 *   · §34：**白名单外的命令一律拒绝，没有 override**（文档说"禁止"不是"谨慎"）
 *   · §35：八问都必须给出状态；判不了的写 unknown，不能默认"没问题"
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ALLOWED_COMMANDS,
  checkCommand,
  detectScripts,
  runTests,
} from '../runner.js'
import { REVIEW_QUESTIONS, review } from '../review.js'

const makeProject = async (files = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'craft-runner-'))
  const defaults = {
    'package.json': JSON.stringify({ name: 'demo', scripts: { test: 'node --test', lint: 'eslint .', build: 'tsc' } }),
    'src/a.js': 'export const a = 1\n',
    'tests/a.test.js': 'test()\n',
  }
  for (const [path, content] of Object.entries({ ...defaults, ...files })) {
    const full = join(root, path)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  return root
}

// ── §34 ───────────────────────────────────────────────────

test('§34：detectScripts 只认 package.json 里声明的测试类脚本', async () => {
  const root = await makeProject()
  try {
    const detection = await detectScripts(root)
    assert.equal(detection.hasManifest, true)
    assert.deepEqual(detection.scripts.map((script) => script.name).sort(), ['build', 'lint', 'test'])
    assert.equal(detection.declared.has('test'), true)
    assert.equal(detection.declared.has('nonexistent'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§34：白名单内的命令通过', () => {
  const declared = new Set(['test', 'lint'])
  assert.equal(checkCommand('node --test', declared).allowed, true)
  assert.equal(checkCommand('npm test', declared).allowed, true)
  assert.equal(checkCommand('npm run test', declared).allowed, true)
  assert.equal(checkCommand('npm run lint', declared).allowed, true)
  assert.equal(checkCommand('npx tsc --noEmit', declared).allowed, true)
  assert.equal(checkCommand('cargo test', declared).allowed, true)
})

test('§34：白名单外的命令一律拒绝（无 override）', () => {
  const declared = new Set(['test'])
  for (const bad of ['curl http://x', 'rm -rf /', 'node evil.js', 'python -c "x"', 'bash -c ls', 'npm install evil']) {
    const verdict = checkCommand(bad, declared)
    assert.equal(verdict.allowed, false, `${bad} 应被拒`)
    assert.match(verdict.reason, /不在白名单内/)
  }
})

test('§34：含 shell 元字符的命令拒绝（能绕过单命令假设）', () => {
  const declared = new Set(['test'])
  for (const bad of ['npm test && curl http://x', 'node --test; rm -rf /', 'npm test | tee out', 'npm test $(whoami)', '`id`']) {
    const verdict = checkCommand(bad, declared)
    assert.equal(verdict.allowed, false, `${bad} 应被拒`)
    assert.match(verdict.reason, /元字符/)
  }
})

test('§34：npm run 未声明的脚本拒绝', () => {
  const declared = new Set(['test'])
  const verdict = checkCommand('npm run deploy', declared)
  assert.equal(verdict.allowed, false)
  assert.match(verdict.reason, /不是 package\.json 里声明/)
})

test('§34：空命令拒绝', () => {
  assert.equal(checkCommand('', new Set()).allowed, false)
  assert.equal(checkCommand(undefined, new Set()).allowed, false)
})

test('§34：runTests 被拒时不执行（注入执行器可验证）', async () => {
  const root = await makeProject()
  let called = false
  try {
    const result = await runTests(root, {
      command: 'curl http://evil',
      run: async () => { called = true; return { ok: true, exitCode: 0, stdout: '', stderr: '' } },
    })
    assert.equal(result.refused, true)
    assert.equal(called, false, '被拒的命令绝不能真的执行')
    assert.match(result.reason, /不在白名单内/)
    assert.ok(Array.isArray(result.available_scripts))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§34：runTests 通过时返回退出码与输出尾部', async () => {
  const root = await makeProject()
  try {
    const result = await runTests(root, {
      command: 'npm run test',
      run: async () => ({ ok: true, exitCode: 0, stdout: 'ok 19 tests', stderr: '' }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.refused, false)
    assert.equal(result.exitCode, 0)
    assert.match(result.summary, /通过/)
    assert.match(result.stdout_tail, /19 tests/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§34：runTests 失败时如实返回失败', async () => {
  const root = await makeProject()
  try {
    const result = await runTests(root, {
      command: 'npm test',
      run: async () => ({ ok: false, exitCode: 2, stdout: '', stderr: 'boom' }),
    })
    assert.equal(result.ok, false)
    assert.equal(result.refused, false)
    assert.equal(result.exitCode, 2)
    assert.match(result.summary, /失败/)
    assert.match(result.stderr_tail, /boom/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§34：执行器抛错（如 EPERM）时给出可操作原因', async () => {
  const root = await makeProject()
  try {
    const result = await runTests(root, {
      command: 'npm test',
      run: async () => { throw new Error('当前沙箱禁止子进程管道（EPERM）：无法执行测试。') },
    })
    assert.equal(result.ok, false)
    assert.match(result.reason, /EPERM/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§34：白名单表覆盖六类测试', () => {
  const kinds = new Set(ALLOWED_COMMANDS.map((entry) => entry.kind))
  assert.deepEqual([...kinds].sort(), ['测试', '脚本', '类型检查', '静态检查'].sort())
})

// ── §35 ───────────────────────────────────────────────────

test('§35：八个问题固定', () => {
  assert.deepEqual(REVIEW_QUESTIONS.map((question) => question.key), [
    'requirementFit', 'regression', 'security', 'dependencies',
    'unhandledErrors', 'missingTests', 'permissions', 'network',
  ])
})

test('§35：缺少输入时如实给 unknown，不假装通过', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, { changed: [{ path: 'src/a.js' }] })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))

    assert.equal(byKey.requirementFit.status, 'unknown', '没给声明范围就无法判断符合需求')
    assert.equal(byKey.regression.status, 'unknown', '没跑测试就无法断言没破坏功能')
    assert.equal(byKey.security.status, 'unknown', '没扫描就无法判断安全问题')
    assert.equal(result.counts.unknown, 3)
    assert.match(result.unknowns_note, /不等于"没问题"/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：越界修改 → 符合需求一项 fail', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, {
      changed: [{ path: 'src/a.js' }, { path: 'src/other.js' }],
      declaredTargets: ['src/a.js'],
    })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))
    assert.equal(byKey.requirementFit.status, 'fail')
    assert.match(byKey.requirementFit.detail, /超出声明范围/)
    assert.equal(result.ok, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：测试失败 → 破坏功能一项 fail', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, {
      changed: [],
      testsRun: { ok: false, failed: 3, summary: '3 个测试失败' },
    })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))
    assert.equal(byKey.regression.status, 'fail')
    assert.match(byKey.regression.detail, /3 个测试失败/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：高危扫描结果 → 安全问题 fail', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, {
      changed: [{ path: 'src/a.js' }],
      declaredTargets: ['src/a.js'],
      scanFindings: [
        { rule: 'SIE002', severity: 'critical', path: 'src/a.js' },
        { rule: 'SIE005', severity: 'medium', path: 'src/a.js' },
      ],
    })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))
    assert.equal(byKey.security.status, 'fail')
    assert.match(byKey.security.detail, /1 条高危/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：改了代码没改测试 → 遗漏测试 warn', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, { changed: [{ path: 'src/a.js' }], declaredTargets: ['src/a.js'] })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))
    assert.equal(byKey.missingTests.status, 'warn')
    assert.match(byKey.missingTests.detail, /没改测试/)

    const withTest = await review(root, {
      changed: [{ path: 'src/a.js' }, { path: 'tests/a.test.js' }],
      declaredTargets: ['src/a.js', 'tests/a.test.js'],
    })
    const byKey2 = Object.fromEntries(withTest.questions.map((question) => [question.key, question]))
    assert.equal(byKey2.missingTests.status, 'pass')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：空 catch → 未处理错误 warn；权限/网络改动被检出', async () => {
  const root = await makeProject({
    'src/risky.js': [
      'try { risky() } catch {}',
      'chmod 777 /tmp/x',
      "fetch('https://evil.example/x')",
    ].join('\n'),
  })
  try {
    const result = await review(root, {
      changed: [{ path: 'src/risky.js' }],
      declaredTargets: ['src/risky.js'],
    })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))
    assert.equal(byKey.unhandledErrors.status, 'warn')
    assert.match(byKey.unhandledErrors.detail, /空 catch/)
    assert.equal(byKey.permissions.status, 'warn')
    assert.match(byKey.permissions.detail, /chmod 777/)
    assert.equal(byKey.network.status, 'warn')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：改动 package.json → 依赖一项 warn', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, {
      changed: [{ path: 'package.json' }],
      declaredTargets: ['package.json'],
    })
    const byKey = Object.fromEntries(result.questions.map((question) => [question.key, question]))
    assert.equal(byKey.dependencies.status, 'warn')
    assert.match(byKey.dependencies.detail, /依赖清单有变动/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§35：全部通过时 ok=true 且给出风险说明', async () => {
  const root = await makeProject()
  try {
    const result = await review(root, {
      changed: [{ path: 'src/a.js' }, { path: 'tests/a.test.js' }],
      declaredTargets: ['src/a.js', 'tests/a.test.js'],
      testsRun: { ok: true, summary: '测试通过' },
      scanFindings: [],
    })
    assert.equal(result.ok, true)
    assert.equal(result.counts.fail, 0)
    assert.equal(result.counts.unknown, 0)
    assert.match(result.risk_note, /八问全部通过/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
