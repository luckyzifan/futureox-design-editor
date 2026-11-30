# 2026-11-30 Linux 签名 sidecar 的自动保存故障

本轮只验收 [#86](https://github.com/luckyzifan/futureox-design-editor/issues/86) 里可以在这台 Linux 机器上执行的签名包故障：保存中退出、存储失败、重开最后一次一致版本、升级失败后重试，以及原件字节不变。渲染门槛 G0–G9 是 `NOT_APPLICABLE`。没有启动 Electron 窗口，没有构建或运行 macOS、Windows 安装包。

`releaseAcceptance` 保持 `not_closed`。`confirmedRuntimeFault` 为 false。`formalRelease` 为 false。这次的 RSA-SHA256 是本机为该 release sidecar 包生成的分离签名，不是 macOS codesign、公证或 Windows Authenticode。

## 主机与构建

| 项 | 值 |
| --- | --- |
| 系统 | Ubuntu 24.04.5 LTS，Linux 6.12.113+，x86_64 |
| Node | v22.23.4 |
| Rust | rustc 1.99.1（`58cf8f9c3`，2026-10-13），`cargo build --locked --release` |
| 源提交 | `8612ecd4b427719e3b88f011f9fc0fc759795b54` |
| 二进制 | `design-studio/target/release/futureox-design-desktop-backend`，ELF x86-64 |
| sidecar SHA-256 | `1ed7b01eca01aa004975b0e91bbee241c21a6466f52e6691a709e2773c029162` |
| 包 | `futureox-design-linux-x64-sidecar.tar`，只含 `sidecar/futureox-design-desktop-backend` |
| 包 SHA-256 | `4253d20ec916a369fa05dc62ba57dd1d5ee328526090c5954a6406d938bb56c3` |
| 声明 SHA-256 | `82346c167b9c18af766ce1cb64f706670484213e9507505ad5ba6e987125fc43` |
| 公钥 SHA-256 | `061c4ccc722c3d1c4337267946b79822e93106b6e5d0dc8178ea3aa8b934c66e` |

满盘用例把工作库放在 `sudo -n mount -t tmpfs -o size=8M` 的私有卷上，并把该卷写到 `fs2` 报告的可用字节为 0。恢复目录和导入原件放在普通磁盘上。测试结束时没有留下这块 tmpfs。

## 命令

```bash
cargo build --locked --release --manifest-path design-studio/Cargo.toml \
  -p futureox-design-desktop-backend --bin futureox-design-desktop-backend
node frontend/design-desktop/scripts/signed-package-autosave.mjs keygen --output=/tmp/futureox-signed-autosave-8612ecd4/keys
node frontend/design-desktop/scripts/signed-package-autosave.mjs pack \
  --sidecar=/absolute/futureox-design-desktop-backend \
  --output=/tmp/futureox-signed-autosave-8612ecd4 \
  --source-commit=8612ecd4b427719e3b88f011f9fc0fc759795b54 \
  --private-key=/tmp/futureox-signed-autosave-8612ecd4/keys/private.pem \
  --public-key=/tmp/futureox-signed-autosave-8612ecd4/keys/public.pem
node frontend/design-desktop/scripts/accept-autosave-recovery.mjs \
  --signed-package=/tmp/futureox-signed-autosave-8612ecd4/futureox-design-linux-x64-sidecar.tar \
  --signed-statement=/tmp/futureox-signed-autosave-8612ecd4/statement.json \
  --signed-signature=/tmp/futureox-signed-autosave-8612ecd4/statement.sig \
  --signed-public-key=/tmp/futureox-signed-autosave-8612ecd4/public.pem
node --test frontend/design-desktop/test/autosave-recovery-acceptance.test.mjs \
  frontend/design-desktop/test/signed-package-autosave.test.mjs
```

验收脚本先核对签名、包哈希和抽出的 sidecar 哈希，再把该 sidecar 交给故障测试。私钥没有进入仓库。

## 结果

模拟故障 22 项全部出现在通过名单里，`missingTests` 为空。进程退出码 0。其中库内 12 项与集成测试里未忽略的 12 项覆盖这些名字；集成测试另有 5 项默认忽略，避免没有 tmpfs 权限的运行被算成通过。

签名包上的 6 项由抽出的 release sidecar 执行，全部通过，用时 0.85 秒：

| 故障 | 结果 |
| --- | --- |
| 签名与 sidecar 字节一致 | passed |
| 保存中被 SIGKILL，重开修订 1，导入字节不变 | passed |
| 预留删除且卷可用空间为 0 时读到修订 2，写入返回 `WORKSPACE_STORAGE_FULL`，腾出空间后提交修订 3 | passed |
| 未回填日志在满卷上不应用，数据库与日志字节不变，腾出空间并去掉日志后重开修订 1 | passed |
| 已同步的恢复临时文件被采纳，半截临时文件不回滚已发布快照，导入字节不变 | passed |
| 恢复目录不可写时返回 `IO_ERROR`，已发布快照和导入字节不变 | passed |
| 升级被挡住时报告 `WORKSPACE_MIGRATION` 且 `user_version` 保持 5，去掉阻挡后同一二进制完成升级并重开 | passed |

同一份报告里，Electron 窗口故障注入、macOS 签名安装包和 Windows Authenticode 安装包都是 `not_run`。正式安装包的打开、导航、编辑、撤销、自动保存、关闭重开、原生导出和原件哈希步骤也仍是 `not_run`。`signedLinuxPackageFaults` 为 `passed`，`releaseAcceptance` 为 `not_closed`。

Node 合约 14 项通过：签名被改、包字节被追加、`formalRelease: true` 和非 linux 声明都不能通过。

## 未运行

- Electron GUI 里的保存中退出、磁盘满提示和升级提示。
- macOS `codesign`、公证、DMG 或 PKG 上的故障注入。
- Windows Authenticode、MSI 或 EXE 上的故障注入。
- 已发布的 `v0.0.0.1` 安装包。那份包的 sidecar 不是这次的 release 二进制。
