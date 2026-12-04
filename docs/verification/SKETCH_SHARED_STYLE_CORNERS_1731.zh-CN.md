# 2026-12-04 共享图层样式的角

[Issue #1731](https://github.com/luckyzifan/futureox-design-editor/issues/1731)。基线 `fe0f327903caeae7a2349ec16044242436a3ac57`。本机 Linux x86_64，Rust 1.99.1，Node 22.23.5。官方 Sketch 2026.4.1 桌面 **NOT_RUN**。没有测量官方桌面的帧率或像素。

共享图层样式现在保存四角半径、一个角型和光滑度，以及 Sketch 的 `skipCorners`。勾选「在样式中包含角」时，应用和解析会把这份记录写到图层上。取消勾选时记录仍留在样式里，图层自己的角不变。`.sketch` 导出两种状态都写出 `value.corners` 和 `value.skipCorners`。

## 内核

```sh
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test sketch_shared_resources --test sketch_shared_styles
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib shared_style
```

`shared_style_corners_keep_their_record_when_included_or_skipped` 通过。导入 `radii [8,12,16,20]`、`style 1`、`smoothing 0.7` 后，样式保存该记录。目标图层原为斜角 28。`skipCorners` 为真时 `resolve` 后仍是斜角 28，导出的样式仍是 `[8,12,16,20]`、`style 1`、`smoothing 0.7`、`skipCorners true`。为假时图层变为 `[8,12,16,20]`、光滑度 0.7，导出 `skipCorners false`，矩形点半径与样式半径一致。角型改为斜角后导出 `style 2`、半径 `[28]`，再导入为四个 28 的斜角。

同一次还通过了 `sketch_shared_resources` 的其余 4 项、`sketch_shared_styles` 的 4 项，以及库内 `shared_styles_round_trip_with_document_container` 和 `shared_style_borders_and_shadows_round_trip`。

## 编辑器与导出

开发用 WASM 由当前源码 `python3 design-studio/scripts/build-web.py --profile dev` 生成，未做 wasm-opt。剥离名称后约 58,169,602 字节。该产物不进入提交。

```sh
cd frontend/design-client
bun run test src/sketch-shared-style-corners.test.tsx src/sketch-shared-style.test.ts src/shared-style-parts.test.ts src/chrome-acceptance.test.tsx
bun x tsc --noEmit
```

上述四份 Vitest 共 14 项通过。新增用例在检查器里取消再勾选「在样式中包含角」后，半径 `[8,12,16,20]` 和光滑度 0.7 仍在；应用后目标得到这组圆角；另一图层在排除角时保持斜角 28。同一文档经当前 WASM 导出再导入，样式仍是 `skipCorners true` 和上述圆角，两个图层的角也保持各自结果。`tsc --noEmit` 通过。

Chrome 无头打开 `vite`（127.0.0.1:1430）。网页入口本身要求 Electron；这次注入了只返回成功的 `coreDesktop` 桩，才能挂上本编辑器。在 Sketch 界面画出矩形，设为平滑、半径 16，创建样式「卡片圆角」。资源视图的样式编辑器显示「在样式中包含角」、四角 16 和光滑度 60%。取消勾选后四角和光滑度仍在。再把角型改为「成角度的」，四角 16 仍在，光滑度输入退出。这不是官方 Sketch 窗口，也不是像素对照。

## 未跑

官方 Sketch 桌面、Electron 打包、GPU 像素和 G2/G5 运动门槛均为 **NOT_RUN**。本轮不改变渲染预算或默认实验开关。
