const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');

// Asserts what `npm pack` would actually put in the tarball, before a release.
// Runs offline: `npm pack --dry-run` reads package.json's `files` and walks the
// tree; it never contacts a registry.
//
// Two deliberate choices keep this runnable in restricted environments:
//   · npm's cache is redirected to the OS temp dir, so a sandbox that denies
//     %LOCALAPPDATA%\npm-cache does not break the run;
//   · npm's JSON is captured through a shell redirect to a file rather than a
//     piped stdio channel, because piped child stdio is refused by the Windows
//     DSH sandbox (spawn ... EPERM).

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// Runtime files a profile needs to mount the preset, plus the display surface
// Plugin Manager reads without activating it.
const REQUIRED = [
  'package.json',
  'cordis.patch.yml',
  'skills/craft-anything/SKILL.md',
  'locale/en.json',
  'locale/zh.json',
  'icon.svg',
  'docs/DETAIL.md',
  'docs/DETAIL.zh.md',
  'docs/preview.svg',
];
const REQUIRED_ANY = ['README.md', 'LICENSE', 'CHANGELOG.md'];

// Things that must never ride along: local installs, VCS metadata, build output.
const FORBIDDEN_PREFIXES = ['node_modules/', '.git/', 'dist/', '.build/', '.tmp/', '.npm-cache/'];

const q = (s) => (s.includes(' ') ? `"${s}"` : s);

function npmPack() {
  const cacheDir = path.join(os.tmpdir(), 'dsh-craft-anything-npm-cache');
  const outFile = path.join(os.tmpdir(), `dsh-craft-pack-${process.pid}.json`);
  const bin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const args = ['pack', '--dry-run', '--json', '--cache', cacheDir, '--no-audit', '--no-fund'].map(q);
  const cmd = `${bin} ${args.join(' ')} > ${q(outFile)}`;

  try {
    execSync(cmd, { cwd: root, stdio: 'inherit' });
  } catch (e) {
    console.error('FAIL  `npm pack --dry-run --json` did not run' + (e.status ? ` (exit ${e.status})` : '') + '.');
    console.error('      Needs npm on PATH; run `npm install` first.');
    process.exit(2);
  }

  let out = '';
  try {
    out = fs.readFileSync(outFile, 'utf8');
  } catch {
    console.error(`FAIL  npm produced no JSON at ${outFile}`);
    process.exit(2);
  } finally {
    try {
      fs.unlinkSync(outFile);
    } catch {
      /* temp file: not worth failing the check */
    }
  }

  const start = out.indexOf('[');
  if (start < 0) {
    console.error('FAIL  npm did not return JSON. Raw output follows:\n' + out.slice(0, 400));
    process.exit(2);
  }
  return JSON.parse(out.slice(start))[0];
}

const info = npmPack();
const files = info.files.map((f) => f.path.replace(/\\/g, '/'));
const fail = [];
const ok = (m) => console.log('  OK   ' + m);
const bad = (m) => {
  fail.push(m);
  console.log('  FAIL ' + m);
};

console.log(`== pack: ${info.name}@${info.version} ==`);
console.log(
  `  --   ${files.length} file(s), ${(info.size / 1024).toFixed(1)} KiB packed, ${(info.unpackedSize / 1024).toFixed(1)} KiB unpacked`,
);

if (info.name !== pkg.name) bad(`packed name ${info.name} != package.json name ${pkg.name}`);
if (info.version !== pkg.version) bad(`packed version ${info.version} != package.json version ${pkg.version}`);

for (const required of REQUIRED) {
  if (!files.includes(required)) bad(`missing from tarball: ${required}`);
  else ok(`has ${required}`);
}
for (const f of REQUIRED_ANY) {
  if (!files.includes(f)) bad(`missing from tarball: ${f}`);
  else ok(`has ${f}`);
}

const stray = files.filter((f) => FORBIDDEN_PREFIXES.some((p) => f.startsWith(p)));
if (stray.length) bad(`tarball carries build/local paths: ${stray.slice(0, 5).join(', ')}`);
else ok(`no ${FORBIDDEN_PREFIXES.join(' / ')} entries`);

// Every top-level .js is runtime code. A module left out of `files[]` ships a
// package whose index.js cannot resolve its own imports — the plugin then fails
// to load with ERR_MODULE_NOT_FOUND, and nothing in validate would notice.
// (实测：boundary.js 加进代码却忘了加进 files[]，装上直接挂不了。)
const rootModules = fs.readdirSync(root).filter((f) => f.endsWith('.js'))
for (const mod of rootModules) {
  if (!files.includes(mod)) bad(`root module not packed: ${mod} — add it to package.json files[]`);
}
if (rootModules.length > 0) ok(`all ${rootModules.length} root module(s) are packed`);

// Every bundled skill must ship: a SKILL.md left out of `files` would give the
// preset an empty catalog with no error.
const skillDir = path.join(root, 'skills');
if (fs.existsSync(skillDir)) {
  const bundled = fs
    .readdirSync(skillDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `skills/${d.name}/SKILL.md`);
  for (const skill of bundled) {
    if (!files.includes(skill)) bad(`bundled skill not packed: ${skill}`);
    else ok(`ships ${skill}`);
  }
}

console.log('');
if (fail.length) {
  console.log(`RESULT: ${fail.length} problem(s)`);
  for (const f of fail) console.log('  - ' + f);
  process.exit(1);
}
console.log('RESULT: tarball contents look right');
