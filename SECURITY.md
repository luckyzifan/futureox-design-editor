# Security policy · 安全报告

[English](#english) · [简体中文](#简体中文)

## English

Futureox Design is a local editor. Reports that matter here are things such as a crafted file escaping its parser, an Electron boundary that grants the renderer more than the documented file and process limits, or a local automation bridge that acts without the permission the user turned on.

**Private vulnerability reporting is not enabled on this repository.** A public issue is the wrong place for a working exploit, a sample that triggers it, or credentials.

Until a maintainer enables private reporting, contact [@luckyzifan](https://github.com/luckyzifan) on GitHub with a short description and the version you ran. Do not attach the exploit or a live file in that first message. You can say which component is involved (`design-kernel`, the Electron host, import, or the local MCP adapter) and whether the issue needs a local file, the desktop shell, or the optional collaboration service.

The collaboration service is a different repository: [futureox-desgin-server](https://github.com/luckyzifan/futureox-desgin-server). Report service issues there, not as if they were editor bugs.

There is no bug-bounty program and no security email published for this repository.

## 简体中文

Futureox Design 是本地编辑器。这里值得报告的问题包括：构造的文件越过解析边界、Electron 给渲染进程超出文档所述的文件或进程权限、以及本地自动化桥在用户没有打开相应权限时仍执行操作。

**本仓库没有开启 GitHub 的私下漏洞报告。** 公开 Issue 不适合贴出可用的利用步骤、触发样本或凭证。

在维护者开启私下报告之前，请在 GitHub 上联系 [@luckyzifan](https://github.com/luckyzifan)，用几句话说明版本和现象。第一条消息不要附带利用代码或真实文件。可以说明涉及的部分（`design-kernel`、Electron 宿主、导入或本地 MCP 适配器），以及是否需要本地文件、桌面外壳或可选的协作服务。

协作服务在另一个仓库：[futureox-desgin-server](https://github.com/luckyzifan/futureox-desgin-server)。服务端问题请报到那里。

本仓库没有漏洞赏金，也没有公开的安全邮箱。
