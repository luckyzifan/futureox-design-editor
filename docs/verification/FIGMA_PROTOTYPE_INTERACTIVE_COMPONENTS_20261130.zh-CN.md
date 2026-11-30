# Figma 交互组件变体切换、弹层替换、受控外部链接与 `.fig` 原型动作导入验证（2026-11-30）

对照 Issue `#1509`，基线 `origin/main`（`d8ad121a3`），在本机 Apple Silicon macOS（Rust debug + `desktop-dev` WASM、Node v24.12.0、Bun 1.4.0）完成实测验证。

## 变更范围与实现摘要

1. **实例级交互组件状态表与 `change-to`（`CHANGE_TO` / `SWAP_STATE`）局部切换**
   - `design-studio/crates/design-kernel/src/prototype.rs`：扩展 `Action` 契约与校验，支持 `kind: "change-to"`（校验目标节点必须为存在的主组件 `component.is_some()`，过渡类型限定为 Instant `"none"`、Dissolve `"dissolve"` 或缺省/显式 Smart Animate）。
   - `frontend/design-client/src/prototype.ts` 与 `PrototypePlayer.tsx`：
     - 新增 `PrototypeState.instanceStates` 实例级运行时变体状态表（外层实例按 `ownerId` 索引，嵌套实例按 `${ownerId}::${originKey}` 索引），局部切换目标变体而**不跳转顶层 `current` 画板**。
     - 通过 `effectivePrototypeInteractions` 使画布实例及其展开子图层继承当前激活变体主组件（`instance.componentId`）和模板放置源（`instanceOrigin.source`）上的原型交互；支持 `while-hovering` / `while-pressing` 持续触发移出/松开时自动回退至原变体。
     - 跨变体切换时按语义图层路径重映射文本/填充等实例覆盖（`overrides`）、组件属性（`propertyValues`）、插槽（`slotContents`）及嵌套交互组件激活变体状态。
     - 支持 `change-to` 的 Instant、Dissolve 交叉淡入淡出及基于内核 `PlanTree` 的 Smart Animate 采样过渡。
     - 打通导航/返回/弹层动作上的 `transitionResetInteractiveComponents`（勾选时重置对应画框下的交互组件状态，未勾选时跨页面保留状态），移除原先的未实现报错。

2. **`swap-overlay`（`SWAP` / `SWAP_OVERLAY`）弹层替换与安全确认 `open-link`（`URL` / `OPEN_URL`）**
   - `swap-overlay`：替换 `overlays` 栈顶活动弹层，若未显式覆写 `overlayPosition` 则继承被替换弹层的定位与背景遮罩设置。
   - `open-link`：在 Rust（`normalize_safe_prototype_url` / `valid_prototype_link_url`）与 TypeScript（`normalizeSafePrototypeUrl` / `isSafePrototypeUrl`）双端执行严格协议白名单校验，仅允许合法 `https://`、`http://` 与 `mailto:`，拒绝 `javascript:`、`data:`、`file:`、`vbscript:`、`blob:` 及自定义系统协议；`PrototypePlayer` 通过 `pendingLink` 渲染显式确认提示条与取消/确认操作（支持 `onOpenExternalLink` 受控回调，绝不自动调用系统命令或未确认弹窗）。

3. **`.fig` 原型可执行导入（`fig_prototype.rs` 与 `fig-prototype.ts`）**
   - 基于文档与原始 `VARIABLE_SET` / `VARIABLE` / `SYMBOL` 记录建立变量、集合模式与组件索引，将 Figma `.fig` 中的 `SWAP_STATE` / `CHANGE_TO`、`SWAP` / `SWAP_OVERLAY`、安全 `URL` / `OPEN_URL`、`SET_VARIABLE`（字面量、别名与有界表达式 AST，含数值运算与字符串拼接）、`SET_VARIABLE_MODE`（集合模式切换 `targetVariableSetId` + `targetVariableModeId`）及 `CONDITIONAL`（`conditionalActions` / `conditionalBlocks` 右折叠为有界 `if / thenActions / elseActions`）恢复为可直接播放的 `doc.prototype.interactions`，并同步提升 `schema_floor`。
   - 对不安全链接协议（如 `javascript:`、`data:`、`file:`）、缺失目标或暂不支持的媒体/时间轴动作（如 `UPDATE_MEDIA_RUNTIME`），保持惰性 `prototypeFlow` 回执并输出明确导入说明。

## 实测结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| Rust 原型与 `.fig` 原型单元测试 | `cargo test --locked -p futureox-design-kernel --lib prototype -- --test-threads=2` | PASS（17 passed, 0 failed） |
| Rust 动作 Schema 契约测试 | `cargo test --locked -p futureox-design-kernel --test prototype_action_schema -- --test-threads=2` | PASS（10 passed, 0 failed） |
| WASM 内核重编译 | `python3 design-studio/scripts/build-web.py --profile desktop-dev` | PASS（退出码 0） |
| TypeScript 类型检查 | `bun run typecheck` | PASS（0 errors） |
| Node 准入与历史一致性套件 | `bun run test:node-entries` | PASS（全部通过，含 `model-feature-admission.test.mjs` 与 `op-sync-history.test.mjs`） |
| Vitest 原型与 `#1509` 端到端回归套件 | `bunx vitest run --maxWorkers=2 src/figma-prototype-1509.test.ts src/fig-prototype.test.ts src/prototype-*.test.* src/PrototypeLogicBuilder.test.tsx src/sketch-prototype-actions.test.ts src/import-fig-shared-contract.test.ts` | PASS（17 files, 52 passed, 0 failed） |

## 边界说明（未在本次沙箱运行项）

本次验证覆盖 Rust 内核校验/二进制 `.fd` 编解码、真实 v106 Kiwi 二进制 `.fig` 导入、WASM 布局与组件展开（`Editor` + `kernelLayout` + `PlanTree`）及 JSDOM 挂载 `PrototypePlayer` 交互；未启动桌面 Electron 硬件 WebGPU 窗口、FFmpeg 视频编码导出或外部浏览器真实新标签页跳转。
