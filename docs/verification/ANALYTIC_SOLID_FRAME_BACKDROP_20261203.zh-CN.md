# 高倍率商品卡背景模糊的实测

在 Apple M2 Pro、Chrome 158.0.8127.89、WebGPU Metal 3 上，从 E3000 的真实 `.fig` 导入结果抽出画板和第一张卡片。画板是纯色剪裁框。卡片依次使用有偏移的投影、半径 16 的背景模糊和半径 8 的图层模糊。画布为 3200%、DPR 2，滤镜在 64 倍设备坐标下执行。

对于完整采样区域位于画板纯色内部的第一层，三轮横纵归一化方框滤镜都会得到原来的像素。内核沿用当前设备采样点，仍然执行卡片的蒙版、投影和前景模糊。渐变画板、前面已经作画、接近透明采样边界时继续使用原来的六步捕获。

| 65 × 65 采样区左上角 | 两次 RGBA32F 读回的 SHA-256 | 绘制调用，原版 → 候选 | 滤镜和绘制像素，原版 → 候选 | 纹理峰值，原版 → 候选 |
| --- | --- | ---: | ---: | ---: |
| 1650, −3540 | `98010b7c94c77e0dcbe86fcd7f48b3c002f4a7a88186a193696acafb535b11e5` | 1,676 → 124 | 71,896,169 → 8,528,186 | 981 → 135 MB |
| 1950, −3540 | `8f97b11374caeb9e0be772860f7e08f4d0bd4e007776c8ff363c16eb2487349b` | 1,904 → 160 | 81,476,369 → 11,100,386 | 1,115 → 171 MB |
| 2180, −3666 | `9953772d3f373c60227cafc48838b4c79e9c66e52d55e1bf0f363b7ce9afe7ba` | 1,952 → 152 | 83,522,687 → 10,871,774 | 1,144 → 167 MB |

每行分别从修改前的原生准备服务和候选服务生成场景包，再用两个新建的 GPU 渲染器独立读回 16,900 个浮点值。三张图分别有 8,968、11,909 和 11,749 个不同的值。峰值采用十进制 MB。这里的指标属于这三块离屏采样区，桌面整帧交互延迟另行测量。

在本机已有依赖与 Chrome 的检出目录运行以下命令。复测脚本将相同画板的两个版本编译为场景包，对照版在距离滤镜 23 万设备像素处添加一个 1 × 1 的先行图层，强制执行六轮过滤。脚本检查实际执行的滤镜阶段、读回类型、全图 SHA-256 和绘制像素。

```sh
cargo build --manifest-path design-studio/Cargo.toml --profile desktop-dev --locked -p futureox-design-kernel --bin design-prepare
node frontend/design-client/scripts/check-solid-frame-backdrop.mjs design-studio/target/desktop-dev/design-prepare
cargo test --manifest-path design-studio/Cargo.toml --profile desktop-dev --locked -p futureox-design-kernel --lib gpu::analytic_regions::tests
```
