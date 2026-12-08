# 变更日志

本文件记录本预设的行为变更。版本号遵循 semver：`preset` 的行为约定变更是 `minor`，纯文档/注释/校验脚本变更是 `patch`。

## 0.2.0 — 2026-12-08

### 新增

- **硬门禁（G1–G5）**：技能里新增 `§0.1`，把"模式已定 / 规格先行 / 证据可追 / 净室不越界 / 检查可复现"写成停机条件，并规定违规后的处置（作废该轮、如实告知，不许悄悄补记录洗掉）。
- `tools/verify-pack.cjs` + `npm run verify:pack`：打包后断言 tgz 里该有的运行文件都在、不该有的（`node_modules/`、`.git/`、`dist/`）都不在。
- `.github/workflows/validate.yml`：push / PR 自动跑 `validate` 与 `verify:pack`。
- `engines.node: ">=20.16"`：两条 `!!js` 用到 `process.getBuiltinModule`，低于该版本会直接抛错。
- `npm run build:tgz`：产出 `dist/dsh-craft-anything-mode-<version>.tgz`。

### 变更

- 版本号 `0.1.0` → `0.2.0`。
- README 重写安装段：本地目录、Release 里的 tgz、link 三种装法；补卸载与校验说明。

### 未变

- `cordis.patch.yml` 的 preset 声明与插件行未改（人设、工具集、技能根解析保持 0.1.0 的行为）。
- 技能里的观测矩阵、证据格式、检查协议、收敛条件未改。

## 0.1.0 — 2026-12-07

首个版本：`preset-craft` 声明行 + `skills/craft-anything` 操作手册 + 离线校验脚本。
