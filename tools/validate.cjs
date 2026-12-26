const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------------------
// Offline validator for this bundle. It never mounts anything: it parses the
// patch, re-checks every rule the DSH Loader and the mounted packages enforce,
// and evaluates the two `!!js` directory expressions under the same shapes the
// Loader can supply.
//
// Usage:
//   npm install && npm run validate
//   node tools/validate.cjs [yaml-module] [bundle-root] [profile-dir]
//
// `yaml-module` is any resolvable YAML implementation (a package name or an
// absolute path). When omitted, this script resolves `yaml` or `js-yaml` from
// node_modules. On a machine without npm access, point it at the YAML package
// that ships with the Desktop install and run it under that runtime's node:
//   $env:ELECTRON_RUN_AS_NODE = 1
//   & $env:DSH_NODE_EXECUTABLE tools/validate.cjs `
//       "$env:DSH_INSTALL_DIR\..\..\yaml" .
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const yamlSpec = argv[0] && !argv[0].startsWith('-') ? argv[0] : process.env.DSH_VALIDATE_YAML;
const root = path.resolve(argv[1] || process.env.CRAFT_BUNDLE_ROOT || path.join(__dirname, '..'));
const profileDir = argv[2] || process.env.DSH_PROFILE_DIR;

// ── YAML backend ────────────────────────────────────────────────────────────

function makeYamlV2(mod) {
  // `yaml` resolves an explicitly tagged scalar through this hook.
  const jsTag = {
    tag: 'tag:yaml.org,2002:js',
    resolve: (value) => ({ __js: String(value) }),
  };
  return { label: 'yaml', parse: (text) => mod.parse(text, { customTags: [jsTag] }) };
}

function makeJsYaml(mod) {
  const JsTag = new mod.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (s) => ({ __js: s }),
  });
  const schema = mod.DEFAULT_SCHEMA.extend([JsTag]);
  return { label: 'js-yaml', parse: (text) => mod.load(text, { schema }) };
}

function loadYaml() {
  const specs = [];
  if (yamlSpec) specs.push(yamlSpec);
  specs.push('yaml', 'js-yaml');
  for (const spec of specs) {
    let mod;
    try {
      mod = require(spec);
    } catch {
      continue;
    }
    if (!mod) continue;
    if (typeof mod.parse === 'function' && typeof mod.parseDocument === 'function') return makeYamlV2(mod);
    if (typeof mod.load === 'function' && mod.DEFAULT_SCHEMA) return makeJsYaml(mod);
  }
  return null;
}

const yaml = loadYaml();
if (!yaml) {
  console.error(
    'No YAML parser found. Run `npm install` (needs the `yaml` devDependency), or pass one:\n' +
      '  node tools/validate.cjs <yaml-module-path> [bundle-root] [profile-dir]',
  );
  process.exit(2);
}

// ── harness ─────────────────────────────────────────────────────────────────

const fail = [];
const warn = [];
const ok = (m) => console.log('  OK   ' + m);
const may = (m) => {
  warn.push(m);
  console.log('  WARN ' + m);
};
const bad = (m) => {
  fail.push(m);
  console.log('  FAIL ' + m);
};

function readText(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}
function exists(rel) {
  return fs.existsSync(path.join(root, rel));
}

console.log(`== bundle: ${root} (yaml backend: ${yaml.label}) ==`);

// ── patch document ──────────────────────────────────────────────────────────

console.log('== patch doc ==');
const patchPath = path.join(root, 'cordis.patch.yml');
if (!exists('cordis.patch.yml')) {
  bad('cordis.patch.yml missing');
  finish();
}

let doc;
try {
  doc = yaml.parse(fs.readFileSync(patchPath, 'utf8'));
} catch (e) {
  bad(`cordis.patch.yml does not parse: ${e.message.split('\n')[0]}`);
  finish();
}

if (!Array.isArray(doc)) {
  bad(`top level is not an array (got ${doc === null ? 'null' : typeof doc})`);
  finish();
}
ok(`top level array, ${doc.length} patch entr(ies)`);

const inserted = doc.flatMap((e) => (e && e.insert) || []);
// 0.11 起一个 bundle 可以插入多行：preset 声明行 + Host 插件行（craft-gate）。
// 断言改成「至少一行、id 唯一、每行都有 name」，而不是写死行数。
if (inserted.length === 0) bad('no inserted rows');
else ok(`${inserted.length} inserted row(s)`);

const rowIds = new Set();
for (const r of inserted) {
  if (!r || typeof r !== 'object') {
    bad('inserted row is not a mapping');
    continue;
  }
  if (typeof r.id !== 'string' || r.id.trim() === '') bad(`inserted row without id (name=${JSON.stringify(r.name)})`);
  else if (rowIds.has(r.id)) bad(`duplicate inserted row id: ${r.id}`);
  else rowIds.add(r.id);
  if (typeof r.name !== 'string' || r.name.trim() === '') bad(`inserted row ${r.id} has no name`);
}

const row = inserted.find((r) => r && r.id === 'preset-craft') || {};
if (row.id !== 'preset-craft') bad('no inserted row with id preset-craft');
else ok('loader row id = preset-craft');
if (row.name !== '@deepseek-ai/dsh-agent-preset') bad(`row name is ${row.name}`);
else ok('loader row name = @deepseek-ai/dsh-agent-preset');

// Host 插件行（name 指向本包自己）必须真的有一个能 apply 的入口。
const hostRow = inserted.find((r) => r && r.name === 'dsh-craft-anything-mode');
if (hostRow) {
  if (!exists('index.js')) bad('host row present but index.js missing');
  else if (!/export\s+(function\s+apply|default\s*\{)/.test(readText('index.js'))) {
    bad('index.js has no apply/default export for the host row');
  } else ok('host row has an index.js entry');
}

// Every `!!js` scalar must at least be a syntactically valid expression: the
// Loader compiles it at activation, and a syntax error aborts the whole mount.
const jsExpressions = [];
(function collectJs(node) {
  if (Array.isArray(node)) return node.forEach(collectJs);
  if (!node || typeof node !== 'object') return;
  if (typeof node.__js === 'string') jsExpressions.push(node.__js);
  for (const value of Object.values(node)) collectJs(value);
})(doc);
let jsBad = 0;
for (const expr of jsExpressions) {
  try {
    new Function('baseUrl', 'dshHomePath', 'process', `return (${expr});`);
  } catch (e) {
    jsBad += 1;
    bad(`!!js is not valid JavaScript: ${e.message} :: ${expr.slice(0, 80)}…`);
  }
}
if (!jsBad) ok(`${jsExpressions.length} !!js expression(s) compile`);

// ── preset config ───────────────────────────────────────────────────────────

const cfg = row.config || {};
console.log('== preset config ==');
if (cfg.id !== 'craft') bad(`preset id is ${cfg.id}`);
else ok('preset id = craft');
for (const k of ['name', 'description']) {
  if (!cfg[k] || typeof cfg[k] !== 'string') bad(`config.${k} missing`);
  else ok(`config.${k} (${cfg[k].length} chars)`);
}
if (typeof cfg.order !== 'number') bad('config.order missing');
else ok(`config.order = ${cfg.order}`);

const taken = ['standard', 'ptc', 'minimal', 'cordis', 'redteam'];
if (taken.includes(cfg.id)) bad(`preset id ${cfg.id} collides with an existing preset`);
else ok(`preset id not in use: ${taken.join(', ')}`);

// ── plugins ─────────────────────────────────────────────────────────────────

const plugins = Array.isArray(cfg.plugins) ? cfg.plugins : [];
if (!plugins.length) bad('config.plugins is empty or not a list');
console.log(`== plugins (${plugins.length} top-level rows, groups included) ==`);

const KNOWN = new Set([
  '@deepseek-ai/dsh-persona',
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-tool-bash',
  '@deepseek-ai/dsh-tool-pwsh',
  '@deepseek-ai/dsh-tool-fs',
  '@deepseek-ai/dsh-tool-fs-search',
  '@deepseek-ai/dsh-tool-jobs',
  '@deepseek-ai/dsh-tool-web',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-tool-todo',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-command-goal',
  '@deepseek-ai/dsh-tool-goal',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-command-compact',
  '@deepseek-ai/dsh-compaction-tool-result-pruner',
  '@deepseek-ai/dsh-tool-subagent-control',
  '@deepseek-ai/dsh-tool-subagent',
]);

const ids = new Map();
let flat = 0;
function walk(list, depth) {
  for (const p of list || []) {
    flat += 1;
    const pad = '  '.repeat(depth + 1);
    if (!p || !p.id) {
      bad(`${pad}row without id: ${JSON.stringify(p && p.name)}`);
      continue;
    }
    if (ids.has(p.id)) bad(`duplicate row id: ${p.id} (also at ${ids.get(p.id)})`);
    else ids.set(p.id, depth);

    if (p.name === 'cordis:group') {
      if (!Array.isArray(p.config)) bad(`${pad}group ${p.id} config is not a list`);
      else {
        const realm = Object.keys(p.isolate || {});
        console.log(`  OK   ${pad}${p.id} → cordis:group (${p.config.length} rows, isolate: ${realm.join(',') || 'none'})`);
        walk(p.config, depth + 1);
      }
    } else if (p.name === 'cordis:include') {
      console.log(`  --   ${pad}${p.id} → cordis:include`);
    } else if (RETIRED_ROWS.has(p.name)) {
      bad(`${pad}${p.id} → ${p.name} was removed from DSH (0.3.0-rc.3); remove this row`);
    } else if (!KNOWN.has(p.name)) {
      bad(`${pad}${p.id} → unknown package ${p.name}`);
    } else {
      const flags = [p.disabled !== undefined ? 'disabled-expr' : '', p.config ? 'config' : ''].filter(Boolean);
      console.log(`  OK   ${pad}${p.id} → ${p.name}${flags.length ? ' [' + flags.join(',') + ']' : ''}`);
    }

    // tool-subagent must not carry persona/toolFilter (DSH 0.2.1+ throws).
    if (p.name === '@deepseek-ai/dsh-tool-subagent' && p.config && ('persona' in p.config || 'toolFilter' in p.config)) {
      bad(`${pad}${p.id}: tool-subagent carries persona/toolFilter (throws at mount)`);
    }

    // A preset plugin that provides a service must sit in an isolating group.
    if (SERVICE_ROWS.has(p.name) && depth === 0) {
      bad(`${pad}${p.id}: service provider ${p.name} is not inside an isolate group`);
    }
  }
}

const SERVICE_ROWS = new Set(['@deepseek-ai/dsh-compaction-basic']);

// DSH 0.3.0-rc.3 removed the workflow/ralph engine: these packages no longer
// ship, so a preset that still mounts them fails to resolve the row.
const RETIRED_ROWS = new Set([
  '@deepseek-ai/dsh-workflow-ptc',
  '@deepseek-ai/dsh-tool-workflow',
  '@deepseek-ai/dsh-client-ui-workflow-run',
  '@deepseek-ai/dsh-tool-ralph',
]);
walk(plugins, 0);
console.log(`  --   ${flat} rows total, ${ids.size} distinct ids`);

for (const p of plugins) {
  if (p.name === 'cordis:group' && Array.isArray(p.config)) {
    for (const child of p.config) {
      if (SERVICE_ROWS.has(child.name)) {
        const realm = Object.keys(p.isolate || {});
        if (realm.length === 0) bad(`group ${p.id} hosts service ${child.name} without isolate`);
        else ok(`group ${p.id} isolates ${realm.join(',')} for ${child.name}`);
      }
    }
  }
}

// ── persona ─────────────────────────────────────────────────────────────────

const persona = plugins.find((p) => p.id === 'persona');
if (!persona) bad('no persona row');
else if (persona.config && persona.config.text !== undefined) bad('persona uses removed `text` field');
else if (!persona.config || typeof persona.config.prefix !== 'string') bad('persona.config.prefix missing');
else ok(`persona prefix ${persona.config.prefix.split('\n').length} lines, {{model}} referenced: ${persona.config.prefix.includes('{{model}}')}`);

// ── config keys the mounted schemas require ─────────────────────────────────

// A schema-required key left out fails the whole preset mount with
// `invalid config: $.key missing required value` (observed:
// tool-todo.allowParallelInProgress), and the mode then shows the 加载失败
// badge and cannot open a session.
const REQUIRED_CONFIG = [
  ['tool-todo', 'allowParallelInProgress', 'required with no default; omitting it fails the mount'],
  ['tool-fs-search', 'sampleOverCapGlobResults', 'required with no default; omitting it fails the mount'],
  ['tool-web', 'fetch', 'defaults to true — kept explicit so Study cannot silently lose page reads'],
];
for (const [id, key, why] of REQUIRED_CONFIG) {
  const r = plugins.find((p) => p.id === id);
  if (!r) bad(`row ${id} missing`);
  else if (!r.config || r.config[key] === undefined) bad(`${id}.config.${key} missing — ${why}`);
  else ok(`${id}.config.${key} = ${JSON.stringify(r.config[key])}`);
}

// ── skill roots ─────────────────────────────────────────────────────────────

const sk = plugins.find((p) => p.id === 'skill-filesystem');
const dirs = (sk && sk.config && sk.config.customSkillDirs) || [];
if (!sk) bad('row skill-filesystem missing');
if (dirs.length !== 2) bad(`skill-filesystem expects 2 customSkillDirs, got ${dirs.length}`);
else ok('skill-filesystem: 2 dirs (user $DSH_HOME/skills first, then bundled)');
if (sk && sk.config && sk.config.includeDefaultRoots !== false) bad('includeDefaultRoots should be false');
else ok('includeDefaultRoots = false');

const expr = dirs[1] && dirs[1].__js;
if (!expr) bad('bundled skill dir is not a !!js expression');
else {
  // A throwing !!js in a preset child aborts session creation ("加载失败").
  // It must be an IIFE with try/catch and a fallback root.
  const guarded = /^\(\s*\(\)\s*=>/.test(expr);
  const fallback = expr.includes("return dshHomePath('skills')");
  const catches = (expr.match(/catch/g) || []).length;
  if (!guarded || !fallback || catches < 2) {
    bad(
      `bundled skill dir is not guarded (iife=${guarded} fallback=${fallback} catches=${catches}) — ` +
        'a throwing !!js here aborts every session opened with this preset',
    );
  } else {
    ok(`bundled skill dir is guarded (iife, ${catches} catch blocks, falls back to $DSH_HOME/skills)`);
  }
}

if (expr) {
  console.log('== skill dir expression (runtime evaluation) ==');
  // Evaluate the real expression under every baseUrl shape the Loader can supply.
  const dshHomeRoot = profileDir ? path.dirname(path.dirname(profileDir)) : path.join(root, '..');
  const dshHomePath = (rel) => (rel === undefined ? dshHomeRoot : path.join(dshHomeRoot, rel));
  const fn = new Function('baseUrl', 'dshHomePath', 'process', `return (${expr});`);
  const expectedBundle = path.join(root, 'skills');
  const cases = [
    ['baseUrl = bundle cordis.patch.yml', path.join(root, 'cordis.patch.yml'), expectedBundle],
    ['baseUrl = file:// bundle patch', 'file:///' + path.join(root, 'cordis.patch.yml').replace(/\\/g, '/'), expectedBundle],
    ['baseUrl = undefined (must not throw)', undefined, dshHomePath('skills')],
  ];
  for (const [label, base, expected] of cases) {
    let got;
    try {
      got = fn(base, dshHomePath, process);
    } catch (e) {
      bad(`${label} threw ${e.code || e.name}: ${e.message.split('\n')[0]}`);
      continue;
    }
    if (got === expected) ok(`${label} -> ${got === expectedBundle ? 'bundled skills/' : '$DSH_HOME/skills'}`);
    else bad(`${label} -> ${got} (expected ${expected})`);
  }
}

const skillFile = path.join(root, 'skills', 'craft-anything', 'SKILL.md');
if (fs.existsSync(skillFile)) ok(`bundled skill loadable: ${path.relative(root, skillFile)}`);
else bad(`bundled skill missing: ${skillFile}`);

// ── bundle manifest ─────────────────────────────────────────────────────────

console.log('== bundle files ==');
let pkg;
try {
  pkg = JSON.parse(readText('package.json'));
} catch (e) {
  bad(`package.json does not parse: ${e.message.split('\n')[0]}`);
  finish();
}

if (pkg.name !== 'dsh-craft-anything-mode') bad(`package name ${pkg.name}`);
else ok('package name = dsh-craft-anything-mode (matches skill-dir expression)');

if (!pkg.dsh || !pkg.dsh.bundle || pkg.dsh.bundle.patch !== './cordis.patch.yml') {
  bad('dsh.bundle.patch must be the string ./cordis.patch.yml');
} else ok('dsh.bundle.patch is a string');

if (!pkg.engines || !pkg.engines.dsh) bad('engines.dsh missing — plugin_manager cannot gate the install');
else ok(`engines.dsh = ${pkg.engines.dsh}`);

// `process.getBuiltinModule` appears in the skill-dir expression; it is absent
// below Node 20.16 / 22.3, and would throw at mount. Gate it in the manifest.
const nodeRange = pkg.engines && pkg.engines.node;
if (!nodeRange) bad('engines.node missing — the !!js expressions need process.getBuiltinModule (Node >= 20.16)');
else if (!/^>=?\s*2[02]|^>=?\s*24/.test(nodeRange)) {
  bad(`engines.node = ${nodeRange} looks too low for process.getBuiltinModule`);
} else ok(`engines.node = ${nodeRange}`);

const scripts = pkg.scripts || {};
for (const s of ['validate', 'verify:pack', 'build:tgz']) {
  if (!scripts[s]) bad(`package.json scripts.${s} missing`);
  else ok(`scripts.${s} = ${scripts[s]}`);
}

const files = Array.isArray(pkg.files) ? pkg.files : [];
for (const needed of ['cordis.patch.yml', 'skills', 'LICENSE', 'locale/*.json', 'docs', 'icon.svg']) {
  if (!files.includes(needed)) bad(`package.json files[] does not ship ${needed}`);
  else ok(`files[] ships ${needed}`);
}
if (!pkg.license) bad('package.json license missing');

// Version is published as a GitHub Release tag and baked into the tarball name;
// a CHANGELOG that lags the manifest is what users read first.
if (!/^\d+\.\d+\.\d+$/.test(pkg.version || '')) bad(`package version ${pkg.version} is not plain semver`);
else ok(`version ${pkg.version}`);
if (!exists('CHANGELOG.md')) bad('CHANGELOG.md missing');
else {
  const cl = readText('CHANGELOG.md');
  const latest = /^##\s+(\d+\.\d+\.\d+)/m.exec(cl);
  if (!latest) bad('CHANGELOG.md has no `## <version>` heading');
  else if (latest[1] !== pkg.version) bad(`CHANGELOG latest is ${latest[1]}, package.json is ${pkg.version}`);
  else ok(`CHANGELOG.md latest = ${latest[1]}`);
}

// The hard gates are the v0.2.0 contract of this skill: if the section or one of
// G1..G5 disappears, the preset silently loses its stop conditions.
if (fs.existsSync(skillFile)) {
  const skillText = fs.readFileSync(skillFile, 'utf8');
  if (!/^##\s*0\.1\s+硬门禁/m.test(skillText)) bad('SKILL.md is missing the §0.1 硬门禁 section');
  else {
    const missing = ['G1', 'G2', 'G3', 'G4', 'G5'].filter((g) => !skillText.includes(`**${g}**`));
    if (missing.length) bad(`SKILL.md 硬门禁 is missing gate(s): ${missing.join(', ')}`);
    else ok('SKILL.md 硬门禁 G1–G5 present');
  }
}

if (!exists('.github/workflows/validate.yml')) bad('.github/workflows/validate.yml missing — nothing enforces the checks');
else ok('CI workflow present');

// ── plugin detail surface ───────────────────────────────────────────────────
// Plugin Manager reads meta.title / meta.description from exported locale JSON
// and an icon from exported resources *without* activating the preset. These
// files are the bundle's page in the Plugins panel, so a missing export or a
// malformed detail document ships a broken page rather than failing loudly.

console.log('== plugin detail surface ==');
const exportsMap = pkg.exports || {};
if (!Object.prototype.hasOwnProperty.call(exportsMap, './icon')) bad('package.json exports is missing "./icon"');
else ok('exports exposes ./icon');
if (!Object.prototype.hasOwnProperty.call(exportsMap, './locale/*.json')) {
  bad('package.json exports is missing "./locale/*.json"');
} else ok('exports exposes ./locale/*.json');

for (const lang of ['en', 'zh']) {
  const rel = `locale/${lang}.json`;
  if (!exists(rel)) {
    bad(`missing ${rel}`);
    continue;
  }
  let meta;
  try {
    meta = (JSON.parse(readText(rel)) || {}).meta || {};
  } catch (e) {
    bad(`${rel} does not parse: ${e.message.split('\n')[0]}`);
    continue;
  }
  if (!meta.title || typeof meta.title !== 'string') bad(`${rel}: meta.title missing`);
  else ok(`${rel}: title "${meta.title}"`);
  if (!meta.description || typeof meta.description !== 'string' || meta.description.length < 80) {
    bad(`${rel}: meta.description missing or shorter than 80 chars`);
  } else ok(`${rel}: description ${meta.description.length} chars`);

  if (meta.detail === undefined) continue;
  if (typeof meta.detail !== 'string' || !/\.(md|markdown)$/.test(meta.detail)) {
    bad(`${rel}: meta.detail must be a path ending in .md or .markdown`);
    continue;
  }
  if (!exists(meta.detail)) {
    bad(`${rel}: meta.detail file missing: ${meta.detail}`);
    continue;
  }
  const docPath = path.join(root, meta.detail);
  const lines = readText(meta.detail)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const imageRe = /^!\[[^\]]*\]\(([^)\s]+)\)$/;
  const images = lines.filter((l) => imageRe.test(l));
  if (lines.length !== 1 || images.length !== 1) {
    bad(`${meta.detail}: must be exactly one image line (got ${lines.length} line(s), ${images.length} image(s))`);
    continue;
  }
  const src = imageRe.exec(images[0])[1];
  const imagePath = path.join(path.dirname(docPath), src);
  if (!fs.existsSync(imagePath)) bad(`${meta.detail}: image not found: ${src}`);
  else ok(`${meta.detail}: one image (${src})`);
}

// Icon: Plugin Manager loads it as an image, so it must be self-contained
// geometry under 256 KiB on the 36×36 canvas.
if (!exists('icon.svg')) bad('icon.svg missing');
else {
  const iconBytes = fs.readFileSync(path.join(root, 'icon.svg'));
  const iconText = iconBytes.toString('utf8');
  if (iconBytes.length > 256 * 1024) bad(`icon.svg is ${iconBytes.length} B, over the 256 KiB limit`);
  else ok(`icon.svg ${iconBytes.length} B`);
  if (/<(script|foreignObject|text|image|style)\b/i.test(iconText)) {
    bad('icon.svg carries script/foreignObject/text/image/style — icons must be self-contained geometry');
  } else ok('icon.svg is self-contained geometry');
  if (!/viewBox="0 0 36 36"/.test(iconText)) bad('icon.svg must use width=36 height=36 viewBox="0 0 36 36"');
  else ok('icon.svg uses the 36×36 canvas');
}

// Feature image: 640×300, one screenshot-like illustration per bundle.
if (!exists('docs/preview.svg')) bad('docs/preview.svg missing');
else {
  const preview = readText('docs/preview.svg');
  if (!/width="640"/.test(preview) || !/height="300"/.test(preview) || !/viewBox="0 0 640 300"/.test(preview)) {
    bad('docs/preview.svg must be width=640 height=300 viewBox="0 0 640 300"');
  } else ok('docs/preview.svg is 640×300');
  if (/<(script|foreignObject|text|image|style)\b/i.test(preview)) bad('docs/preview.svg carries disallowed elements');
  else ok('docs/preview.svg is self-contained');
}

if (!exists('LICENSE')) bad('LICENSE missing although package.json declares a license');
else ok('LICENSE present');
if (!exists('README.md')) bad('README.md missing');
else ok('README.md present');

if (fs.existsSync(skillFile)) {
  const md = fs.readFileSync(skillFile, 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(md);
  if (!fm) bad('SKILL.md frontmatter missing');
  else {
    const meta = yaml.parse(fm[1]) || {};
    if (meta.name !== 'craft-anything') bad(`skill name is ${meta.name}`);
    else ok(`skill name = ${meta.name}`);
    if (!meta.description || meta.description.length < 40) bad('skill description too short to trigger reliably');
    else ok(`skill description ${meta.description.length} chars`);
  }
}

finish();

function finish() {
  console.log('');
  if (warn.length) console.log(`${warn.length} warning(s)`);
  if (fail.length) {
    console.log(`RESULT: ${fail.length} problem(s)`);
    for (const f of fail) console.log('  - ' + f);
    process.exit(1);
  }
  console.log('RESULT: all checks passed');
  process.exit(0);
}
