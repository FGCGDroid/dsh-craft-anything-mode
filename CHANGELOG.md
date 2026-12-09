# 变更日志

本文件记录本预设的行为变更。版本号遵循 semver：`preset` 的行为约定变更是 `minor`，纯文档/注释/校验脚本变更是 `patch`。

## 0.3.3 — 2026-12-09

### 文档

- 新增 `docs/demo.gif`（20 帧 / 约 320 KB）：把一轮完整闭环画成终端日志——输入目标、
  Study 产出 capture/ 与 evidence.jsonl、写 spec.md、Build、三轮 Check 把 high/medium 清零，
  最后落到收敛柱状图。旁注标明「示意动画 · 非录屏」。
- README 顶部换成这张操作演示；`docs/preview.svg` 保留给插件详情页。
- 新增 **贡献者** 与 **Star 趋势** 两节：contrib.rocks 头像墙 + 贡献入口，
  star-history 图表带明暗主题两套（`<picture>`）。
- 收敛柱状示意由 4 轮改为 3 轮（0.82 / 0.94 / 0.99），与 GIF 里的数字一致。
## 0.3.2 — 2026-12-09

### 文档

- README 加「特色」层：把它和普通 AI 仿写的差别做成 −/+ 对照表，净室/深层做能力矩阵，
  收敛过程用柱状示意，证据与检查各给一段真实格式的 JSON，末尾补「它不是什么」边界。
- 闭环图改成 Mermaid（GitHub 原生渲染、跟随明暗主题），不再依赖额外 SVG 资产。

## 0.3.1 — 2026-12-09

### 文档

- README 重排：居中标题与图标、徽章行、功能图、四步闭环与硬门禁表、折叠式安装说明、统一小节层级与留白。内容与 0.3.0 一致，只有版式与措辞调整。
- 安装段不再写死 tgz 文件名，改为「Releases 上最新的 `dsh-craft-anything-mode-*.tgz`」，避免每次发版都要改 README。

## 0.3.0 — 2026-12-09

### 新增

- **插件详情页**：`locale/en.json`、`locale/zh.json` 提供 `meta.title` / `meta.description` / `meta.detail`；`docs/DETAIL.md`、`docs/DETAIL.zh.md` 各挂一张 640×300 功能图 `docs/preview.svg`；`icon.svg` 是 36×36 的自包含图标。Plugin Manager 不激活预设也能读出这些元信息。
- `package.json` 补 `exports`（`./locale/*.json`、`./icon`、`./package.json`），否则详情页与图标读不到。
- `npm run ci`：一条命令跑 `validate` + `verify:pack`。

### 变更

- `engines.dsh` 从开口的 `>=0.2.2-rc.5` 收紧为 `>=0.2.2-rc.5 <0.3.0-0`：DSH 0.3 的破坏性变更不会静默装上。
- 版本号 `0.2.0` → `0.3.0`。
- `tools/validate.cjs` 新增详情面校验：exports 子路径、locale 元信息、`meta.detail` 指向的文档必须是「恰好一行图」、图标与预览图的尺寸与自包含性。
- `tools/verify-pack.cjs` 的必需文件清单补上 locale / docs / icon。
- README 补详情页说明。

### 未变

- `cordis.patch.yml` 的 preset 声明与插件行未改。
- 技能里的硬门禁 G1–G5、观测矩阵、证据格式、检查协议未改。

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
