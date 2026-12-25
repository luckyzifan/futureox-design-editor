# 2026-12-04 Sketch 布局删除组内图层后接续选中下一同级

基线 `b1dcf8258aea502bbc8499be30036fd3d77b36d6`。该提交的 `Editor.remove()` 把删除后的选区写成空数组。Sketch 布局因此删掉组内中间层后没有下一同级选区。候选 `d9a03721141dec32c536ef5859d9fcbd3f19e565`。

官方文档写明：删除组内图层后，选中图层列表里紧接其后的那一项。列表包含锁定和隐藏行。最末一行没有后继时，选中上一同级。Figma 布局仍在删除后清空选区，撤销恢复并重新选中被删图层。

官方 Sketch 2026.4.1 与官方 Figma Desktop 为 macOS 应用，本机未运行，记为 NOT_RUN。没有官方桌面帧时间或像素结果。Linux 上的 CPU 策略时间不是官方桌面 FPS。

## 环境

- Linux x86_64，无 `/dev/dri`
- Node v22.23.4，Bun 1.4.5，rustc 1.99.1，wasm-bindgen-cli 0.2.130
- `LIBRARY_PATH=/usr/lib/gcc/x86_64-linux-gnu/13`，`CARGO_BUILD_JOBS=1`
- Electron 44.7.0，`node frontend/design-desktop/scripts/build.mjs --debug` 成功。产物在 `frontend/design-desktop/dist`，profile `debug`
- 实窗启动：`electron . --desktop-gui-test --core-cpu-only`，`DISPLAY=:1`，临时 userData。页面错误 0

## 同一输入

画框内编组，存储顺序 Card A、Card B、Card C。图层列表为 Card C、Card B、Card A。另有第二页。

| 路径 | 基线 | 本工作树 |
| --- | --- | --- |
| Sketch 点击 Card B 后按 Backspace | 选区为空 | 选中 Card A |
| Sketch Ctrl+Z | 恢复并选中 Card B | 同样 |
| 再删一次 | 仍为空 | 再次选中 Card A |
| 删除列表最末 Card A | 选区为空 | 选中上一同级 Card B |
| 下一行锁定 | 未按列表留在该行 | 选中锁定的 Card A，再按 Backspace 不删除它 |
| 下一行隐藏 | 未按列表留在该行 | 选中隐藏的 Card A，画布提示所选图层已隐藏 |
| Figma 删除 Card B | 选区为空 | 选区仍为空 |
| Figma Ctrl+Z | 恢复并选中 Card B | 同样 |

## 命令

| 命令 | 结果 | 范围 |
| --- | --- | --- |
| `bun run test src/sketch-delete-successor.test.ts src/sketch-delete-successor.mounted.test.tsx` | 2 个文件、6 项通过 | 纯顺序、Editor 撤销重做、挂载图层列表点击和 Backspace |
| `bun run test src/keyboard-nudge.test.tsx src/electron-normal-operation-families.test.tsx src/selection-hierarchy.test.ts -t "Delete and Backspace\|positive delete\|sibling navigation"` | 3 项通过，其余被过滤器跳过 | Figma 删除撤销、已有删除调度、Tab 同级 |
| `node frontend/design-desktop/scripts/build.mjs --debug` | 退出码 0 | 客户端类型检查、WASM、调试版 sidecar |
| Electron 实窗操作 | 通过，页面错误 0 | Sketch 中间项、第二轮、最末项、锁定、隐藏，以及 Figma 清空和撤销 |

隐藏按钮在图层行上被行本身挡住指针。Playwright 对该按钮使用了 force click，点击仍进入应用的隐藏处理。随后的 Backspace 是普通按键。删除、撤销和 Figma 切换都是普通点击与按键。

## 未运行

- 官方 Sketch 2026.4.1 与官方 Figma Desktop：NOT_RUN
- G0–G2、G4–G8，保存重开，导出像素
- 硬件 WebGPU。启动使用 `--core-cpu-only`，关闭了硬件加速和软件光栅器
