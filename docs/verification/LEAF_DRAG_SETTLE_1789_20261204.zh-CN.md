# 117.sketch 叶子拖放松手损伤范围（2026-12-04）

本记录只证明当前提交里背景模糊的重绘范围。它不是官方桌面帧时间，也不是 Metal / 硬件 WebGPU 验收。

## 来源

- 基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`
- 样本 `testing/fixtures/user-regression-20261109/117.sketch`
- 字节数 5,013,257，SHA-256 `d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70`
- 命令在 Linux x86_64、debug 原生 `futureox-design-kernel` 上执行。没有 `/dev/dri`。官方 Sketch 2026.4.1、官方 Figma Desktop、Electron、Metal、硬件 WebGPU：**NOT_RUN**

## 现象

把单个叶子平移 `(+48, +36)` 后，`apply_document_patch_with_damage` 本身约 13–18 ms，并且 `full=false`。变慢的是随后要重绘的世界范围：叶子如果碰到背景模糊的读取范围，旧逻辑会把整条模糊层（以及因此连锁到的另一条模糊层）都标成脏区。

| 图层 | 修复前并集（宽×高） | 修复后并集（宽×高） |
| --- | --- | --- |
| 椭圆 37，16×16 | 644×247 | 341×216 |
| 椭圆 39，18×21.62 | 644×283 | 373×283 |
| 同组文本 34% | 644×242 | 409×227 |
| 87,859 | 1531×443 | 528×443 |
| 14:37:30 | 1531×443 | 472×302 |

这些是世界坐标里的损伤并集，不是屏幕帧间隔。并集变小以后，松手时的局部修复裁切和相交瓦片都会变少。模糊核半径之外的像素仍由既有像素对照测试守住。

## 测试

```
LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13 CARGO_BUILD_JOBS=1 \
  cargo test -p futureox-design-kernel --lib dirty_region::tests -- --test-threads=1
```

44 通过，0 失败。其中包括宽背景模糊只重绘叶子邻域，以及改动像素必须落在损伤矩形内的对照。

## 编辑器操作

用本次 debug WASM 启动前端，在无头 Chrome（SwiftShader 参数，实际状态条为 CPU）里打开同一份 `117.sketch`。

- Sketch 布局、缩放约 42%：在画布上拖动文字 `87,859`。右侧位置从 X 613.8、Y 165 变为 X 939.6、Y 327.7。撤销后回到 X 613.8、Y 165，提示「撤销：移动图层」。
- 再切到 Figma 布局：同一文字仍是 X 613.84、Y 165，画板画面还在，缩放 42.9%。
- 状态条出现过 `CPU · 4633 ms`、`CPU · 5210 ms`、`CPU · 4149 ms`。这是 Linux / CPU 呈现上的状态字符串，不是官方桌面 WebGPU 松手时间，也不能和 macOS 上的 442–1187 ms 对比。
- Electron、Metal、硬件 WebGPU、官方 Figma Desktop、官方 Sketch 2026.4.1：**NOT_RUN**。
