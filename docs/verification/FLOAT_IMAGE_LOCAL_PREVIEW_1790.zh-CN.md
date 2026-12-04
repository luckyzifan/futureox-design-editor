# 2026-12-04 浮点图片预算下的可见局部预览

基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`。仓库里没有 issue #1790 所述 239,179,555 字节的 `test.sketch`，也没有对应截图。本轮用显示瓦片上的浮点图片准入复现同一失败：宿主预算不提高，整张浮点图片放不进剩余预算时，画布不再为了这张图片走整图上传。

## 改动

- 可编辑显示（`present` 且不是 readback/export）在剩余预算不够整张浮点图片时，只上传当前节点的精确可见纹素窗口。窗口证明失败时仍走原来的整图准入。
- 读回和导出不进入这条压力窗口，宿主预算数值不变。
- 阴影融合采样和宽图高斯如果整图超限，退回普通绘制，让同一条窗口路径处理。
- 浮点图片预算错误不再销毁当前 WebGPU 设备。视口已有覆盖时保留画面，状态为「GPU 浮点图片内存预算超限，已保留可用预览」。这与 #1791 的表面内存预算（低清预览停住）不是同一条错误。

## 实测

平台：Linux x86_64，云端虚拟机，无 `/dev/dri`。默认 Vitest 安装脚本要读取 `public/kernel/design_kernel_bg.wasm`，这次检出没有这份预构建内核，所以这两项测试用空的 setupFiles 运行：

`vitest run src/kernel/gpu/float-image-pressure-window.test.ts src/kernel/navigation-coverage.test.ts`

结果：2 个文件、30 条测试通过。其中显示瓦片把 1024×1024 的浮点图片收成 256×256 窗口，`frameBudget` 仍为 64 MiB，并且留下 64×64 阴影中间图的余量；readback 不窗口；放得下的图片仍不窗口。

## 未运行

- 官方 macOS、Apple M2、Metal、硬件 WebGPU、Electron 44.7.0 实窗：NOT_RUN。本机没有 GPU 设备，检出里也没有预构建的 WASM/Electron。
- 官方 Figma Desktop 与 Sketch 2026.4.1：NOT_RUN。
- 原始三页 `test.sketch` 的画布拖放、撤销和切页：NOT_RUN。可见局部、预算和预览回退由上面的瓦片准入测试覆盖，不是那份未上传文件的像素对照。
