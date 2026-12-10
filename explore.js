/**
 * Repository Explorer（V2 文档 §32）。
 *
 * 文档要求：目录树识别、文件搜索、代码符号搜索、依赖关系识别、配置文件识别、
 * 入口文件识别、测试文件识别；**默认排除** .git / node_modules / dist / build /
 * 大型二进制 / 缓存 / 凭据目录，且**排除规则必须可配置**。
 *
 * 设计约束：
 *   · **不跟随符号链接**（防止探出预期目录）
 *   · 三重上限（文件数 / 单文件字节 / 总深度），超限如实标记 truncated
 *   · 只读，不创建、不修改、不删除任何文件
 *   · 二进制按扩展名跳过，不做内容嗅探（嗅探要读全文，成本不值得）
 */

import { lstat, readdir, readFile } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'

/** 文档要求默认排除的目录；调用方可通过 exclude 额外追加 */
export const DEFAULT_EXCLUDES = Object.freeze([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.build',
  'out',
  'target',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  // 凭据目录：文档明确要求排除
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
])

export const LIMITS = Object.freeze({
  maxFiles: 4000,
  maxFileBytes: 512 * 1024,
  maxDepth: 12,
  maxSymbols: 500,
  maxSymbolFiles: 400,
})

const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte',
  '.py', '.go', '.java', '.kt', '.rs', '.rb', '.php', '.cs', '.swift',
])

const CONFIG_FILENAMES = new Set([
  'package.json', 'tsconfig.json', 'jsconfig.json', 'vite.config.js', 'vite.config.ts',
  'webpack.config.js', 'rollup.config.js', 'esbuild.config.js',
  'pyproject.toml', 'setup.py', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml',
  'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml',
  'cordis.patch.yml', 'craft.json', 'cspell.json', '.gitignore', '.gitattributes',
])

const TEST_PATTERN = /(\.|_)(test|spec)\.[cm]?[jt]sx?$|^test_.*\.py$|_test\.go$|Tests?\.(java|kt|swift|cs)$/
const ENTRY_NAMES = new Set([
  'index.js', 'index.mjs', 'index.cjs', 'index.ts', 'main.js', 'main.mjs', 'main.ts',
  'app.js', 'app.ts', 'server.js', 'server.ts', 'cli.js', 'cli.mjs',
  'main.py', 'app.py', '__main__.py', 'main.go', 'Main.java', 'main.rs',
])

/** 符号提取：够用就好，不做 AST（ADR-0002：不引入重型解析器） */
const SYMBOL_PATTERNS = [
  { kind: 'function', re: /^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm },
  { kind: 'function', re: /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm },
  { kind: 'class', re: /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/gm },
  { kind: 'const', re: /^\s*export\s+const\s+([A-Za-z_$][\w$]*)/gm },
  { kind: 'interface', re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/gm },
  { kind: 'type', re: /^\s*export\s+type\s+([A-Za-z_$][\w$]*)/gm },
]

export function classifyFile(name) {
  if (TEST_PATTERN.test(name)) return 'test'
  if (CONFIG_FILENAMES.has(name)) return 'config'
  if (ENTRY_NAMES.has(name)) return 'entry'
  const ext = extname(name).toLowerCase()
  if (CODE_EXTENSIONS.has(ext)) return 'code'
  if (['.md', '.txt', '.rst'].includes(ext)) return 'doc'
  if (['.json', '.yml', '.yaml', '.toml', '.ini', '.xml', '.properties'].includes(ext)) return 'data'
  return 'other'
}

/**
 * 遍历目录，返回文件清单（相对路径）。
 * @param {string} root
 * @param {{ exclude?: string[], maxFiles?: number, maxDepth?: number }} [options]
 */
export async function listTree(root, options = {}) {
  const exclude = new Set([...DEFAULT_EXCLUDES, ...(Array.isArray(options.exclude) ? options.exclude : [])])
  const maxFiles = Number.isInteger(options.maxFiles) ? options.maxFiles : LIMITS.maxFiles
  const maxDepth = Number.isInteger(options.maxDepth) ? options.maxDepth : LIMITS.maxDepth

  const files = []
  const skipped = []
  let truncated = false

  const walk = async (dir, depth) => {
    if (truncated) return
    if (depth > maxDepth) { truncated = true; return }

    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      if (files.length >= maxFiles) { truncated = true; return }

      const full = join(dir, entry.name)
      if (entry.isSymbolicLink()) { skipped.push({ path: relative(root, full), reason: 'symlink' }); continue }
      if (entry.isDirectory()) {
        if (exclude.has(entry.name)) { skipped.push({ path: relative(root, full), reason: 'excluded' }); continue }
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue

      let info
      try {
        info = await lstat(full)
      } catch {
        continue
      }
      const rel = relative(root, full).split('\\').join('/')
      if (info.size > LIMITS.maxFileBytes) { skipped.push({ path: rel, reason: 'too-large', bytes: info.size }); continue }
      files.push({ path: rel, size: info.size, kind: classifyFile(entry.name), name: entry.name })
    }
  }

  await walk(root, 0)
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, skipped, truncated }
}

/** 在代码文件里找符号（正则级，够用且便宜） */
export async function indexSymbols(root, files, options = {}) {
  const maxSymbols = Number.isInteger(options.maxSymbols) ? options.maxSymbols : LIMITS.maxSymbols
  const maxSymbolFiles = Number.isInteger(options.maxSymbolFiles) ? options.maxSymbolFiles : LIMITS.maxSymbolFiles

  const symbols = []
  const symbolFiles = []
  let truncated = false

  for (const file of files) {
    // 入口文件（index.js / main.ts …）也是代码，必须一起做符号提取——
    // 它们恰恰是最该看的文件。实测踩过：只筛 kind==='code' 会漏掉整个入口。
    if (file.kind !== 'code' && file.kind !== 'entry') continue
    if (symbolFiles.length >= maxSymbolFiles) { truncated = true; break }

    let text
    try {
      text = await readFile(join(root, file.path), 'utf8')
    } catch {
      continue
    }
    symbolFiles.push(file.path)

    for (const { kind, re } of SYMBOL_PATTERNS) {
      const pattern = new RegExp(re.source, re.flags)
      let match
      while ((match = pattern.exec(text)) !== null) {
        if (symbols.length >= maxSymbols) { truncated = true; break }
        // 行号：用已匹配部分的换行数估算，够定位
        const line = text.slice(0, match.index).split('\n').length
        symbols.push({ name: match[1], kind, path: file.path, line })
      }
      if (truncated) break
    }
    if (truncated) break
  }

  return { symbols, symbolFiles: symbolFiles.length, truncated }
}

/**
 * 探查一个仓库。纯只读。
 * @param {string} root 绝对路径
 * @param {{ exclude?: string[], maxFiles?: number, maxDepth?: number, withSymbols?: boolean }} [options]
 */
export async function explore(root, options = {}) {
  const { files, skipped, truncated } = await listTree(root, options)

  const byKind = Object.create(null)
  const byExtension = Object.create(null)
  for (const file of files) {
    byKind[file.kind] = (byKind[file.kind] ?? 0) + 1
    const ext = extname(file.name).toLowerCase() || '(none)'
    byExtension[ext] = (byExtension[ext] ?? 0) + 1
  }

  const topLevelDirs = new Set()
  for (const file of files) {
    const segments = file.path.split('/')
    topLevelDirs.add(segments.length > 1 ? segments[0] : '(root)')
  }

  const entryCandidates = files.filter((file) => file.kind === 'entry').map((file) => file.path)
  const testFiles = files.filter((file) => file.kind === 'test').map((file) => file.path)
  const configFiles = files.filter((file) => file.kind === 'config').map((file) => file.path)

  const result = {
    root,
    summary: {
      files: files.length,
      byKind,
      byExtension,
      topLevelDirs: [...topLevelDirs].sort(),
      truncated,
      skipped: skipped.length,
    },
    entryCandidates,
    testFiles,
    configFiles,
    skipped,
  }

  if (options.withSymbols === true) {
    const indexed = await indexSymbols(root, files, options)
    result.symbols = indexed.symbols
    result.summary.symbolFiles = indexed.symbolFiles
    result.summary.symbolsTruncated = indexed.truncated
  }

  if (options.withDependencies === true) {
    const deps = await indexDependencies(root, files, options)
    result.dependencies = {
      confidence: deps.confidence,
      method: deps.method,
      internalEdges: deps.internalEdges,
      external: deps.external,
      unresolved: deps.unresolved.slice(0, 50),
      cycles: deps.cycles,
      truncated: deps.truncated,
    }
    result.summary.externalPackages = deps.external.length
    result.summary.importCycles = deps.cycles.length
  }

  return result
}

/**
 * 依赖关系识别（§32 列出的能力之一）。
 *
 * **刻意用正则而不是 AST**（ADR-0002：不引重型解析器），因此结论标 `confidence: 'low'`：
 *   · 只认静态字面量说明符；`import(someVar)` 这类动态加载**不进图**
 *   · 注释与字符串里出现 `require('x')` 会误报——这是该方案的已知代价
 *   · 内部路径解析失败时标 `resolved: false`，不猜
 *
 * 宁可承认低置信度，也不假装做了完整的模块解析。
 */
const IMPORT_PATTERNS = [
  { kind: 'import', re: /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g },
  { kind: 'export', re: /\bexport\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g },
  { kind: 'require', re: /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g },
  { kind: 'dynamic-import', re: /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g },
]

const NODE_BUILTINS = new Set([
  'assert', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto',
  'dgram', 'dns', 'events', 'fs', 'http', 'http2', 'https', 'module', 'net', 'os',
  'path', 'perf_hooks', 'process', 'punycode', 'querystring', 'readline', 'repl',
  'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'v8', 'vm',
  'worker_threads', 'zlib',
])

/** 说明符分类：相对路径 / Node 内建 / 外部包 */
export function classifySpecifier(specifier) {
  if (typeof specifier !== 'string' || specifier === '') return 'unknown'
  if (specifier.startsWith('.')) return 'relative'
  if (specifier.startsWith('node:')) return 'builtin'
  if (specifier.startsWith('/') || /^[A-Za-z]:[\\/]/.test(specifier)) return 'absolute'
  const bare = specifier.split('/')[0]
  if (NODE_BUILTINS.has(bare)) return 'builtin'
  return 'external'
}

/** 外部包名（@scope/name 取两段，其余取第一段） */
export function packageNameOf(specifier) {
  const parts = String(specifier).split('/')
  if (parts[0]?.startsWith('@')) return parts.slice(0, 2).join('/')
  return parts[0] ?? ''
}

const posixDir = (path) => {
  const index = path.lastIndexOf('/')
  return index === -1 ? '' : path.slice(0, index)
}

/** 把相对说明符解析成 fileSet 里的真实路径；解析不到返回 null（不猜） */
export function resolveSpecifier(fromPath, specifier, fileSet) {
  if (classifySpecifier(specifier) !== 'relative') return null
  const base = posixDir(fromPath)
  const joined = []
  for (const segment of `${base}/${specifier}`.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') joined.pop()
    else joined.push(segment)
  }
  const candidate = joined.join('/')

  const extensions = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '/index.js', '/index.ts', '/index.mjs']
  for (const extension of extensions) {
    const full = `${candidate}${extension}`
    if (fileSet.has(full)) return full
  }

  // TS 项目里 `import './b.js'` 常指向 b.ts：把扩展名换掉再试一轮
  const withoutExtension = candidate.replace(/\.(js|mjs|cjs|jsx|ts|tsx)$/, '')
  if (withoutExtension !== candidate) {
    for (const extension of extensions) {
      const full = `${withoutExtension}${extension}`
      if (fileSet.has(full)) return full
    }
  }

  return null
}

/**
 * 建立依赖边。
 * @param {string} root
 * @param {{path: string, kind: string}[]} files listTree 的输出
 * @param {{maxFiles?: number}} [options]
 */
export async function indexDependencies(root, files, options = {}) {
  const maxFiles = Number.isInteger(options.maxFiles) ? options.maxFiles : LIMITS.maxSymbolFiles
  // files 来自 listTree()；缺参时安全返回空图而不是崩
  const list = Array.isArray(files) ? files : []
  const fileSet = new Set(list.map((file) => file.path))
  const targets = list.filter((file) => file.kind === 'code' || file.kind === 'entry').slice(0, maxFiles)

  const edges = []
  const unresolved = []
  const external = new Map()
  const truncated = list.length > targets.length

  for (const file of targets) {
    let text
    try {
      text = await readFile(join(root, file.path), 'utf8')
    } catch {
      continue
    }

    for (const { kind, re } of IMPORT_PATTERNS) {
      const pattern = new RegExp(re.source, re.flags)
      let match
      while ((match = pattern.exec(text)) !== null) {
        const specifier = match[1]
        const category = classifySpecifier(specifier)

        if (category === 'relative') {
          const resolved = resolveSpecifier(file.path, specifier, fileSet)
          if (resolved === null) {
            unresolved.push({ from: file.path, specifier })
            edges.push({ from: file.path, to: specifier, kind, type: 'internal', resolved: false })
          } else {
            edges.push({ from: file.path, to: resolved, kind, type: 'internal', resolved: true })
          }
          continue
        }

        if (category === 'builtin') {
          edges.push({
            from: file.path,
            to: specifier.startsWith('node:') ? specifier : `node:${specifier}`,
            kind,
            type: 'builtin',
            resolved: true,
          })
          continue
        }

        const name = packageNameOf(specifier)
        if (!external.has(name)) external.set(name, { name, count: 0, importers: new Set() })
        const entry = external.get(name)
        entry.count += 1
        entry.importers.add(file.path)
        edges.push({ from: file.path, to: name, kind, type: 'external', resolved: true })
      }
    }
  }

  const internalEdges = edges.filter((edge) => edge.type === 'internal' && edge.resolved === true)

  return {
    confidence: 'low',
    method: '正则匹配静态说明符（非 AST）；动态加载与非字面量说明符不在图内',
    edges,
    internalEdges: internalEdges.length,
    external: [...external.values()]
      .map((entry) => ({ name: entry.name, count: entry.count, importers: [...entry.importers] }))
      .sort((a, b) => b.count - a.count),
    unresolved,
    cycles: findImportCycles(internalEdges),
    truncated,
  }
}

/** 在内部依赖图上找环（只看文件到文件） */
export function findImportCycles(internalEdges) {
  const graph = new Map()
  for (const edge of internalEdges) {
    if (!graph.has(edge.from)) graph.set(edge.from, [])
    graph.get(edge.from).push(edge.to)
  }

  const state = new Map()
  const stack = []
  const cycles = []

  const visit = (node) => {
    const current = state.get(node) ?? 0
    if (current === 2) return
    if (current === 1) {
      const start = stack.indexOf(node)
      if (start !== -1) cycles.push(stack.slice(start).concat(node))
      return
    }
    state.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) visit(next)
    stack.pop()
    state.set(node, 2)
  }

  for (const node of graph.keys()) visit(node)
  return cycles.slice(0, 20)
}
