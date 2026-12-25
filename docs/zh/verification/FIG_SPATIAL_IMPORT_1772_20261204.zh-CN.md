# 2026-12-04 FIG 透视与 3D 变换导入

基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`。本机 Linux x86_64，没有 `/dev/dri`。官方 Figma Desktop 与 Sketch 2026.4.1 未安装，这两项对照为 NOT_RUN。没有引用官方桌面帧时间或像素。

合成文件使用 `testing/fixtures/design/figma-materials-native-2026-10-08.fig` 里的 kiwi schema。父画框 `scene3d` 写 Perspective 720，子矩形 `transform3d` 写 FIXED_ORDER、深度 42，以及 14°、29°、8° 的 f32 弧度。这不是 issue 作者的 Orbit 原件。

导入前，这些字段被解码后丢弃，检查器没有透视和 3D 行，另存的 FD 也没有 `spatial`。导入后父层透视距离为 720，子层旋转为 14/29/8、深度 42、背面可见、原点居中。把深度改成 48 再撤销，回到 42。FREEFORM 的 `matrix3d` 会在兼容提示里点名字段，不会静默变成可编辑姿态。

Electron 44.7.0 用 `--core-cpu-only` 打开同一份合成 FIG。画布上的蓝色矩形是倾斜的。检查器透视距离为 720，3D 变换为 X 14.00、Y 29.00、Z 8.00、深度 42，显示背面已勾选。这次使用的是 dev WASM 和 debug `design-prepare`，不是 release，也不是官方桌面 GPU。

从 FD 再导出可编辑 3D FIG 的既有拦截没有改。
