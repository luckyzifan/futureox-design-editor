# 2026-11-30 #180 严格参考索引复核

基线 `b9dbd144ff3518612ababbc482742d20da8bab22`。Linux x86_64，CPU。官方 Figma 桌面、Electron 硬件 WebGPU、macOS DMG、Windows ZIP、签名和公证均为 **NOT_RUN**。

## 严格 CPU 对照

`CARGO_PROFILE_TEST_OPT_LEVEL=1`，`cargo test --locked -p futureox-design-kernel` 的下列测试。340 条 `strictComparable` 行里，两条 `linear-gradient` 为 0/0。把其余行里两次已落地改动还原后，摘要回到锁定值 `a997515ce6ca82db295f2a1f90f571dcb37446b0da21b0967c645a5414e0eaff`：

- `browser-2026-10-07` 与 `combined-2026-10-08` 的 `alpha-mask`：Chrome PNG 从 0/0 变为 4096/1。这是 #1364 的 WebGPU 字节权重，MCP PNG 仍逐字节一致。
- `optics-2026-10-08/OpticsQA-frost-1.5-1x`：从 153/14 变为 0/0。世界位移保留后与原 PNG 一致。`optics-combined` 同名行仍是 153/14。

除此之外没有第三行变化。当前其余行摘要是 `fee45c603b86896a4d042f6dbaf5aecba770b2b862c6edc13bc23f4e61d1647d`。

## #180 的 33 项

| 归属 | 项 | 本次 CPU `figma` |
| --- | --- | --- |
| #283 已关闭 | `linear-gradient` | 0/0 |
| #285 已关闭 | `curve-1` `curve-4` `curve-7` `curve-9` `curve-10` `curve-12` | 0/0。`figmaSoftware` 的曲线导出测试同样通过 |
| #179 仍开放 | `backdrop-blur` | 3795/4 |
| #179 仍开放 | combined `glass-frost-only`、三条 `MaterialQA-frost-*`、`optics-2026-10-08` 的 `OpticsQA-frost-1.5-1x` | 0/0 |
| #282 仍开放 | 19 条 layer blur | 与 `issue_282_frozen_layer_blur_references_do_not_regress` 的当前计数一致，均非 0 |
| #284 仍开放 | `shadow` | 307/1 |

`optics-combined` 的 frost 1.5 1× 仍是 153/14，不在这 33 项的 `optics-2026-10-08` 行里，继续由 #179 的映射说明覆盖。纹理内部残差归 #1416。五个根参考归 #1265。

## Electron 窗口

`frontend/design-desktop` 以 `--fast` 构建。窗口命令是开发 Electron、`--desktop-gui-test --core-cpu-only`，打开仓库内 `docs/branding/futureox-desgin.fd`。沙箱、context isolation 和 web security 为开。画布 `data-renderer=cpu`、`data-presentation-backend=cpu`、`data-presentation-ready=true`。标准档约 67–72 ms、状态行 3 图层；切到「Figma 导出兼容」后同一标志仍就绪，约 1018 ms。文件菜单按钮的 title 在修改前仍把 50% alpha 蒙版说成与 Chrome 参考逐字节对齐。改文案并只重建 renderer 后，同一窗口的 title 写明 MCP 字节权重图，以及 Chrome 导出仍有 4096 像素、最大 1 码。切到「Figma 导出兼容」后画布仍是 CPU 且 presentation ready，约 701 ms。
