# 动效音轨检测、Sidecar 混音预算与文字动效数值输入修复（#5981）

2026-12-24。基线 `origin/main` @ `59c464799`；在 macOS arm64（Apple Silicon）的隔离 worktree 中完成，未在真实 Electron 窗口、其他平台或真实 GPU 上验收。

## 改动

- **无 ID3 标签 MP3/MPA 帧同步与本地化报错**
  - `frontend/design-client/src/motion-audio.ts`：将 AAC ADTS 同步检测与 MPEG 音频帧头校验分开。MP3/MPA 按 11 位同步字、非保留版本、非零 layer 位（区分 ADTS AAC 的 layer `00`）、有效 bitrate/sample-rate 索引校验；支持无 ID3 标准帧（如 `ff fb 50 c4`、`ff fd 50 80`）、ID3v2 前缀（校验标签后帧头）与最多 4 字节前导零。新增 `MotionAudioError` 与中英文错误映射，`MotionAudioControls` 不再把裸英文 `Error.message` 拼进中文提示。
  - `frontend/design-desktop/src/ffmpeg-encode.mjs`：宿主 `motionAudioSource` 同步采用同一 MP3/MPA 帧头校验，保持渲染端与宿主的接受/拒绝集合一致。
  - 与 `design-studio/crates/design-model/src/animation_audio.rs:36-44` 交叉核对：Rust 侧验证无 ID3 的 11 位同步字（`0xFF` + `0xE0` 掩码）、最多 4 字节前导零与 ID3 前缀；上述合法无标签/ID3 文件均被 Rust 接受，TS 额外拒绝保留版本/layer/bitrate/sample-rate 字段，避免误报。
- **Sidecar 混音 WAV 预算对齐**
  - `design-studio/crates/design-runtime/src/ffmpeg_encode.rs`：将硬编码的 4 MiB（约 21.84 秒 48 kHz 立体声 16-bit PCM）上限替换为 `MAX_MIXED_AUDIO_BYTES = 600 * 48_000 * 4 + 1024`，覆盖 `mixMotionAudio`/轨道允许的最长 600 秒并保留规范 WAV 头与少量余量，仍为固定 DoS 上界，不读取调用方参数。
  - `frontend/design-desktop/src/ffmpeg-encode.mjs`：导出共享 `MAX_MIXED_AUDIO_BYTES`，`VIDEO_LIMITS.maxAudioBytes` 使用与宿主解码预算取小后的同一常量；24 秒侧车混音（约 4.6 MiB）不再被 4 MiB 拒绝。
  - `ffmpeg_encode.rs` 新增无需 ffmpeg 二进制的单元测试：构造规范 24 秒 / 600 秒 WAV 验证通过及超过 600 秒预算被拒绝；`ffmpeg-encode.test.mjs` 新增 24 秒混音经 sidecar 暂存与超限常量断言。
- **MotionTextControls 数值草稿与 Undo 状态**
  - `frontend/design-client/src/MotionTextControls.tsx`：新增 `MotionNumberInput` 本地草稿字符串（`type="text" inputMode="decimal"`），输入过程中保留空串与 `-`；有效且范围内的数值即时提交，失焦/Enter 钳制并提交，非法草稿恢复上次有效值，支持允许范围内的负数（如属性 `x` 键入 `-100` 不再变成 `20100`）。Escape 取消草稿。
  - 效果数组引用变化（含 Undo）时清理 `editIndex`；派生有效 `editingIndex` 后再计算「添加/更新效果」文案与 8 项禁用态，失效索引不再产生稀疏数组更新或卡死更新态；提交被拒绝时也清理编辑态。
- **单资产音频预算对齐，导入失败关闭**
  - `frontend/design-client/src/resource-budget.ts`、`frontend/design-desktop/src/resource-budget.mjs`：`maxMotionAudioBytes` 固定为 6 MiB（base64 为 8 MiB 字符），与 Rust `animation_audio.rs` 的 `MAX_ASSET_CHARS = 8 MiB`、`MAX_CLIP_CHARS = 24 MiB` 及 `design-kernel/src/animation.rs` 的文档 32 MiB 上限一致，避免 >6 MiB WAV 嵌入后毒化文档重开。
  - `motion-tracks.ts` 使用精确 base64 字符换算；`motion-audio.ts` 在读取后再次检查真实字节数与 base64 字符数，伪造 `File.size` 也会在解码前失败关闭。
- 测试：新增 `frontend/design-client/src/motion-audio-text-5981.test.tsx`（5 项），扩展 `frontend/design-desktop/test/ffmpeg-encode.test.mjs`、`frontend/design-desktop/test/resource-budget.test.mjs`、`frontend/design-client/src/resource-budget.test.ts` 与 `ffmpeg_encode.rs` 单测。

## 验证（真实命令与结果）

所有 Vitest 均为 `--maxWorkers=1`、逐个文件执行；cargo 均通过 `/tmp/fox-issues/with-cargo-lock.sh` 互斥锁运行。

- **基线（改动前，`origin/main @ 59c464799`）**
  - `frontend/design-client`：`wave-b3-motion-2680.test.tsx` 5/5、`motion-export-memory.test.ts` 7/7、`resource-budget.test.ts` 5/5、`resource-budget-enforcement.test.ts` 1/1 通过。
  - `node --test frontend/design-desktop/test/ffmpeg-encode.test.mjs frontend/design-desktop/test/resource-budget.test.mjs`：13 passed / 0 failed。
  - `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -j 2 -p futureox-design-runtime --lib ffmpeg_encode::tests`（经互斥脚本）：5 passed / 0 failed。
  - 新增用例在未改动源码上复现失败：无标签 MP3/MPA 帧头返回 `false`、`MAX_MOTION_AUDIO_BYTES` 随内存读取而非 6 MiB、中文 UI 出现 `The audio format does not match the file`、清空/输入负数草稿被弹回 `20`、Undo 后 `editIndex` 残留。
- **改动后**
  - `cd frontend/design-client && bun run test --maxWorkers=1 src/motion-audio-text-5981.test.tsx`：5/5 passed。
  - `src/wave-b3-motion-2680.test.tsx`：5/5 passed；`src/motion-export-memory.test.ts`：7/7 passed；`src/resource-budget.test.ts`：5/5 passed；`src/resource-budget-enforcement.test.ts`：1/1 passed；`src/motion-ae-parity-1220.test.tsx`：10/10 passed。
  - `node --import ./scripts/node-ts-local-resolver.mjs --test src/motion-preview.test.mjs`（`frontend/design-client`）：5 passed / 0 failed。
  - `node --test frontend/design-desktop/test/ffmpeg-encode.test.mjs frontend/design-desktop/test/resource-budget.test.mjs`：15 passed / 0 failed。
  - `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -j 2 -p futureox-design-runtime --lib ffmpeg_encode::tests`（经互斥脚本）：6 passed / 0 failed。
  - `bun run --cwd frontend/design-client build:kernel:reuse`（经互斥脚本）：`reused: true`，WASM 产物 37,207,888 字节（仅改动原生专用 `ffmpeg_encode.rs`，WASM 指纹未变）。
  - `cd frontend/design-client && bun x tsc --noEmit`：通过（0 错误）。
  - `bun run --cwd frontend/design-desktop build:host`：209 个宿主模块语法检查通过。
  - `node scripts/check-repo-contracts.mjs`：PASSED（0 violations）；`node scripts/check-ratchets.mjs`：PASSED（15 ratchets held or fell，行数预算满足）。

## 未验证 / 跳过

- 未运行完整 `frontend/design-client` Vitest 套件、完整桌面宿主测试、MCP 测试、`test:render-contracts`/`test:renderer-contracts`/`test:node-entries` 全套或完整 cargo workspace 测试。
- 未在真实 Electron 实窗中拖入真实 `.mp3`/`.mpa` 或导出 24 秒带音频 Sidecar MP4；相关验证为合成帧头、模拟文件/解码器、Node 宿主与 Rust 计划/预算单测。
- 未调用真实 ffmpeg 二进制做混音封装（本机未验证实际编码输出；`ffmpeg_encode.rs` 测试覆盖计划参数与规范 WAV 校验，不启动编码器）。
- 未验证真实 GPU、Linux、Windows 或打包版行为；未修改 Rust `animation_audio.rs`/WASM 内核（仅交叉核对其帧头语义并保持预算契约一致）。
