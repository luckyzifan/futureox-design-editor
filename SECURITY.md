# Security policy

[Chinese (docs/zh)](docs/zh/SECURITY.md)

Futureox Design is a local editor. Reports that matter here are things such as a crafted file escaping its parser, an Electron boundary that grants the renderer more than the documented file and process limits, or a local automation bridge that acts without the permission the user turned on.

**Private vulnerability reporting is not enabled on this repository.** A public issue is the wrong place for a working exploit, a sample that triggers it, or credentials.

Until a maintainer enables private reporting, contact [@luckyzifan](https://github.com/luckyzifan) on GitHub with a short description and the version you ran. Do not attach the exploit or a live file in that first message. You can say which component is involved (`design-kernel`, the Electron host, import, or the local MCP adapter) and whether the issue needs a local file or the desktop shell.

The standalone Web editor and collaboration service live in a separate repository (`futureox-design-web`), not in this pure-local desktop repository. Report Web or collaboration service issues there, not as if they were desktop client bugs.

There is no bug-bounty program and no security email published for this repository.
