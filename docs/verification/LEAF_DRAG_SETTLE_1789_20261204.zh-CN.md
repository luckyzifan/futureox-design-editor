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
