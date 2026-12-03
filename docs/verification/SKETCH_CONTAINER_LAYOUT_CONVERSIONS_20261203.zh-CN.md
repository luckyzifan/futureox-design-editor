# Sketch 容器类型转换的布局与归档验证

在 macOS 26.3 arm64 的 Sketch 2025.1.3（203472）上，为每种输入打开独立工作副本，选中容器，执行“排列 → 容器”，保存并读取 `pages/*.json`。使用 Sketch 自带的 `sketchtool export pages` 生成 1× PNG。回归用例使用相同的矩形颜色、位置、尺寸、间距和固定边。

## 原生对照

| 转换 | 保存的模型与坐标 | 原生页面像素 |
| --- | --- | --- |
| 水平 Stack → Group / Graphic | 155×80，四边内边距均为 8，间距 9。解除层叠后，两个子项的局部坐标为 (49,8) 和 (8,8)。两种目标都保留四边数值及 paddingSelection=0 | 91×30 / 155×80 |
| 零内边距 Stack → Group / Graphic | 纵向 Group 的两个子项分别位于 (0,34) 和 (0,0)。横向 Graphic 的子项分别位于 (41,0) 和 (0,0) | 50×64 / 155×80 |
| 带 Fill 子项的 Stack → Group | 第一项宽度为求解得到的 98，horizontalSizing 保留为 2 | 139×30 |
| 旧版智能布局编组 → Frame / Graphic | 保留 MSImmutableInferredGroupLayout、axis=0、layoutAnchor=0、minSize=118、maxSize=180。组的 (16,24,155,80) 收紧为 (24,32,91,30)，子项局部坐标为 (0,0) 和 (59,0)。Graphic 再转 Frame 时仍有同一组源字段 | 91×30 / 91×30 |
| 保存了剪裁设置的 Group → Frame → Group | 源代码 clippingBehavior=1。在 Frame 中启用剪裁，转回 Group 后保留原生设置。第一次转换后的框为 (28,18,122,32)，两子项坐标为 (0,0) 和 (82,2) | Frame 为 122×32 |
| 父容器自适应的 Stack → Group → Stack | 原生把内容自适应的 107×46 存储框与 horizontalSizing=1、verticalSizing=1 写在普通组上，可见内容范围为 91×30。转为普通编组时固定 FD 尺寸并将休眠 Fit 写入 Sketch 归档字段，再次启用 Stack 时自动恢复 `hug` 自适应并支持撤销重做 | 归档与往返一致 |

旧版布局切换时仅重算目标容器的子项测量基准。普通编组的几何来自子项，同时保留它曾经使用的剪裁设置。来源中的默认剪裁码 0 和显式码 1 在 Frame / Graphic 上都生效，用户改为不裁剪时写入码 2。Stack 解除后保存当前求解的几何、声明的子项尺寸及休眠内边距。其他容器的布局和文档级偏好仍由各自的编辑入口管理。

## 复跑

从包含两个前置 PR 的源码构建当前 WASM，再执行以下命令。设置 `SKETCHTOOL` 后会运行八个原生页面像素对照，逐一核对尺寸和完整的 RGBA8 SHA-256。普通往返测试还覆盖三种剪裁码、当前编辑覆盖已过期的来源值、撤销重做及无关 Stack 的内容。

```sh
python3 design-studio/scripts/build-web.py --profile desktop-dev
SKETCHTOOL=/Applications/Sketch.app/Contents/MacOS/sketchtool \
  node scripts/run-test.mjs -- bun run --cwd frontend/design-client test --maxWorkers=2 \
  src/sketch-container-layout-conversion.test.ts src/sketch-container-menu.test.ts \
  src/sketch-container-clipping.test.ts src/sketch-stack-menu.test.ts src/sketch-legacy-menu.test.ts
```

前置源码分别为 `2207bddaaad33e48e3860faa60a21c52659522ef` 和 `9edc00050fcc70e80ef031573d1e21b03345cda6`。两项的合成基线为 `a5d131f9b808e7cb4b762774e0c5d96088824cf2`。[布局与菜单 PR](https://github.com/luckyzifan/futureox-design-editor/pull/1647) · [普通编组与剪裁码 PR](https://github.com/luckyzifan/futureox-design-editor/pull/1661) · [原生样本与保留范围](https://github.com/luckyzifan/futureox-design-editor/issues/1648#issuecomment-7356421017)
