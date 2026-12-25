# Dev Mode 跨平台代码生成补齐（#5967）· 2026-12-24

**结论**　基于 `origin/main` `59c464799624a04f50a2907ec23a6a6cbfdb1644` 的隔离分支 `fix/dev-codegen-crossplatform-5967-1224`，补齐 `generateDevCode()` 在 Tailwind / React-Tailwind、SwiftUI 与 Jetpack Compose 上的富文本分段、多填充叠加、虚线/分边描边、排版/混合属性及嵌套缩进缺口；CSS/SCSS 仍复用原有 HTML/CSS 导出路径并加回归断言固定。全部验证为定向 Vitest、`tsc --noEmit`、仓库契约与 ratchet；未用 Xcode / Android SDK 编译生成片段，未做真实 Electron/GPU 验收。

## 改动范围

- [`frontend/design-client/src/dev-codegen-text.ts`](../../frontend/design-client/src/dev-codegen-text.ts)：新增有界（≤128）的 `textRuns` 分段解析（与 HTML/CSS 导出相同的区间切分与覆盖合并语义）、严格安全颜色判断与 `textCase` 字面量转换辅助。
- [`frontend/design-client/src/dev-codegen.ts`](../../frontend/design-client/src/dev-codegen.ts)：
  - **Tailwind / React-Tailwind**：文本节点按分段输出 `<span>`（安全链接用 `<a>`），带颜色、字号、字重、斜体/显式 `not-italic`、下划线/删除线、字距、行高、字体族与 `textCase` 的 Tailwind 工具类或 arbitrary 类；文本内容与属性继续转义；节点级装饰只取图层样式，避免把分段装饰扩散到整段文本。
  - **SwiftUI**：多填充按模型底→顶层顺序生成分层 `ZStack`/`.background`；`textRuns` 生成带括号的 `Text(...) + Text(...)` 拼接并保留颜色/字重/斜体/装饰/字距/字体/字号/分段大小写，外层 `lineSpacing`、`multilineTextAlignment`、`textCase`、`lineLimit` 作用于完整拼接结果；`lineHeightPixels` → `.lineSpacing`；`textCase` upper/lower → `.textCase(...)`，其余无直接映射时输出注释；虚线统一描边用 `StrokeStyle(lineWidth:, dash: [...])`，`sideWeights` 非均匀时按 top/right/bottom/left 输出带 `StrokeStyle` 的 `Path` 边线 overlay（直线边近似，圆角不逐角贴合）；`justify: 'space-between'` 在 HStack/VStack 子项间插入 `Spacer()`；保留既有阴影、内阴影注释、混合模式。
  - **Jetpack Compose**：多填充按底→顶层顺序链式 `.background(...)`；`textRuns` 生成 `buildAnnotatedString { withStyle(SpanStyle(...)) { append(...) } }`（颜色、字重、斜体/`FontStyle.Normal`、下划线/删除线组合、字号、字距、基线偏移）；`truncation: 'ending'` 输出 `overflow = TextOverflow.Ellipsis` 与 `maxLines`；`textCase` upper/lower 在字符串上生成 `.uppercase()`/`.lowercase()`，title/smallCaps 有明确注释与近似；虚线统一描边用 `drawBehind` + `drawOutline` + `Stroke(pathEffect = PathEffect.dashPathEffect(...))`，`sideWeights` 输出 `drawBehind` 四边 `drawLine`（各边宽度与虚线 `PathEffect`）；`blend` 输出 `.graphicsLayer(blendMode = BlendMode.Multiply)` 等映射；`inner-shadow` 输出明确注释；`indentLines` 展开多行块，修复嵌套子节点第 2..N 行退回 0 列的问题。
- [`frontend/design-client/src/dev-codegen-crossplatform-5967.test.ts`](../../frontend/design-client/src/dev-codegen-crossplatform-5967.test.ts)：新增 6 项跨平台回归，覆盖 `HeroCard`（实色+径向多填充、虚线+`sideWeights`、阴影+内阴影、multiply、纵向 space-between/align center/gap/padding）与 `Title`（Inter 字体、字重、斜体、下划线、26px 行高、1.5 字距、居中、upper、ending+maxLines、`textRuns`）；同时断言 Tailwind/React-Tailwind span 与转义、SwiftUI 图层顺序/Text 拼接/StrokeStyle/Spacer、Compose 图层/AnnotatedString/Ellipsis/PathEffect/BlendMode/内阴影注释/嵌套缩进，以及 CSS/SCSS 的 run 类、分层背景、混合模式与排版保持。

## 实际验证（macOS arm64，worktree 分支）

- 基线（未改动的 `origin/main` 代码）：`bun run test --maxWorkers=1 src/dev-codegen.test.ts` → **8/8 passed**；新增 `src/dev-codegen-crossplatform-5967.test.ts` → **6/6 failed**（复现 issue 列出的缺口）。
- 改动后定向：`bun run test --maxWorkers=1 src/dev-codegen-crossplatform-5967.test.ts src/dev-codegen.test.ts src/DevInspector.codegen.test.tsx` → **3 files / 15 tests passed**。
- 相关既有回归：`bun run test --maxWorkers=1 src/dev-codegen-crossplatform-5967.test.ts src/dev-codegen.test.ts src/DevInspector.codegen.test.tsx src/wave4c-5122-5123-5124.test.tsx src/automation/export-immutable-layout.test.ts src/automation/html-export-vector-bounds-3010.test.ts src/dev-css-variable-code-syntax-5624.test.ts src/dev-css-numeric-code-syntax-5633.test.ts` → **8 files / 54 tests passed**。
- 既有无关失败（基线与改动后相同）：`src/parity-proto-dev-multiedit-type-workspace-2115-2117.test.tsx` 的 `#2117 ... AVIF` 用例在未改动 main 上同样失败（`layerExportFormatOptions(false, 'png')` 不含 `avif`），与本改动无关，未修复。
- `cd frontend/design-client && bun x tsc --noEmit` → **通过**（无输出）。
- `node scripts/check-repo-contracts.mjs` → **通过**（0 violations）。
- `node scripts/check-ratchets.mjs` → **通过**（15 ratchets held or fell，文件行数预算满足；`dev-codegen.ts` 1786 行，新增辅助/测试文件均远低于 3000 行）。
- `git diff --check` → 通过。

## 未验证范围

- 未用 Xcode/Swift 编译器或 Android/Kotlin/Compose 编译器实际编译生成代码；生成语法按 SwiftUI/Compose API 惯例构造，仅做 Vitest 文本断言。
- 未做真实 Electron 窗口、GPU、浏览器渲染或像素比对；CSS/SCSS 只验证生成文本与既有导出保持一致。
- 分边描边在 SwiftUI/Compose 中是无圆角贴合的直线/四边绘制近似，已在生成注释中说明；未在真实平台核对圆角与抗锯齿细节。
- 未运行完整前端测试套件、Electron/桌面测试或其它平台验收。
