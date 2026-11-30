# 策略 1 均匀盒默认整数前缀

2026-11-29，Linux x86_64，Headless Chrome 157，WebGPU 适配器 `google` / `swiftshader`。本机没有 `/dev/dri`。这是软件 WebGPU，不是硬件 GPU，也不是图形界面。

基线 `b8d76fb36872279a820eca4df212e7d7bafa28b7`。开发 WASM（`build-web.py --profile dev`）SHA-256 `81c8a6996015cb7a0e2733cf577e83c4119616d77348a6dd50f460b463f05b6c`。没有环境开关。策略 2 的浮点画布选择和降采样因子没有改。

半径至少 80 的零支撑策略 1 均匀盒走现有整数前缀。更小的策略 1 盒、钳边、策略 2 和高斯浮点路径保持原样。前缀输出与当前直接有理着色器逐 `u32` 比较。

```sh
cd frontend/design-client
DESIGN_CHROME=/usr/bin/google-chrome DESIGN_WEBGPU_SWIFTSHADER=1 bun scripts/check-policy1-box-timing.ts
```

`different=0`。每条记录是一条水平轴，预热后 3 对交替，取中位 `queue.onSubmittedWorkDone` 墙钟。单位是毫秒。

| 用例 | 直接有理 | 整数前缀 |
| --- | ---: | ---: |
| RGBA 256×16，半径 80 | 121.1 | 102.3 |
| RGBA 367×17，半径 147 | 447.0 | 168.0 |
| Alpha 400×12，半径 120 | 68.4 | 31.1 |
| RGBA 640×8，半径 479 | 830.1 | 104.3 |

同一次探测里，窄 RGBA 半径 64 的中位是直接 97.0、前缀 102.8，没有收益，所以默认准入从 80 起。宽 RGBA 半径 64（1024×8）前缀更快，但为了不把窄图变慢，仍然留在直接路径。

定向测试 `gaussian-selection.test.ts`、`large-filter-admission.test.ts`、`renderer.test.ts` 共 60 项通过。

未运行：完整 `check-exact-prefix-textures.ts`（其中一条边长 16384，本适配器上限 8192）、真实 `117.sketch`（仓库未包含该文件）、硬件 GPU、图形界面和整帧画布计时。单轴收益不能外推成 117 全编辑器或 33/100 ms 验收。
