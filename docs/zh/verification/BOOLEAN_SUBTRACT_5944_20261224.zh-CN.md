# Linux Sketch 结合菜单「减去顶层」命令映射回归（#5944）

## 结论

在 `origin/main` `59c464799` 的当前源码上，未能复现「点击「结合 › 减去顶层」却生成 `intersect`」的逻辑映射错误：

- Linux 主机 `linuxCommandMenu` 的 Sketch `图层` 菜单中，五个结合项顺序与命令分别是
  `添加` → `boolean-add`、`联集` → `boolean-union`、`减去顶层` → `boolean-subtract`、
  `交集` → `boolean-intersect`、`差集` → `boolean-exclude`（其后 `合并` → `flatten`）；
  快捷键分别为 `Ctrl+Alt+A/U/S/I/X`。
- `AppMenuBar` 的主机快照行与无桌面桥接时的回退菜单，点击实际渲染的 DOM 行均派发对应命令；
  经 `resolveDesktopEditorCommand` / `dispatchEditorCommand` 后，`boolean-subtract`
  生成 `booleanOperation: "subtract"`、名称为 `形状结合`，子层保持场景自底向上顺序
  `[矢量 3, 矢量 4]`（即使先选中上层），检查器高亮 `减去`，`editor.undoLabel` 为 `减去`，
  编辑菜单撤销标签为 `撤销 减去`。
- 因此本 PR 只新增针对性回归测试固定该完整路径，不修改生产代码；此前 issue 评论中
  「逻辑派发正确、疑似窗口底边滚动/物理点击目标问题」的判断与本次核对一致。

## 改动

- 新增 `frontend/design-client/src/linux-sketch-boolean-menu-5944.test.tsx`（6 项）：
  1. 断言真实 `linuxCommandMenu` Sketch 中文菜单中 `结合` 分组行的标签、命令、快捷键顺序；
  2. 挂载真实 `AppMenuBar` + 主机菜单模型，逐项点击六个结合行并断言派发命令；
  3. 挂载真实 `AppMenuBar` 回退模型（无 `desktop`），逐项点击并断言派发命令；
  4. 参数化覆盖 `联集 / 减去顶层 / 交集 / 差集`：真实两个闭合矢量图层、逆序选择后点击菜单行，
     断言生成操作的 `booleanOperation`、`形状结合` 名称、`[矢量 3, 矢量 4]` 操作数顺序；
     `减去顶层` 额外断言撤销标签 `减去` 与编辑菜单 `撤销 减去`；挂载真实 `Inspector` 断言
     `data-boolean-operation`、`aria-pressed` 与 `减去`/`交集` 标签；最后撤销恢复原文档与选区。
- 验证记录与索引：`docs/verification/BOOLEAN_SUBTRACT_5944_20261224.zh-CN.md`、
  `docs/verification/README.md`。

## 验证（实际命令与结果）

环境：macOS arm64，Node `v26.8.2`，Bun/Vitest `v5.1.2`；工作树基于 `origin/main` `59c464799`，
生产源码未改动。

- 新增回归（未改动生产代码的 main 等价树）：
  `cd frontend/design-client && bun run test --maxWorkers=1 src/linux-sketch-boolean-menu-5944.test.tsx`
  → **1 file passed，6/6 tests passed**（此前 5 项版本也 5/5 通过）。
- 相关客户端回归：
  `cd frontend/design-client && bun run test --maxWorkers=1 src/commands/boolean-command.test.ts src/resource-boolean-selects-3601-3602-3603-3605.test.tsx src/linux-desktop-shell-3399-3430.test.tsx src/app-menu-dropdown-offset-3636-3637.test.tsx src/sketch-ui-handles-parity-4623-4662.test.tsx`
  → **5 files passed，60/60 tests passed**。
- 相关桌面宿主菜单测试：
  `node --test frontend/design-desktop/test/sketch-menubar-1264.test.mjs frontend/design-desktop/test/issue-5359-linux-menu.test.mjs`
  → **6 passed，0 failed**。
- 类型检查：`cd frontend/design-client && bun x tsc --noEmit` → 退出码 0（无输出）。
- 仓库级检查：`node scripts/check-repo-contracts.mjs` → **PASSED（0 violations）**；
  `node scripts/check-ratchets.mjs` → **PASSED（15 ratchets held or fell，行数预算满足）**。
- 补充本地只读 Blink 布局探针（macOS Google Chrome，Playwright + Vite 临时脚本，未提交）：
  1280×800 视口 / DPR 1.5 下真实 `AppMenuBar` + 主机 `linuxCommandMenu`，下拉框
  `max-height` 719px、整行截断；滚动到 `结合 › 减去顶层` 位于可视区底部时点击该行实际派发
  `boolean-subtract`；点击 `结合 › 交集` 派发 `boolean-intersect`；点击行间空隙/底部内边距不派发；
  窗口 resize 重测后 `scrollTop` 与命中行不变。该结果只证明 Chromium Blink 逻辑行命中，
  不是 Linux Electron 物理窗口验收。

## 未验证范围

- 未在真实 Linux Electron 窗口复现截图中的物理鼠标点击 `(145,745)`；本机为 macOS，无法验证
  Linux/GTK 窗口装饰、分数缩放、滚轮平滑滚动惯性或截图与点击坐标偏差是否导致点中下一行
  `结合 › 交集`。没有生产代码映射错误可修，未做猜测性改动。
- 未运行完整 `frontend/design-client` 全量 Vitest、Electron 实窗、GPU/Metal、Rust/WASM；
  未运行 Playwright 实窗基准或桌面全量测试。
