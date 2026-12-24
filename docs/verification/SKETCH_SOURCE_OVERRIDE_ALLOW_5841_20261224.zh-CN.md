# 组件主源「允许覆盖」清单补全与实时对账修复 #5841

日期：2026-12-24
基线：`origin/main` @ `59c464799624a04f50a2907ec23a6a6cbfdb1644`（隔离 worktree `fix_sketch-make-grid-5840-1224`，第二分支 `fix/sketch-override-settings-5841-1224`）
环境：macOS 15.5 arm64（darwin 24.5.0）· Node v26.8.2 · Bun 1.5.0 · CPU WASM（`test-setup.ts` 打包内核）
参照版本：issue 描述中的桌面版 Sketch 2026.4.2（238559）。**本机未安装 Sketch.app / sketchtool，无法做原生对照**；「Manage Overrides 实时反映子图层」语义按 issue 正文 Wave 23C 实窗复现与 `sketchOverrideProperties` 的设计意图（列表反映主源当前可覆盖属性，用户取消勾选状态保留）推断。

## 修复的缺陷

1. **新建组件主源缺失样式/颜色/可见性覆盖开关**
   - 根因：对 `archived === undefined` 的新建 Symbol Master，`sketch-source-overrides.ts` 的子图层遍历只生成 `stringValue`、`symbolID`、`image` 三类条目，遗漏 `textStyle`、`layerStyle`、`fillColor`/`tintColor` 与 `isVisible`——尽管 `SketchSourceOverrideSettings.tsx` 的字段文案表和 `ComponentPanel.tsx` 的 `!dis.has('textStyle')` 等检查早已建模这些字段。实窗新建 `Bg` 矩形 + `Title` 文本的主源，「允许覆盖」区只渲染 1 项。
   - 修复：遍历按子图层类型补齐——文本层 `stringValue`+`textStyle`；非文本非实例层 `layerStyle`；有填充的层 `fillColor`+`tintColor`；每层 `isVisible`；图像填充 `image`、嵌套实例 `symbolID`、嵌套源递归保持原逻辑。文案表补 `fillColor`（填充颜色/Fill color）与 `tintColor`（色调/Tint）。条目仍受 `componentKey` 地址、`seen` 去重与子树/嵌套深度上限约束。
2. **首次勾选任意开关后列表永久冻结**
   - 根因：首次勾选把当时清单写进静态绑定 `sketchOverrideProperties`；此后 `sketch-source-overrides.ts` 永远走 `archived !== undefined` 分支，不再与主源当前子节点对账，新增子层（如 `Subtitle`）永不出现。
   - 修复：archived 分支现在与 `freshOverrideEntries`（当前主源）合并对账——已存档条目的 `canOverride` 原样保留（取消勾选不丢）、路径已不存在的条目剔除（行渲染本就不显示死路径，绑定不再累积陈旧条目）、**归档清单从未覆盖过的子图层**的整组条目按当前遍历追加（`canOverride: true`）；归档清单已覆盖的子图层不静默扩字段，避免悄悄改写作者手写/插件写入的部分绑定。合并保留解码数组中的重复条目（插件 API 依赖 `matching.length !== 1` 判歧义，不可去重）。合并结果受 10000 条上限约束。

## 改动文件

- `frontend/design-client/src/sketch-source-overrides.ts`（`freshOverrideEntries` 抽取 + 字段补齐 + archived 合并对账）
- `frontend/design-client/src/SketchSourceOverrideSettings.tsx`（文案表补 fillColor/tintColor）
- 新增测试 `frontend/design-client/src/issue-5841-source-overrides.test.tsx`（3 用例）

## 新增测试（main 失败 → 改后通过，均已先在未改动 main 上确认失败）

- `#5841 a fresh symbol master exposes style/color/visibility override switches`：`Bg` 矩形 + `Title` 文本新建主源，断言清单含 Title `stringValue`（首位，固定既有 #2729 契约）+`textStyle`、`Bg` `layerStyle`、两层 `fillColor`/`tintColor`/`isVisible` 且全部默认启用。main 上失败（只有 Title stringValue）。
- `#5841 the settings panel renders the fresh style/color/visibility switches`：挂载真实 `SketchSourceOverrideSettings`，断言「Title · 文字样式」「Bg · 图层样式」「Bg · 可见性」等行渲染。main 上失败。
- `#5841 children added after the first toggle appear while unchecked choices stay sticky`：经真实面板点击取消勾选「Title · 文字内容」（写入绑定），随后在主源内新增 `Subtitle` 文本子层并重挂面板——断言 Subtitle 行出现且其 stringValue/textStyle/isVisible 均启用、Title 文字内容保持未勾选。main 上失败（Subtitle 永不出现）。

## 已运行的验证

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 新增 #5841 测试 | `bun run test --maxWorkers=1 src/issue-5841-source-overrides.test.tsx` | 3 tests 通过（改动前同文件 3 tests 全部失败） |
| 覆盖/组件相关回归 | `src/components.test.ts`（29）+ `src/r5-sketch-overrides-container-4567-4571.test.ts`（4）+ `src/component-override-fields.test.ts`（8）；`src/plugins/rich-host/sketch-source-override-4641.test.ts`（6）；`src/issue-5151-sketch-hierarchy-transform-overrides.test.tsx` + `src/issue-5156-asset-preview.test.ts`（21）；`src/sketch-image-override-3431.test.tsx` + `src/sketch-rich-text-override-3788.test.ts` | 全部通过，失败集合较 main 基线无扩大 |
| 桌面宿主全套（含 `sketch-inspector-2354.mjs` 的 sketchOverrideProperties 合约） | `(cd frontend/design-desktop && bun run build:host && node --test test/*.test.mjs)` | 1619 tests：1590 通过 / 10 失败 / 17 跳过；main 同基线 1592/9/16，失败集合同为 live Rust design-agent 用例（进程超时类，与本改动无关）；`sketch-inspector-2354` 在两侧全套运行中均通过 |
| 类型检查 | `(cd frontend/design-client && bun x tsc --noEmit)` | 0 错误 |
| 仓库级 | `node scripts/check-repo-contracts.mjs`（PASSED）、`node scripts/check-ratchets.mjs`（held or fell）、`node --test scripts/*.test.mjs`（45/45） | 全部通过 |

## 未验证范围

- **未在 macOS 实窗 Electron 中验证**：本任务在隔离 worktree 内完成，未运行整窗 Electron；「新建组件 → 勾选 → 新增子层 → 重选」的完整 UI 流程由真实面板组件 + 真实文档编辑路径覆盖，未含窗口级交互。
- **未与桌面版 Sketch 2026.4.2 对照**：本机无 Sketch.app；「可见性开关」「填充颜色/色调拆分为两行」的具体呈现按 issue 根因描述与现有消费方（`ComponentPanel` 要求 fillColor 与 tintColor 同时未禁用、`SelectionColorsPanel` 任一禁用即锁色）推断。
- 归档清单中「已被归档覆盖的子图层不补新字段」是在「不静默改写作者绑定」与「完全实时」之间取的保守语义；issue 的两个复现场景（新建主源全量、新增子层出现）均已覆盖，历史部分绑定是否应扩字段无原生参照。
