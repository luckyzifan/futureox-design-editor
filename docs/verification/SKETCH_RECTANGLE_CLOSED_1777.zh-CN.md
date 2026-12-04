# Sketch 矩形导出补上闭合标记

2026-12-04，Linux 6.12.115+ x86_64，无 `/dev/dri`。Electron 44.7.0，`--core-cpu-only`，窗口 1280×800，显示 `DISPLAY=:1`。Rust 1.99.1，Bun 1.4.5，Node 22.23.5。父提交 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`。本记录与修复在同一提交。

#1777 的圆角矩形导出没有 `isClosed`。缺省时，按 `sketch::CurveContour` 的规则（缺省即开放）会得到 4 个顶点、3 段，最后一点不连回起点，缺边一侧的两个圆角变直。官方 Sketch 2026.4.1 重存会写成 `isClosed: true`。开放路径必须继续保持开放。

## 基线与候选

同一测试，去掉矩形导出里的 `isClosed: true` 后失败：

`assertion left == right failed`，`left: Null`，`right: true`。位置是 `rectangle_closed_tests.rs` 对 106×109、四角半径 20 的矩形断言 `isClosed == true`。

恢复写入后，同一命令通过：1 passed，0 failed，耗时 0.42s。

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 CARGO_BUILD_JOBS=1 \
  cargo test --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --lib rounded_rectangles_export_a_closed_contour_and_open_paths_stay_open
```

该测试覆盖画框 `Render reference` 内四个矩形（均匀半径 20、直角、四角 8/12/4/16、45% 不透明）、一条 4 点开放链和一条闭合三角路径。矩形导出 `isClosed: true`，CurveContour 读出 4 段并闭合，终点回到起点。开放 `shapePath` 仍是 `isClosed: false`，3 段且不闭合。再导入后圆角矩形半径仍是 `[20, 20, 20, 20]`，开放链是 4 顶点 3 边。CPU `FigmaSoftware` 光栅在 106×109 透明画布上，四角像素 alpha 为 0，左缘、右缘和中心不透明且偏蓝；导入后再渲染与导出前逐字节相同。画框本身不写 `isClosed`。

## Electron 菜单

先用当前源码做 debug 桌面构建（release WASM + debug 原生 sidecar）：

```sh
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 CARGO_BUILD_JOBS=1 \
  node frontend/design-desktop/scripts/build.mjs --debug
node frontend/design-desktop/test/check-sketch-rectangle-closed.mjs
```

`frontend/design-desktop/dist/renderer/kernel/design_kernel_bg.wasm` SHA-256：`aa7b5ce4fd11e337642151b255a894cff0022a4e570558043a5672b24223470a`。该 WASM 生成之后，回归测试源文件只做了 rustfmt，矩形导出语句没有再改。

脚本新建文档，切到 Sketch 布局，用置入菜单放入圆角矩形，把检查器改成 W 106、H 109、圆角 20，再用钢笔提交一条不闭合的 3 点路径，然后从品牌菜单点「导出 Sketch（兼容格式）」。页面错误为空。导出的矩形名为「圆角矩形」，`isClosed: true`，`fixedRadius: 20`，四个 `cornerRadius` 都是 20。开放 `shapePath` 有 3 个点且 `isClosed: false`。

## 未运行

官方 Sketch 2026.4.1（238420）和官方 Figma Desktop 126.12.8 是 macOS 应用，本机没有，记为 NOT_RUN。没有官方桌面帧时间或像素。Linux CPU / SwiftShader / lavapipe 的时间不是官方桌面 FPS。画框背景色是 #1775，本改动没有写画框的 `hasBackgroundColor` 或 `backgroundColor`。
