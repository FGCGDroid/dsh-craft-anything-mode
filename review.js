/**
 * Review Engine（V2 文档 §35）。
 *
 * 文档要求：每次重要修改后检查八问——
 *   ① 是否符合需求 ② 是否破坏原有功能 ③ 是否存在安全问题 ④ 是否产生不必要依赖
 *   ⑤ 是否存在未处理错误 ⑥ 是否遗漏测试 ⑦ 是否扩大权限 ⑧ 是否产生不必要网络行为
 * 并输出**修改摘要和风险说明**。
 *
 * 设计原则：**每问都给明确状态**，判不了就写 `unknown` 并说明原因，
 * 不用"看起来没问题"糊过去。
 *
 * 状态取值：
 *   pass     已检查且没发现问题
 *   warn     需要人看一眼
 *   fail     明确有问题
 *   unknown  缺少判断所需输入（例如没跑测试就没法说"没破坏功能"）
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const REVIEW_QUESTIONS = Object.freeze([
  { key: 'requirementFit', title: '是否符合需求' },
  { key: 'regression', title: '是否破坏原有功能' },
  { key: 'security', title: '是否存在安全问题' },
  { key: 'dependencies', title: '是否产生不必要依赖' },
  { key: 'unhandledErrors', title: '是否存在未处理错误' },
  { key: 'missingTests', title: '是否遗漏测试' },
  { key: 'permissions', title: '是否扩大权限' },
  { key: 'network', title: '是否产生不必要网络行为' },
])

const CODE_EXT = /\.(m|c)?[jt]sx?$|\.py$|\.go$|\.rs$|\.java$|\.kt$|\.swift$/
const TEST_EXT = /(\.|_)(test|spec)\.[cm]?[jt]sx?$|_test\.go$|^test_.*\.py$|Tests?\.(java|kt|swift)$/

/** 写死的不安全模式：评审时只做提示，真正判定交给 sie-scan（如有） */
const PERMISSION_PATTERNS = [
  { re: /\bchmod\s+777\b/, why: 'chmod 777' },
  { re: /\bsudo\b/, why: 'sudo' },
  { re: /--dangerously-skip-permissions/, why: '跳过权限确认' },
  { re: /sandbox\s*[:=]\s*false/i, why: '关闭沙箱' },
  { re: /allowAll\w*/i, why: 'allowAll 类开关' },
  { re: /<uses-permission[^>]*android:name="android\.permission\./i, why: 'Android 权限声明' },
]

/** 空 catch：错误被吞掉 */
const EMPTY_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*)?\s*\}/g

const NETWORK_PATTERN = /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket\s*\(|https?:\/\/[A-Za-z0-9])/g

const result = (status, detail, evidence = []) => ({ status, detail, evidence })

/**
 * 执行八问评审。
 *
 * @param {string} root
 * @param {{
 *   changed: {path: string, status?: string}[],
 *   declaredTargets?: string[],
 *   planOutputs?: string[],
 *   testsRun?: {ok: boolean, failed?: number, summary?: string} | null,
 *   scanFindings?: {rule: string, severity: string, path: string}[],
 *   dependencyChanged?: boolean,
 * }} input
 */
export async function review(root, input = {}) {
  const changed = Array.isArray(input.changed) ? input.changed : []
  const changedPaths = changed.map((item) => String(item.path).split('\\').join('/'))
  const findings = []

  const codeChanged = changedPaths.filter((path) => CODE_EXT.test(path))
  const testChanged = changedPaths.filter((path) => TEST_EXT.test(path))

  // ① 符合需求：变更是否都在声明范围内
  const declared = new Set([
    ...(Array.isArray(input.declaredTargets) ? input.declaredTargets : []),
    ...(Array.isArray(input.planOutputs) ? input.planOutputs : []),
  ].map((path) => String(path).split('\\').join('/')))

  if (changedPaths.length === 0) {
    findings.push({ ...REVIEW_QUESTIONS[0], key: REVIEW_QUESTIONS[0].key, ...result('unknown', '没有变更可以对照需求') })
  } else if (declared.size === 0) {
    findings.push({
      ...REVIEW_QUESTIONS[0],
      ...result('unknown', '没有提供声明的修改范围（declaredTargets / planOutputs），无法判断是否符合需求'),
    })
  } else {
    const outOfScope = changedPaths.filter((path) => !declared.has(path))
    findings.push({
      ...REVIEW_QUESTIONS[0],
      ...(outOfScope.length === 0
        ? result('pass', `全部 ${changedPaths.length} 个变更文件都在声明范围内`)
        : result('fail', `${outOfScope.length} 个文件超出声明范围：${outOfScope.join(', ')}`, outOfScope)),
    })
  }

  // ② 破坏原有功能：只能靠测试结论
  const testsRun = input.testsRun ?? null
  if (testsRun === null) {
    findings.push({ ...REVIEW_QUESTIONS[1], ...result('unknown', '没有测试结论（先跑 §34 Test Runner），无法断言没破坏功能') })
  } else if (testsRun.ok === true) {
    findings.push({ ...REVIEW_QUESTIONS[1], ...result('pass', testsRun.summary ?? '测试通过') })
  } else {
    findings.push({ ...REVIEW_QUESTIONS[1], ...result('fail', testsRun.summary ?? `测试失败${Number.isInteger(testsRun.failed) ? `（${testsRun.failed} 项）` : ''}`) })
  }

  // ③ 安全问题：由外部扫描器（sie-scan）提供结论
  const scanFindings = Array.isArray(input.scanFindings) ? input.scanFindings : null
  if (scanFindings === null) {
    findings.push({ ...REVIEW_QUESTIONS[2], ...result('unknown', '没有安全扫描结论（未提供 scanFindings）') })
  } else {
    const severe = scanFindings.filter((finding) => finding.severity === 'critical' || finding.severity === 'high')
    findings.push({
      ...REVIEW_QUESTIONS[2],
      ...(severe.length === 0
        ? result('pass', `扫描 ${scanFindings.length} 条，其中 critical/high 为 0`)
        : result('fail', `${severe.length} 条高危：${severe.slice(0, 5).map((f) => `${f.rule}@${f.path}`).join(', ')}`,
          severe.map((f) => `${f.rule}@${f.path}`))),
    })
  }

  // ④ 不必要依赖：看 package.json 是否被改
  const touchedManifest = changedPaths.filter((path) => /(^|\/)package\.json$|requirements\.txt$|go\.mod$|Cargo\.toml$/.test(path))
  if (touchedManifest.length > 0 || input.dependencyChanged === true) {
    findings.push({
      ...REVIEW_QUESTIONS[3],
      ...result('warn', `依赖清单有变动（${touchedManifest.join(', ') || '由调用方声明'}）：需人工确认是否必要`, touchedManifest),
    })
  } else {
    findings.push({ ...REVIEW_QUESTIONS[3], ...result('pass', '没有改动依赖清单') })
  }

  // ⑤ 未处理错误：空 catch
  const emptyCatches = []
  for (const path of codeChanged) {
    let text
    try {
      text = await readFile(join(root, path), 'utf8')
    } catch {
      continue
    }
    const matches = [...text.matchAll(EMPTY_CATCH)]
    if (matches.length > 0) emptyCatches.push({ path, count: matches.length })
  }
  findings.push({
    ...REVIEW_QUESTIONS[4],
    ...(emptyCatches.length === 0
      ? result('pass', '变更文件里没有空 catch')
      : result('warn', `${emptyCatches.length} 个文件存在空 catch（错误被吞掉）：${emptyCatches.map((item) => `${item.path}×${item.count}`).join(', ')}`,
        emptyCatches.map((item) => item.path))),
  })

  // ⑥ 遗漏测试：改了代码没改测试
  if (codeChanged.length === 0) {
    findings.push({ ...REVIEW_QUESTIONS[5], ...result('pass', '没有代码变更，无需测试') })
  } else if (testChanged.length > 0) {
    findings.push({ ...REVIEW_QUESTIONS[5], ...result('pass', `同时改了 ${testChanged.length} 个测试文件`) })
  } else {
    findings.push({
      ...REVIEW_QUESTIONS[5],
      ...result('warn', `改了 ${codeChanged.length} 个代码文件但没改测试：${codeChanged.slice(0, 5).join(', ')}`, codeChanged),
    })
  }

  // ⑦ 扩大权限
  const permissionHits = []
  for (const path of changedPaths) {
    let text
    try {
      text = await readFile(join(root, path), 'utf8')
    } catch {
      continue
    }
    for (const pattern of PERMISSION_PATTERNS) {
      if (pattern.re.test(text)) permissionHits.push({ path, why: pattern.why })
    }
  }
  findings.push({
    ...REVIEW_QUESTIONS[6],
    ...(permissionHits.length === 0
      ? result('pass', '没有发现权限扩大迹象')
      : result('warn', `发现 ${permissionHits.length} 处权限相关改动：${permissionHits.map((hit) => `${hit.path}(${hit.why})`).join(', ')}`,
        permissionHits.map((hit) => hit.path))),
  })

  // ⑧ 不必要网络行为
  const networkHits = []
  for (const path of changedPaths) {
    let text
    try {
      text = await readFile(join(root, path), 'utf8')
    } catch {
      continue
    }
    const matches = [...text.matchAll(NETWORK_PATTERN)]
    if (matches.length > 0) networkHits.push({ path, count: matches.length })
  }
  findings.push({
    ...REVIEW_QUESTIONS[7],
    ...(networkHits.length === 0
      ? result('pass', '变更文件里没有新增网络调用迹象')
      : result('warn', `${networkHits.length} 个文件出现网络调用/URL：${networkHits.map((item) => item.path).join(', ')}`,
        networkHits.map((item) => item.path))),
  })

  const counts = { pass: 0, warn: 0, fail: 0, unknown: 0 }
  for (const finding of findings) counts[finding.status] += 1

  const ok = counts.fail === 0

  return {
    ok,
    questions: findings,
    counts,
    changes: {
      total: changedPaths.length,
      code: codeChanged,
      tests: testChanged,
    },
    risk_note: counts.fail > 0
      ? `有 ${counts.fail} 项未通过，建议先修正再继续。`
      : counts.warn > 0
        ? `没有明确失败，但有 ${counts.warn} 项需人工确认。`
        // unknown 不是 pass：5 项通过 + 3 项 unknown 时不能说"全部通过"（实测踩过）
        : counts.unknown > 0
          ? `没有失败项，但有 ${counts.unknown} 项缺输入无法判定——不能据此宣称通过。`
          : '八问全部通过。',
    /** unknown 不代表没问题，必须说清楚 */
    unknowns_note: counts.unknown > 0
      ? `有 ${counts.unknown} 项因缺少输入而无法判定（见对应项的 detail）——这不等于"没问题"。`
      : null,
  }
}
