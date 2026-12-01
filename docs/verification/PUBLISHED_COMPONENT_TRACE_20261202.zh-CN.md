# 已发布的三平台组件与 NOTICE 对照

2026-12-02 在 macOS arm64 从 GitHub 下载 `v0.0.0.1` 的 DMG、deb、Windows ZIP、校验和及发布验证记录。三个安装器绑定同一源提交 `58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0` 和 Git 树 `a2af8a70e5d79725a77318b8f6266846498c93e1`。DMG 在只读私有挂载中复制应用，deb 和 ZIP 解包到独立目录。随后复查 ASAR、WASM、原生文件、许可文本、关联载体和源码锁定版本。

| 目标 | 原安装器 SHA-256 | 实测组件行 | 已有包内 NOTICE 可追溯 | 需要补充归因 | 另有误带的验证 HTML |
| --- | --- | ---: | ---: | ---: | ---: |
| macOS arm64 | 730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec | 297 | 261 | 36 | 2 |
| Linux x64 | 092798551707d6c4016127afcded7404a37ada975a06262ae3b93a0877ff300c | 293 | 266 | 27 | 2 |
| Windows x64 | 921e1799445c31f9c521a63b825c0d2e69e0741b9e3d4d306fa2e920dcb0eaa1 | 304 | 277 | 27 | 2 |

## 可复现的问题

旧工具给每个 JavaScript 包都列了全部 90 个 JS 载体，组件主哈希还可能落在许可文本上。三个安装器的 renderer 源图都在包内。按实际生成代码的映射段重新追溯，每个平台的 16 个 npm 包有 27 个包到 JS/CSS 输出的映射，另有 4 个通过锁定资源哈希识别的 QuickJS WASM。没有映射段的 source 名称和只有相同 NOTICE 的包均不能单独证明代码存在。6 个此前缺少来源的字体行也使用实际字体与许可文本的双哈希匹配冻结源输入。

当前主线 `c9cfa4d418c80ce6725175bbd0eaca8b66fac9b0` 另有真实失败。源码正则把 Sketch 面板用户文案中的 `from "${res.dataset.name}"` 当作 npm 导入，当前 release-profile macOS 目录包因此不能通过 `--require-package`。同一组包字节经修改前后脚本分别退出 1、0。新报告有 17/17 个有实际 JS 或 WASM 载体并有对应 NOTICE 的运行时包，以及 242/242 个有包内 notice 的第三方 Rust 包。实际应用 SHA 树为 `b9650295d1926dd2fe575239c1495c23d46b13ddce999019b5fe87736863e75f`。

## 历史包的补充材料

`release-notice-companion.mjs` 为 894 个平台组件行生成统一索引。其中 90 行需要额外来源证明，6 个误带的第一方验证 HTML 分开记录。补充材料共 9 份不同字节的文本。Rust 补充来源逐项匹配 crate、版本、SPDX、Cargo 归档校验和及上游文件 SHA。图标和色彩夹具需要命中源素材的实际字节与许可记录。macOS Electron 使用同版本、同架构的官方 ZIP，核对 npm 校验表、版本和两个实际分发的运行时资源，再读取其 Electron 与 Chromium 说明。objc2 系列保留上游原文及其指向许可条款的链接。

三平台补充命令退出 0，另行读取输出后校验 9 份文本成功。原安装器的严格包内检查仍分别报告 38、29、29 项许可或分类缺口。补充目录的索引把原缺口和额外证据并列保存，正式签名以及重新分发是否随附补充材料属于发布方验收。生成与复验入口见[发布包验收说明](../RELEASE_PACKAGE_ACCEPTANCE.zh-CN.md)。
