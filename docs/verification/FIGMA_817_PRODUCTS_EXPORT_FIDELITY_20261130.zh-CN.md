# 2026-11-30 Figma-817 Products 整板 1× PNG 导出像素对齐（#1363）

## 环境与构建信息

- 日期：2026-11-30
- 平台与架构：macOS 26.3（Build `25D125`），`arm64`
- 工具链：`rustc 1.99.1 (58cf8f9c3 2026-10-13)`，`bun 1.4.0`，`node v24.12.0`
- 基线提交：`d8ad121a3f49f35889673025af6ccfb6aa128015`（`origin/main`）
- 分支：`fix/figma-817-products-export-fidelity-1363`
- WASM 构建：`python3 design-studio/scripts/build-web.py --profile desktop-dev`
  - `frontend/design-client/public/kernel/design_kernel_bg.wasm` SHA-256：`4f037694172e9af79147e0e767c1bf8b479735c2a9a1b4f5da8b10176cae549f`（45,606,640 bytes）
- 外部只读原件校验（测试前后 SHA-256 完全一致）：
  - `/Users/Apple/Downloads/Figma-817-native-original.fig`：`5b49ec3664b509059cb9fac9a6316331f13c19b203c4d786ef93f17c5c453783`
  - `/Users/Apple/Downloads/Figma-817-native-1x.png`：`07ac6dbfd79deddc3b29b8187a35860f22bdf37e0f0c773df63549d59fa98461`
- 未运行范围（G4 / G6 诚实披露）：Electron 桌面 GUI 窗口、硬件 WebGPU / Metal 实时画布与安装包（DMG / ZIP）在本次无头导出回归中均为 **NOT_RUN**。

## 根因诊断（无任何坐标或夹具硬编码，符合 G0）

针对 `02_E-Commerce_Products`（`1440×1030`，1× PNG，共 `1,483,200` 像素）逐像素定位出三类通用几何与采样根因：

1. **未托管 `.fig` 区域 PNG 导出回退到非相关 `analytic` 采样，导致填充与 `outside` 描边发生覆盖率平方混淆**
   - 未托管 sRGB `.fig` 导入在文档上保留 `rasterProfile: "analytic"`，使交互态 WebGPU 画布漫游不承担 2×2 超采样成本。但生产导出链路（`KernelClient.render` 与 `Engine::render_region_png`）在未显式指定 `rasterProfile` 时沿用了 `analytic`。
   - 在 `analytic` 标量覆盖合成中，`outside` 描边按非相关 Porter-Duff `1 - fill.at(x, y)` 削减填充，再与白色描边做二次混合，导致 `Header / Profile / Dot`（`0:7816`，`10×10 r=5` + `3px` 白色外描边）与 `Header / Message / Dot`（`0:7827`，`6×6 r=3` + `3px` 白色外描边）边缘的绿色覆盖率被平方（如 `0.305² = 0.093`、`0.56² = 0.314`），在 `(1402, 20)` 与 `(1271, 31)` 产生大幅泛白偏差。
   - 修复：在未显式指定 `rasterProfile`、无色彩管理覆盖、目标子树不含追加的 Sketch 绑定图层且尺寸在 `scale <= 64`、`<= 8192` 边长、`<= 8,388,608` 像素上限内时，`.fig` PNG 区域导出默认采用 `figma` 相干四采样（逐子采样联合求值 `1 - fill.at(sample, x, y)`），同时保持交互画布 `doc.rasterProfile === "analytic"`、显式“文档采样”覆盖、超大图导出与 Sketch 图层路径不变。

2. **VectorNetwork 显式零长度直线缝合边（zero-length straight seam edge）在曲线布尔与描边展开中被合并为 180° 尖点**
   - 顶栏通知铃铛 `Notification / Shape`（`BOOLEAN_OPERATION#0:7821`，子路径 `VECTOR#0:7819`）左角 `v1(0, 13.5)` 是单一内部顶点（180° 折返，向 `x = 1297` 正常发出圆角连接），而右角 `(18, 13.5)`（对应画板 `x = 1316`）由两个重合的不同顶点 `v7(18, 13.5)` 与 `v0(18, 13.5)` 通过显式零长度直线边 `e7`（`c1 = None, c2 = None`，切向量为零）闭合。
   - 在 Figma VectorNetwork 拓扑中，`deg(v7) = deg(v0) = 2`（非端点，不打圆头端帽）且 `e7` 切向量为零（不触发圆角连接），描边在 `x = 1316` 平齐截止。旧实现中 `curve_boolean` 将重合顶点合并为单点，`stroke` 遂向 `(1316, 44..46)` 探出 `1px` 半圆连接，把纯白顶栏染成石板灰 `[145, 159, 180, 255]`。
   - 修复：`curve_boolean` 在未被交点切分时保留操作数中度数 2 的显式零长度直线缝合边；`stroke::expand_network_with_zero_seams` 与 `resident_strokes::get_with_network` 在该类零长度边两侧做平齐截止，同时完整保留单顶点 180° 尖点圆角连接。

3. **`compatible`（`Figma` / `FigmaSoftware`）配置下局部描边离散公差过粗（`0.125 / scale`）**
   - `geometry_snapshot.rs` 在 `compatible == true` 时已将填充曲线离散收紧至 `1/8192` 像素，但局部描边展开仍固定使用 `0.125 / scale`（`1/8` 像素），将半径 `1px` 的圆头端帽与圆角连接（`Add button` 的 `+`、勾选勾号 `Check`、下拉箭头）退化为 12 边形（矢高误差 `0.034px`，子采样从 `14/16` 掉到 `12/16`），并使列表右侧三点菜单 `Sub links` 小圆环描边整体偏瘦。
   - 修复：仅在 `compatible` 配置下将局部描边离散与圆弧细分公差收紧至 `0.0009765625 / scale`（`1/1024` 设备像素），不影响交互态 `analytic` 路径性能。

## `02_E-Commerce_Products`（`1440×1030` 1× PNG）前后逐像素对比

- 基线导出 PNG SHA-256：`f2fbb2afad73623f9a66a9598fd90423d461f3533ce4e4b0f9a89f722377b1db`
- 修复后导出 PNG SHA-256：`0c38845c8ee8407189e67bcc40480ccbd699668f1948c2da8e2af3018c262ad6`（两次独立冷启动隔离导出逐字节一致）

### 整板与关键坐标指标

| 指标 / 坐标 | Figma 原生参考 | 修复前（基线） | 修复后（候选） | 变化 |
| --- | --- | --- | --- | --- |
| 整板不同像素（`> 0`） | `0` | `145,311`（`9.80%`） | `117,692`（`7.94%`） | `-19.01%` |
| 整板通道差 `> 2` | `0` | `27,215` | **`811`** | **`-97.02%`** |
| 整板通道差 `> 16` | `0` | `796` | **`58`** | **`-92.71%`** |
| 非文本区域通道差 `> 16` | `0` | `258` | **`0`** | **`-100.00%`** |
| 最大通道差 `maxDelta` | `0` | `110` | **`32`** | `-78` |
| Alpha 通道不同像素 | `0` | `0` | **`0`** | `0` |
| `(1316, 45)` 顶栏铃铛右侧 | `[255, 255, 255, 255]` | `[145, 159, 180, 255]`（`Δ=110`） | **`[255, 255, 255, 255]`（`Δ=0`）** | 完全一致 |
| `(1402, 20)` `Profile / Dot` | `[163, 227, 200, 255]` | `[232, 248, 242, 255]`（`Δ=69`） | **`[163, 227, 200, 255]`（`Δ=0`）** | 完全一致 |
| `(1271, 31)` `Message / Dot` | `[117, 214, 172, 255]` | `[178, 232, 209, 255]`（`Δ=61`） | **`[117, 214, 172, 255]`（`Δ=0`）** | 完全一致 |

### 状态图标与列表控件局部区域对比

| 局部区域（画板像素框） | 修复前 `diff / >2 / >16 (max)` | 修复后 `diff / >2 / >16 (max)` |
| --- | --- | --- |
| `Header / Message / Dot` `(1264..1276, 28..40)` | `30 / 26 / 20 (61)` | **`0 / 0 / 0 (0)`** |
| `Header / Notification` 铃铛+状态点 `(1296..1321, 27..52)` | `121 / 85 / 22 (110)` | **`0 / 0 / 0 (0)`** |
| `Header / Profile` 头像+状态点 `(1362..1408, 17..60)` | `80 / 61 / 20 (70)` | **`0 / 0 / 0 (0)`** |
| 首行选中复选框 `Checkbox` `(289..315, 342..368)` | `83 / 59 / 12 (31)` | **`0 / 0 / 0 (0)`** |
| 整列 11 个列表复选框 `(285..320, 270..940)` | `803 / 591 / 112 (31)` | **`120 / 0 / 0 (1)`** |
| `Add button` `+` 图标 `(1365..1390, 205..230)` | `8 / 8 / 8 (32)` | **`0 / 0 / 0 (0)`** |
| 整列 10 组 `Sub links` `...` 图标 `(1364..1375, 338..925)` | `690 / 690 / 20 (18)` | **`0 / 0 / 0 (0)`** |

### 残留差异边界说明（G6）

- 修复后整板非文本区域已无任何 `> 16` 像素差（`0` 像素）。
- 剩余 `58` 个 `> 16` 像素（最大通道差 `32`）全部位于内置 `Poppins` 文本字形抗锯齿边缘，属于跨平台字体光栅化栅格相位细微差异，非状态图标、布尔描边或列表控件几何问题。
- 复选框外框圆角等处的 `1` 码值量化边界（`120` 个 `Δ=1` 像素，`> 2` 为 `0`）与圆角采样量化（见 `#1331`）一致。

## 执行的验证命令与结果

1. **Rust 内核集成与单元测试**（退出码 `0`）：
   ```sh
   CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
     --test fig_products_export_fidelity --test export_regions --test curve_boolean_regression \
     --test figma_rounded_boolean_coverage -- --test-threads=2
   CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
     --lib resident_strokes -- --test-threads=2
   CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
     --lib stroke:: -- --test-threads=2
   CARGO_BUILD_JOBS=2 cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel \
     --lib curve_boolean:: -- --test-threads=2
   ```
   - `fig_products_export_fidelity`：`3 passed; 0 failed`
   - `export_regions`：`15 passed; 0 failed`
   - `curve_boolean_regression`：`1 passed; 0 failed`
   - `figma_rounded_boolean_coverage`：`8 passed; 0 failed`
   - `resident_strokes` / `stroke::` / `curve_boolean::`：`1 + 2 + 7 = 10 passed; 0 failed`

2. **WASM 构建、TypeScript 类型检查与 Node 入口检查**（退出码均为 `0`）：
   ```sh
   CARGO_BUILD_JOBS=2 python3 design-studio/scripts/build-web.py --profile desktop-dev
   cd frontend/design-client && bun run typecheck
   cd frontend/design-client && bun run test:node-entries
   ```

3. **207 组严格 Figma 像素参考门禁**（退出码 `0`，零回归）：
   ```sh
   cd frontend/design-client && bun run test:figma-pixels
   ```
   - 基线与候选完全一致：`match: 339`，`different: 57`，`missing: 7`，`invalid: 0`，`uncomparable: 150`，`render-error: 0`（`0` 组回归、`0` 组像素计数波动）。

4. **前端导出与本地原件端到端 Vitest 回归**（退出码 `0`）：
   ```sh
   cd frontend/design-client && npx vitest run --maxWorkers=2 \
     src/figma-products-export-1363.test.ts src/export-regions.test.ts \
     src/layer-export.test.ts src/software-raster-profile.test.ts \
     src/sketch-group-export-bounds.test.ts
   ```
   - `5 passed (5)`，`32 passed (32)`（含合成无原件回归与本地 `Figma-817-native-original.fig` 双次隔离确定性导出校验）。
