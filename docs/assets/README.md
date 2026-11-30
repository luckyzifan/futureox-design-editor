# README assets

Original pictures for the repository introduction. They illustrate the current desktop editor. They are not a performance result, a cross-platform acceptance record, or a comparison with another product.

## readme-banner.svg

An original vector cover using the existing Futureox mark, indigo palette, and path artwork. It is a brand illustration, not an application screenshot. It does not embed a third-party illustration or a font file.

为项目首页原创的矢量封面，沿用现有 Futureox 标识与靛蓝配色。它是品牌插画，不是应用截图。

## editor-demo.mp4

An 18-second H.264 recording of the live Electron window. It is not a slideshow, a mock, or a stitched set of stills.

GitHub's README renderer does not play a committed MP4 inline. A relative `video` tag is stripped, and image syntax points an `img` at the file. The file page for this MP4 does play it. An inline README player requires a `user-attachments` URL from the website editor. `POST /upload/policies/assets` with this environment's token returned HTTP 422, so that URL was not created.

What the clip shows, in order:

1. The local Home screen on a fresh profile.
2. A new empty design. The status chip reads CPU, with the app's own millisecond counter and a layer count.
3. The file menu item that opens the built-in exploration canvas (`打开示例画布`).
4. That canvas, from `demo()` in `frontend/design-client/src/model.ts`. The artwork is the repository's own sample.
5. A short pan, a zoom from 87.8% to 125%, selection of the star, and a drag. The inspector moves the star from X 85, Y 245 to X 165, Y 235. Width and height stay 125. The layers list and the fill chip stay on that star.

Export, Save As, and the packaged 0.0.0.1 installers are not in this clip.

### How it was captured

| | |
| --- | --- |
| When | 2026-11-29 |
| Source | `1820004f` on this machine, before the README commit |
| Machine | Cloud VM, Ubuntu 24.04.5 LTS, Linux 6.12.113+, x86_64, Intel Xeon, 4 CPUs |
| Display | TigerVNC X11 on `:1`, Xfce, 1920×1200 at 96 dpi |
| GPU | No `/dev/dri` and no Vulkan ICD under `/usr/share/vulkan/icd.d`. Chromium logged `WebGL2 blocklisted`. |
| App | `frontend/design-desktop`, Electron **44.7.0**, launched as `electron . --desktop-isolated-profile` after `bun run build -- --fast` |
| Build | Host Node.js v22.23.4 ran the build scripts. Bun 1.4.5. rustc 1.99.1. wasm-bindgen 0.2.130. Native profile `desktop-dev`. The WASM kernel was a release build. |
| Renderer | The running window stayed on the **CPU** path. `--core-cpu-only` was not passed. Hardware WebGPU did not come up on this machine. |
| Capture | `ffmpeg` `x11grab` of the Electron window, then cropped to the window. H.264, yuv420p, 1600×980, 30 fps, 18.2 s, about 315 KB. |

The project quick start still asks for Node.js 24+. This capture did not re-check that version; the scripts completed on the Node.js 22 that was already installed here.

The status chip's millisecond figure changed during the session. It is the app's own readout, not a measured frame time, and it is not compared with Figma, Sketch, or any other editor.

界面语言保持默认简体中文。

## workspace.png

Full window from the same recording, at 6.6 seconds: the exploration canvas just opened, both cards visible, zoom 87.8%, status chip on CPU. 1600×980.

同一段录像第 6.6 秒的完整窗口。

## star-edit.png

Full window from the same recording, at 16.6 seconds: the star is selected and has been dragged. Inspector shows X 165, Y 235, 125×125, fill FFF7E0. 1600×980.

同一段录像第 16.6 秒。星形已被选中并拖动。

## social-preview.png

A 1280×640 scale-and-crop of `workspace.png` for GitHub's social preview slot. It is the same real frame, not a separate illustration.

`PUT /repos/{owner}/{repo}/social-preview` returned HTTP 404 from this environment, and the repository homepage update returned HTTP 403. The image is committed so it can be uploaded in the repository settings by someone with admin access. The README also shows it.

由 `workspace.png` 等比缩放到 1280 宽后裁成 1280×640。本环境无法通过 GitHub API 把它设成仓库社交预览图。

## License

Original assets in this directory follow the [MIT License](../../LICENSE) with the project's own code. Fonts and other third-party resources inside the app keep [their own licenses](../../THIRD_PARTY_NOTICES.md).
