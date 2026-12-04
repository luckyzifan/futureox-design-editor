# 孤立整屏拖拽的即时缓存预览

日期：2026-12-04。基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`（`main`，#1769）。本轮只改实时拖拽的呈现，不改静止帧光栅。

## 读过的资料

- Donner SVG，[Composited Rendering](https://jwmcglynn.github.io/donner/md_docs_2design__docs_20025-composited__rendering.html)（2026-04-13）：拖拽时被提升的图层不重栅格，只改合成变换。
- Chromium，[GPU Accelerated Compositing in Chrome](https://www.chromium.org/developers/design-documents/gpu-accelerated-compositing-in-chrome/)：先绘制图层位图，再由合成器套变换；变换本身不要求重绘该图层。
- Chromium，[How cc Works](https://chromium.googlesource.com/chromium/src/+/main/docs/how_cc_works.md)：合成器可以在不重新光栅图层内容的情况下更新变换。
- Qt 6，[QGraphicsItem::CacheMode](https://doc.qt.io/qt-6/qgraphicsitem.html#CacheMode-enum)：`DeviceCoordinateCache` 用于可移动但不旋转/缩放的项；变换后再重栅格。运动帧这里是瞬时放置，安静窗口和松手仍走精确光栅。

## 改动

孤立、已覆盖整个显示的原生捕获，在纯平移时立刻用 GPU 合成平移缓存纹理，包括上一帧精确光栅还在进行时。旋转/缩放本来就有这条重投影，但要等姿态队列轮到该采样。现在指针消息到达就呈现。64 ms 安静窗口和松手仍编译精确姿态。静止帧不带 `affinePreview`。

不进入这条路径的情况：尺寸编辑、裁剪画板相位回放、页面网格、背景滤镜，以及使用瞬时显示滤镜的场景。

## 验证

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| `bun run test -- src/kernel/motion-affine-preview.test.ts src/kernel/gpu/resident-affine-pose.test.ts` | 11 通过 | 准入与屏幕空间平移仿射 |
| `bun run test -- src/kernel/render-worker-image-hydration.test.ts -t "isolated full-viewport translation"` | 通过 | 真实 WASM 内核 + 生产 worker。平移采样 `compileMs == 0`，该步不再 `render`；松手后的终态仍编译出新矩阵 |
| 同文件 `compiles the latest absolute pose`、`acknowledged bitmap edit` | 通过 | 旋转队列与位图提交未改道 |
| Linux Chrome + SwiftShader，CPU 策略，画布拖拽 | 见下 | 不是 WebGPU 像素，也不是官方桌面帧时间 |
| SwiftShader WebGPU 首帧 | 未完成 | dev 与 release 内核下，空白页保持「WebGPU · 计算中 / 正在绘制画布」，90 s 与 180 s 内都没有可拖的画面 |

CPU 拖拽（`renderPolicy.cpuOnly = true`，release 内核已编译但此路径不使用它）：画出 697×714 矩形，起点 X -16、Y -16；松手后检查器为 X 264、Y 54，状态为「移动图层」。中途画面上矩形已离开左侧空白。这条 CPU 呈现不经过新的 GPU 缓存平移。

官方 Figma、Sketch 2026.4.1 桌面、Metal、硬件 WebGPU：**NOT_RUN**。本机没有 `/dev/dri` 上的硬件 GPU。Linux CPU 与 SwiftShader 时间不是官方桌面 FPS。
