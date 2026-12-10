/**
 * §30 Specification Engine 与 §33 Code Editor 约束的测试。
 *
 * 两条重点：
 *   · spec 的十节必须**真的写了**（只有注释占位不算）
 *   · 改代码必须**先有检查点、后核对范围**，越界修改要被拒
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  SPEC_SECTIONS,
  isSectionFilled,
  renderSpecTemplate,
  splitSections,
  validateSpec,
} from '../spec.js'
import {
  collectFileNames,
  guessRelatedTests,
  preflight,
  verify,
} from '../edit.js'

const goodRequirements = () => ({
  goal: '复刻设置页的布局与交互',
  scope: { include: ['设置页'], exclude: ['付费墙'] },
  inputs: ['capture/desktop.png'],
  outputs: ['app/settings.html'],
  environment: { runtime: 'node >= 20' },
  acceptance: ['自检全过', { criterion: '与截图一致' }],
  open_questions: [],
  constraints: ['不引第三方 UI 库'],
  security: ['不读取页面 JS'],
})

// ── §30 ───────────────────────────────────────────────────

test('§30：十节清单与文档一致', () => {
  assert.deepEqual(SPEC_SECTIONS.map((section) => section.title), [
    '项目目标', '功能清单', '非功能需求', '架构设计', '数据结构',
    '接口设计', '安全要求', '测试要求', '验收标准', '风险和限制',
  ])
})

test('§30：模板包含全部十节，且需求内容被带进去', () => {
  const md = renderSpecTemplate(goodRequirements())
  for (const section of SPEC_SECTIONS) {
    assert.ok(md.includes(`## ${section.title}`), `模板缺少「${section.title}」`)
  }
  assert.match(md, /复刻设置页的布局与交互/)
  assert.match(md, /明确不做：付费墙/)
  assert.match(md, /- \[ \] 与截图一致/)
})

test('§30：空模板只有占位 → 校验不通过（注释不算写）', () => {
  const md = renderSpecTemplate({ goal: 'x' })
  const result = validateSpec(md)

  assert.equal(result.ok, false)
  assert.ok(result.empty.length > 0, '空节应被识别为"没写"')
  assert.ok(result.errors.some((error) => error.includes('空的')), JSON.stringify(result.errors))
})

test('§30：模板补齐后校验通过（含 CRAFT-F-002 的证据与未证实标记）', () => {
  let md = renderSpecTemplate(goodRequirements())
  // 把占位节补上真实内容
  md = md.replace('<!-- 待补充：性能/兼容性/可用性 -->', '首屏 < 1s，兼容 Chrome 120+')
  md = md.replace('<!-- 待补充：核心对象与字段 -->', 'Setting { key: string, value: string }')
  md = md.replace('<!-- 待补充：对外接口与契约 -->', 'GET /api/settings -> {items: Setting[]}')
  md = md.replace('<!-- 待补充：测试命令与覆盖要求 -->', 'node --test test/*.mjs，覆盖 >= 80%')

  // CRAFT-F-002：规格必须关联证据
  md = md.replace(
    '<!-- 待补充：把支撑结论的证据 id 列在这里（ev-…），或在行为规则里内联引用 -->',
    '- ev-000001（设置页截图）',
  )

  const result = validateSpec(md, { evidenceIds: ['ev-000001'] })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(result.present, 10)
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.evidence_refs, ['ev-000001'])
  assert.deepEqual(result.dangling, [])
})

test('CRAFT-F-002：没有证据引用 → 拒绝', () => {
  let md = renderSpecTemplate(goodRequirements())
  md = md.replace('<!-- 待补充：性能/兼容性/可用性 -->', 'x')
  md = md.replace('<!-- 待补充：核心对象与字段 -->', 'x')
  md = md.replace('<!-- 待补充：对外接口与契约 -->', 'x')
  md = md.replace('<!-- 待补充：测试命令与覆盖要求 -->', 'x')
  md = md.replace('<!-- 待补充：把支撑结论的证据 id 列在这里（ev-…），或在行为规则里内联引用 -->', '（无）')

  const result = validateSpec(md)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes('证据引用')), JSON.stringify(result.errors))
})

test('CRAFT-F-002：引用不存在的证据 → 拒绝并点名', () => {
  let md = renderSpecTemplate(goodRequirements())
  md = md.replace('<!-- 待补充：性能/兼容性/可用性 -->', 'x')
  md = md.replace('<!-- 待补充：核心对象与字段 -->', 'x')
  md = md.replace('<!-- 待补充：对外接口与契约 -->', 'x')
  md = md.replace('<!-- 待补充：测试命令与覆盖要求 -->', 'x')
  md = md.replace('<!-- 待补充：把支撑结论的证据 id 列在这里（ev-…），或在行为规则里内联引用 -->', '- ev-999999')

  const result = validateSpec(md, { evidenceIds: ['ev-000001'] })
  assert.equal(result.ok, false)
  assert.deepEqual(result.dangling, ['ev-999999'])
  assert.ok(result.errors.some((e) => e.includes('ev-999999')))
})

test('CRAFT-F-002：缺少未证实标记 → 拒绝', () => {
  let md = renderSpecTemplate(goodRequirements())
  md = md.replace('<!-- 待补充：性能/兼容性/可用性 -->', 'x')
  md = md.replace('<!-- 待补充：核心对象与字段 -->', 'x')
  md = md.replace('<!-- 待补充：对外接口与契约 -->', 'x')
  md = md.replace('<!-- 待补充：测试命令与覆盖要求 -->', 'x')
  md = md.replace('<!-- 待补充：把支撑结论的证据 id 列在这里（ev-…），或在行为规则里内联引用 -->', '- ev-000001')
  md = md.replace('> 未证实项一律标注「待确认」，不要写成已确认。', '')

  const result = validateSpec(md, { evidenceIds: ['ev-000001'] })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.includes('未证实项标记')), JSON.stringify(result.errors))
})

test('§30：缺节被点名', () => {
  const md = renderSpecTemplate(goodRequirements()).replace('## 接口设计', '## （删掉的节）')
  const result = validateSpec(md)
  assert.equal(result.ok, false)
  assert.ok(result.missing.includes('接口设计'))
})

test('§30：isSectionFilled 只把注释当空', () => {
  assert.equal(isSectionFilled(''), false)
  assert.equal(isSectionFilled('   '), false)
  assert.equal(isSectionFilled('<!-- 待补充 -->'), false)
  assert.equal(isSectionFilled('<!-- x -->\n有内容'), true)
  assert.equal(isSectionFilled(undefined), false)
})

test('§30：splitSections 能按标题切分', () => {
  const sections = splitSections('# T\n\n## A\n内容A\n## B\n内容B\n')
  assert.equal(sections.get('A'), '内容A')
  assert.equal(sections.get('B'), '内容B')
})

test('§30：validateSpec 对非字符串安全', () => {
  for (const bad of [null, undefined, 42, {}]) {
    const result = validateSpec(bad)
    assert.equal(result.ok, false)
    assert.equal(result.missing.length, 10)
  }
})

// ── §33 ───────────────────────────────────────────────────

const makeProject = async () => {
  const root = await mkdtemp(join(tmpdir(), 'craft-edit-'))
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'tests'), { recursive: true })
  await writeFile(join(root, 'src', 'settings.js'), 'export const a = 1\n', 'utf8')
  await writeFile(join(root, 'src', 'other.js'), 'export const b = 2\n', 'utf8')
  await writeFile(join(root, 'tests', 'settings.test.js'), 'test()\n', 'utf8')
  return root
}

test('§33 preflight：没有检查点必须拒绝', async () => {
  const root = await makeProject()
  try {
    const result = await preflight(root, { targets: ['src/settings.js'] })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => error.includes('检查点')), JSON.stringify(result.errors))
    assert.equal(result.ticket, null, '被拒时不得发出 ticket')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 preflight：目标不存在必须拒绝', async () => {
  const root = await makeProject()
  try {
    const result = await preflight(root, {
      targets: ['src/missing.js'],
      checkpoint: { digest: 'd1', head: 'abc' },
    })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => error.includes('不存在')))
    assert.equal(result.ticket, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 preflight：targets 为空必须拒绝', async () => {
  const root = await makeProject()
  try {
    const result = await preflight(root, { targets: [], checkpoint: { digest: 'd1' } })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => error.includes('targets')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 preflight：成功时给出 ticket、内容摘要与相关测试', async () => {
  const root = await makeProject()
  try {
    const allFiles = await collectFileNames(root)
    const result = await preflight(root, {
      targets: ['src/settings.js'],
      checkpoint: { digest: 'd1', head: 'abc' },
      allFiles,
    })

    assert.equal(result.ok, true, JSON.stringify(result.errors))
    assert.equal(result.ticket.digest.length, 64)
    assert.equal(result.ticket.checkpoint_head, 'abc')
    assert.equal(result.files[0].path, 'src/settings.js')
    assert.equal(result.files[0].lines, 1)
    assert.ok(result.related_tests.some((item) => item.test === 'tests/settings.test.js'), JSON.stringify(result.related_tests))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 preflight：ticket 相同输入稳定（可复现）', async () => {
  const root = await makeProject()
  try {
    const options = { targets: ['src/settings.js'], checkpoint: { digest: 'd1', head: 'abc' } }
    const a = await preflight(root, options)
    const b = await preflight(root, options)
    assert.equal(a.ticket.digest, b.ticket.digest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 verify：变更在范围内 → 通过', async () => {
  const root = await makeProject()
  try {
    const pre = await preflight(root, { targets: ['src/settings.js'], checkpoint: { digest: 'd1' } })
    const now = { changed_files: [{ status: 'M', path: 'src/settings.js' }] }

    const result = await verify(root, { ticket: pre.ticket, now })
    assert.equal(result.ok, true, JSON.stringify(result.errors))
    assert.deepEqual(result.out_of_scope, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 verify：越界修改 → 拒绝（不覆盖未授权修改）', async () => {
  const root = await makeProject()
  try {
    const pre = await preflight(root, { targets: ['src/settings.js'], checkpoint: { digest: 'd1' } })
    const now = {
      changed_files: [
        { status: 'M', path: 'src/settings.js' },
        { status: 'M', path: 'src/other.js' },      // ← 越界
        { status: '??', path: 'src/new.js' },       // ← 越界（新增）
      ],
    }

    const result = await verify(root, { ticket: pre.ticket, now })
    assert.equal(result.ok, false)
    assert.equal(result.out_of_scope.length, 2)
    assert.ok(result.errors[0].includes('越界修改'), result.errors[0])
    assert.match(result.errors[0], /不覆盖用户未授权的修改/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 verify：忽略 .git 等内部路径', async () => {
  const root = await makeProject()
  try {
    const pre = await preflight(root, { targets: ['src/settings.js'], checkpoint: { digest: 'd1' } })
    const now = { changed_files: [{ status: 'M', path: '.git/config' }, { status: 'M', path: 'src/settings.js' }] }
    const result = await verify(root, { ticket: pre.ticket, now })
    assert.equal(result.ok, true, JSON.stringify(result.errors))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 verify：缺 ticket 或 now 都拒绝', async () => {
  const root = await makeProject()
  try {
    const missingTicket = await verify(root, { ticket: null, now: { changed_files: [] } })
    assert.equal(missingTicket.ok, false)
    assert.match(missingTicket.errors[0], /ticket/)

    const missingNow = await verify(root, { ticket: { created_targets: [] }, now: null })
    assert.equal(missingNow.ok, false)
    assert.match(missingNow.errors[0], /now/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('§33 verify：内容未变时给出"是不是还没改"提醒', async () => {
  const root = await makeProject()
  try {
    const pre = await preflight(root, { targets: ['src/settings.js'], checkpoint: { digest: 'd1' } })
    const result = await verify(root, { ticket: pre.ticket, now: { changed_files: [] } })
    assert.equal(result.ok, true)
    assert.ok(result.warnings.some((warning) => warning.includes('还没改')), JSON.stringify(result.warnings))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('guessRelatedTests：同目录与 tests/ 下的同名测试都能找到', () => {
  const files = ['src/settings.js', 'src/settings.test.js', 'tests/settings.test.js', 'tests/other.test.js']
  const related = guessRelatedTests('src/settings.js', files).map((item) => item)
  assert.ok(related.includes('src/settings.test.js'))
  assert.ok(related.includes('tests/settings.test.js'))
  assert.equal(related.includes('tests/other.test.js'), false)
})
