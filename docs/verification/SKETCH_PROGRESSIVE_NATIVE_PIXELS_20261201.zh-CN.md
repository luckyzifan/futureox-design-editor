# Sketch 2026.3.1 渐进模糊原生像素复核（#473）

2026-12-01 在 macOS arm64 上，Sketch 2026.3.1（234013）与内核的 PNG 导出在 17 个渐进模糊画板中有 15 个在两档倍率都出现超过 16 码的像素。#473 的原生像素残差仍可复现。清晰与均匀模糊对照在两档倍率均为 0 个超阈值像素。

## 测量条件

- CPU 基线为 `7f2a3b399ba212c17c4b951f207f3df4f9c4428d`。在干净工作树从源代码重建的原生库 SHA-256 为 `ab13b5819ff4591d0bd2a5cb31191319193740da5648d43446a208476aeabaec`。`52b1055b7` 的内核目录树与基线同为 `3dee0f85a70b0b7d309196b6657097ff641264b9`。
- 独立参考由签名 macOS 应用中的 `sketchtool export artboards` 直接生成。CPU 经过 `interop::import_sketch_report → Engine::load_document → Engine::render_region_png`，使用画板坐标、默认导出配置和相同的原件。
- 1× 为 192×144、2× 为 384×288。参考图标记为 sRGB，CPU 图标记为 sRGB 并包含 sRGB IEC61966-2.1 ICC。按原尺寸解码为 RGBA，对每个像素取四通道的最大绝对差；计数采用 issue 定义的严格大于 16 码。
- 此次使用 17 个合成光学控制和一对清晰/均匀对照。issue 没有提供其原始 28 张 PNG 或输入哈希，本次 38 对的计数单列，不能据此估算相对原票的改善比例。

## 结果

| 画板 | 1× 超 16 码像素 / 最大差 | 2× 超 16 码像素 / 最大差 |
|---|---:|---:|
| b01-lin2-layer | 238 (0.861%) / 80 | 96 (0.087%) / 45 |
| b02-lin2-backdrop | 905 (3.273%) / 42 | 2,876 (2.601%) / 27 |
| b03-lin3-layer-nonmono | 127 (0.459%) / 47 | 366 (0.331%) / 54 |
| b04-lin3-backdrop-nonmono | 2,957 (10.695%) / 38 | 11,581 (10.472%) / 39 |
| b05-lin4-layer-piecewise | 366 (1.324%) / 74 | 815 (0.737%) / 48 |
| b06-lin4-backdrop-piecewise | 6,365 (23.022%) / 80 | 25,330 (22.904%) / 70 |
| b07-rad2-layer-gentle | 0 (0.000%) / 15 | 0 (0.000%) / 15 |
| b08-rad2-backdrop-gentle | 3,758 (13.592%) / 60 | 14,826 (13.406%) / 43 |
| b09-rad2-layer-steep | 208 (0.752%) / 30 | 837 (0.757%) / 31 |
| b10-rad2-backdrop-steep | 1,014 (3.668%) / 53 | 3,897 (3.524%) / 53 |
| b11-rad3-layer-elliptical | 0 (0.000%) / 14 | 0 (0.000%) / 13 |
| b12-rad3-backdrop-elliptical | 2,308 (8.348%) / 43 | 9,275 (8.387%) / 42 |
| b13-rad4-layer-steep-offset | 6 (0.022%) / 33 | 6 (0.005%) / 31 |
| b14-rad4-backdrop-steep-offset | 1,208 (4.369%) / 44 | 4,968 (4.492%) / 31 |
| b15-rot-backdrop-linear | 1,290 (4.666%) / 93 | 4,624 (4.181%) / 102 |
| b16-rot-backdrop-radial | 3,865 (13.979%) / 94 | 16,539 (14.955%) / 104 |
| b17-translucent-layer-radial | 1,588 (5.744%) / 255 | 6,338 (5.731%) / 255 |
| clear-control | 0 (0.000%) / 1 | 0 (0.000%) / 1 |
| uniform-control | 0 (0.000%) / 12 | 0 (0.000%) / 12 |

在背景镜片与不透明画板相交的旋转径向样本中，原生 1×/2× 的 alpha 全为 255，CPU 在画板顶/底边的 alpha 最大差为 94/104。关闭模糊、切换均匀半径、取消旋转、内缩镜片，或把画板四边各扩 64 px，均消除了该 alpha 差异。内缩后仍有 770/3,235 个像素 RGB 差超过 16，边界覆盖不足仅能解释部分残差。

透明层 b17 在直通 RGB 中的最大差为 255。分别合成到纯黑和纯白后，两档倍率均无超 16 码像素，最大可见通道差为 8/9。旋转径向 b16 在黑白底合成后仍有可见差异。

这些对照能定位到渐进场及部分边界采样。它们尚不能区分原生位置半径、卷积核与采样相位的全部影响。按导出窗口统一钳制采样会改变局部裁切的语义，强制 alpha 不透明也会改变透明图层。

## 复跑

控制生成器从整数尺寸、矩形、纯色、旋转和明确的渐变参数写出 19 份 ZIP 存储格式的 Sketch 文件。输入来自脚本中逐项列出的几何和颜色，无需下载或读取任何设计素材、图片、用户文件或参考图。原生 PNG 由执行者本地的 Sketch 生成。对这些生成档重复全部 38 对测量后，原生及 CPU PNG 的 SHA-256 与初次测量逐项相同。

将 `SKETCHTOOL` 指向上述版本的可执行文件后，从仓库根目录运行。命令在隔离目录创建合成档和两种渲染的 PNG，逐行输出输入/产物 SHA-256、尺寸、超阈值计数、极值及黑白合成结果。像素残差列为测量值；输入错误、导出失败、产物缺失或尺寸不同均使程序退出失败。

```sh
export SKETCHTOOL=/path/to/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool
node scripts/run-test.mjs -- sh -ec '
  python3 scripts/generate-sketch-progressive-controls.py "$FUTUREOX_TEST_RUN_DIR/controls"
  cargo run --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
    --example compare_sketch_native_png -- \
    "$SKETCHTOOL" "$FUTUREOX_TEST_RUN_DIR/sketch-native" \
    "$FUTUREOX_TEST_RUN_DIR"/controls/*.sketch
'
```

按文件名排序、每行写入 `SHA-256␠␠文件名 LF` 的 19 个输入清单 SHA-256 为 `b440d47149ef027006e655be1316d6159ca203e71c25cec75d26d7cb10754371`。
