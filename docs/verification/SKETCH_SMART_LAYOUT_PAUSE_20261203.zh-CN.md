# Sketch 2025.1.3 的暂停智能布局

在 macOS 26.3 arm64 上，用独立配置目录启动 Sketch 2025.1.3（203472）。A、B 两份临时文档各有一个从上往下排列的 Smart Layout 编组。编组含位图和文字。初始位图高 80，文字顶边 Y 为 104，组高 128。样本由仓库固定的 Sketch 官方 123/groups 结构和 canvas-spatial-blur 位图生成。通过系统无障碍接口选中位图，实际编辑 Sketch 检查器的高度，保存后读取当前页面的 frame。Sketch 将暂停命令列在「排列 → 智能布局（旧版）」下。[官方说明](https://www.sketch.com/docs/designing/smart-layout/)

| 原生操作 | 位图高 | 文字 Y | 组高 |
| --- | ---: | ---: | ---: |
| 开启布局，位图由 80 改为 60 | 60 | 84 | 108 |
| A 暂停后同样编辑 | 60 | 104 | 128 |
| A 暂停时切到 B，在 B 同样编辑 | 60 | 84 | 108 |
| 回 A，撤销 | 80 | 104 | 128 |
| 重做，然后恢复布局 | 60 | 104 | 128 |
| 恢复后由 60 改为 50 | 50 | 94 | 118 |
| 在暂停时保存、关闭，再打开同一路径并由 60 改为 50 | 50 | 94 | 118 |

切至 B 后其菜单未勾选，回到仍打开的 A 后勾选继续生效。关闭后再打开 A，勾选清除。暂停编辑后的 A 与其编辑前快照相比，归档 JSON 只有位图高度改变，Smart Layout 的 axis、layoutAnchor 及尺寸限制均保留。

## 编辑器实现和回归

暂停状态由当前打开的文档持有。一次暂停编辑仍经 Rust 执行组件、约束、文字测量、现代 Stack 和网格布局。该次求解跳过旧版 Smart Layout 的自动排列，随后用已提交的子层几何更新布局所依据的尺寸和间距。撤销、重做及 FD 保存包含该次编辑的几何和间距。Sketch 导出继续保存原生布局设置以及实际图层框。切换标签、真正关闭再打开、切页、拖动中取消及提交由回归用例区分。回归会将 FD 和 Sketch 输出写至独立临时文件，再读取为新的编辑器会话。有原生 Sketch 时，另用 sketchtool 打开和另存 Futureox 的暂停编辑输出，核对图像高 60、文字框的 Y=104 和高 24，以及组高 128。

这个样本还覆盖了未改动文字的排版占位。Sketch 原件为文字留出 24 点，当前字体回退测量为 41 点。基线在缩短兄弟位图后得到正确的 Y=84，却将组高算为 125，原生结果为 108。Rust 仅在 Hug 轴、同一归档文字和匹配的原生文字签名下复用对应排版占位，并检查固定轴的尺寸。字体标识、字号、文字样式、文本游程或字符串发生变化时，用例要求使用新的测量值。本次测量范围为组的尺寸和间距。[旧版 AttributedString 与字体源记录](https://github.com/luckyzifan/futureox-design-editor/issues/411)

可从仓库根目录重建 WASM 并复跑以下用例。

```sh
CARGO_BUILD_JOBS=2 python3 design-studio/scripts/build-web.py --profile desktop-dev
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test --maxWorkers=2 \
  src/sketch-smart-layout-pause.test.ts src/sketch-smart-layout-reflow.test.ts \
  src/sketch-smart-layout-readback.test.tsx src/sketch-smart-layout-dialog.test.tsx \
  src/sketch-legacy-menu.test.ts src/workspace-session.test.ts
node --test frontend/design-desktop/test/sketch-menubar-1264.test.mjs
```

使用已构建的桌面运行环境时，`node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-sketch-layout-selection.mjs` 通过 Electron 的排列菜单切换暂停，修改图层宽度并在检查器对照兄弟图层的位置。
