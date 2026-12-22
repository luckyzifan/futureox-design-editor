# 桌面错误上报补全、批量清理、FFI 对齐与 GPU 包热路径 · 2026-12-22

## 范围与基线

- 分支 `perf/audit-deep-1222`，基线 `origin/main` `83d512131`（未改动主工作区；改动仅在本 worktree）。
- 平台：macOS arm64、Apple Metal WebGPU、Electron 44.7.0，`desktop-dev` 构建。
- 仅改客户端错误上报/缓存/存储、桌面主机错误词表与可选渲染桥告警、移动 FFI 对齐检查、内核 GPU 帧包请求键构造与显示预算缓存键读取；未改渲染数学、导出或 PNG/读回/HDR/软件参考路径。

## 变更

### 1. 错误封装与日志补全

- `host-error-log.mjs` 补齐此前调用后会被静默丢弃的固定操作键：`plugin-storage-evict`、`peer-merge-commit`；并新增 `native-render-transport`、`native-render-binary`。
- `native-render.mjs` 的两处 `console.warn` 改为共享有界主机错误上报器，保留单行输出、5 秒窗口抑制与可选本地 `host-errors-v1.json` 追踪。
- 客户端启动预览读取/保存、自动化 bootstrap 与编辑历史预热失败改用 `local-diagnostics.ts` 中共享的 `createBoundedFailureReporter`：
  - 控制台只输出一条有界摘要（无栈/换行/路径原文）；
  - 通过现有 `recordLocalError` 写入分类代码与请求编号；
  - 不再直接 `console.warn` 完整 Error 对象。
- `host-error-log.test.mjs` 增加源码扫描用例：任何桌面主机字面量操作键若不在共享词表中即测试失败。

### 2. 大批量清理、缓存切换与长会话回收

- `local-store.ts`：
  - `localPurge` 直接按 id 读取目录条目，避免先全表 `localList()`；
  - `localEmptyTrash` 改为单个 IndexedDB 事务批量删除文档、目录行、历史版本与匹配的会话指针，不再对每个回收站条目重复打开数据库与全表扫描；
  - 删除历史版本使用范围 `getAllKeys`，避免一次读取二进制快照体。
- `home-artboard-preview.ts` 对同一 `(id, revision)` 的并发 Home 预览请求合并为一次文档读取与渲染；带 `AbortSignal` 的调用保留原取消语义。
- `desktop-session.ts` 的 `dispose()` 补齐 `sourceBindings`、`sourceReadonly`、`sourceSavedGeneration`、`sourceDirtyDocuments`、`externalChangedDocuments`、`editedDocuments`、`localDrafts`、`discardedDrafts` 清理，长会话销毁后不残留文档关联状态。

### 3. Rust 引用/借用、零拷贝与跨语言 FFI 对齐

- `design-kernel/src/gpu/packet.rs`：
  - GPU 帧包请求构造不再将整棵 semantic JSON 深拷贝到 `compiler_fields` 再编译，而是先提取帧资源/布尔选项/请求键，再把已拥有对象移除 `frameResources`/`gpuDensePaint` 后直接交给编译；
  - 请求键与帧键共用 `fields_request_json` 一次序列化结果；`reuse` 改为借用 `&str` 键与帧资源引用，去掉每次命中前的 `key.clone()`；
  - 保留缓存键字节格式、帧序号与输出包字节不变；`gpu::packet::tests` 26 项全部通过。
- `design-kernel/src/renderer.rs` 的 `exact_display_exceeds_budget` 在缓存命中路径只比较借用字段，不再每帧克隆 `options.page_id` 构造缓存键；仅缓存未命中时构造成本键。
- `design-mobile-ffi/src/lib.rs` 与头文件约定补齐不透明 `FutureoxMobileSession*` 句柄的自然对齐检查：`destroy` 对错位句柄无操作，其余入口返回 `FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT` 或 `node_count` 返回 0，在解引用前 fail-closed；`abi_layout.rs` 新增错位 session 句柄回归用例。
- 重新核对了既有 C/Rust 布局断言（`RawOutlineCmd` 28 字节/4 对齐、mobile policy/camera/touch 尺寸与偏移）和 `verify-mobile-bindings.mjs` 的 C++/Swift/Zig 交叉检查；未发现新的布局漂移。

## 验证

以下命令均在本次 worktree 与 `desktop-dev` 产物上运行。

```sh
bun run --cwd frontend/design-client typecheck
bun run --cwd frontend/design-client test:render-contracts
cd frontend/design-client && bun run test -- --run \
  src/local-diagnostics.test.ts src/local-revisions.test.ts src/bounded-error.test.ts \
  src/home-artboard-preview-cache.test.ts src/home-artboard-preview.test.ts src/workspace-pager.test.ts
cd frontend/design-client && bun run test -- --run \
  src/library-chrome.app.test.tsx src/startup-preview-lifecycle.test.tsx \
  src/desktop-session-warm-switch.test.ts src/concurrency-editor-and-save.test.ts
cd frontend/design-desktop && node --test \
  test/host-error-log.test.mjs test/native-render-lifecycle.test.mjs \
  test/native-render-shm.test.mjs test/plugin-storage.test.mjs \
  test/recent-documents-persist.test.mjs test/recent-documents-windows.test.mjs \
  test/skills-host-state-cache.test.mjs test/skills-host-locale-3419.test.mjs \
  test/desktop-security-persistence-2765-2767.test.mjs test/main.test.mjs
node scripts/verify-mobile-bindings.mjs --json
cd design-studio && cargo test -p futureox-design-mobile-ffi --profile desktop-dev
cd design-studio && cargo test -p futureox-design-kernel --profile desktop-dev gpu::packet::tests --lib
node scripts/check-repo-contracts.mjs
node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs
node scripts/check-ratchets.mjs
```

结果：

- `tsc --noEmit` 通过；`test:render-contracts` 131 项通过。
- 客户端定向测试：`local-diagnostics` 2 项、`local-revisions` 5 项（含批量清空/单条清理回归）、`home-artboard-preview` 2 项（含并发读取/渲染合并）、`home-artboard-preview-cache`/`bounded-error`/`workspace-pager` 通过；另 4 个 App/启动/会话/并发测试文件 14 项通过。
- 桌面主机定向测试 144 项通过（含 host error 词表扫描、native-render 生命周期/共享内存、插件存储、近期文档、skills、安全持久化与 main 流程；依赖已构建 `futureox-design-agent` 测试二进制的独立外部集成用例未在本环境提供）。
- Rust：mobile FFI 单元 6 项、`abi_layout` 3 项（含新增错位 session）、`leak_accounting` 1 项通过；GPU packet 26 项通过；`desktop-dev` 构建成功且未新增编译告警（原有告警沿用基线的 `design-model` 等）。
- `verify-mobile-bindings.mjs --json`：host C++、Swift typecheck、Zig Android 3 目标 JNI/头文件共 8 项检查全部通过，0 跳过。
- 仓库契约 0 violations；契约/测试入口 28 项通过；ratchet 结果与基线既有 19 项违规一致（未新增文件行数预算、空 catch、`vi.stubGlobal` 或未注册错误码；`App.tsx`、`main.mjs` 等既有超限文件行数未增加，`renderer.rs` 行数由 8713 变为 8712，`desktop-session.ts` 为 2995 < 3000，`packet.rs` 为 2489 < 3000）。

真实 Electron 连续操作（macOS arm64 Metal，`desktop-dev`）：

```sh
node scripts/run-desktop-review.mjs \
  --candidate=<worktree> \
  --case=siblings-figma --case=siblings-sketch \
  --case=workspace-opening-figma --case=workspace-opening-sketch \
  --case=layout-shortcuts \
  --json-out=<result.json>

node frontend/design-desktop/test/check-e2e-product-regression.mjs --output=<result.json>
```

- `DESKTOP_REVIEW status=PASSED scope=single-local-desktop`，5/5 用例通过。
- 产品回归 `status=passed`，`stepsPassed=5`，`pageErrors=0`，`fixturesUnchanged=true`（冷启动/隔离 profile、.fig 与 .sketch 导入与高缩放、画布绘制/移动/Inspector/Auto Layout/撤销重做/AI 停靠、SQLite 自动保存与完整重启重开、原生导出与回读）。

## 边界说明

- 移动 FFI 的对齐与泄漏检查为 Rust/宿主工具链侧验证；未在真实 Android/iOS 设备上运行。
- 未在 Windows/Linux 实机运行 Electron 实窗用例；未对 GPU 帧包键构造改动做配对帧时微基准，结论限于正确性与分配消除。
- 真实 Electron 验证覆盖 macOS arm64 Metal WebGPU；存储批量清理回归使用 IndexedDB 协议替身，不能替代浏览器持久化/崩溃一致性验收。
