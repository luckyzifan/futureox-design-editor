# Third-party notices and release status

Futureox Design's original code is licensed under the MIT License; see
[LICENSE](LICENSE). This inventory preserves third-party terms; it does not
relicense third-party work or certify the complete distribution for release.

Full license texts are shipped in `frontend/design-client/public/licenses/`, copied
to production renderer `licenses/` by the build. `inventory.json` records installed
versions and notice hashes. Keep these texts with distributed copies.

## UI runtime

- Poppins 4.004 (`Regular`, `Medium`, `SemiBold`, `Bold`, `Italic`, `MediumItalic`, `SemiBoldItalic`, and `BoldItalic`): Copyright 2020 The Poppins Project Authors; SIL Open Font License 1.1. Unmodified font bytes, `OFL.txt`, `METADATA.pb`, and download hashes are shipped in `fonts/poppins/` (`fonts/poppins/sources.json`).
- Poppins 2.000 (`Regular`, `Medium`, and `Bold`): Copyright (c) 2014 Indian Type Foundry; SIL Open Font License 1.1 (`fonts/poppins/OFL.txt`). Unmodified upstream files from Google Fonts commit `c93ee27fc0` and their SHA-1 / SHA-256 digests ship in `fonts/poppins/v2.000/` (`fonts/poppins/v2.000/sources.json`) for exact FIG `fontDigest` selection.
- Inter 4.1 (`Regular`, `Medium`, `SemiBold`, and `Bold`) and Inter 3.19 variable font: Copyright 2016–2024 The Inter Project Authors; SIL Open Font License 1.1. Unmodified upstream fonts and notices ship in `fonts/inter/` (`LICENSE.txt`) and `fonts/inter/v3.19/` (`LICENSE.txt`), with exact archive URLs and SHA-256 hashes in `fonts/inter/sources.json`.
- ABeeZee 1.003 (`Regular` and `Italic`): Copyright 2011 The ABeeZee Project Authors, with Reserved Font Name `ABeeZee`; SIL Open Font License 1.1. Unmodified upstream fonts from Google Fonts commit `5bb28733cec313b63fbd415b574b5ae35c8aa8b8`, `OFL.txt`, and SHA-256 hashes ship in `fonts/abeezee/` (`fonts/abeezee/sources.json`).
- DejaVu Sans 2.37 and DejaVu Serif 2.37 (`DejaVuSans.ttf`, `DejaVuSerif.ttf`): Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved (Bitstream Vera license; DejaVu changes in public domain). Unmodified upstream fonts, `COPYRIGHT.txt`, and SHA-256 hashes ship in `fonts/dejavu/` (`fonts/dejavu/sources.json`).
- Additional Google Fonts Variable Families (SIL Open Font License 1.1; unmodified upstream files from Google Fonts commit `4662aa00aa3cbe69de11428b65ead922c2ab9683`, each paired with its own `OFL.txt` and `sources.json` containing SHA-1/SHA-256 digests): Roboto (`fonts/roboto/`), Open Sans (`fonts/opensans/`), Montserrat (`fonts/montserrat/`), Source Sans 3 (`fonts/sourcesans3/`), DM Sans (`fonts/dmsans/`), Plus Jakarta Sans (`fonts/plusjakartasans/`), Nunito (`fonts/nunito/`), Playfair Display (`fonts/playfairdisplay/`), Lora (`fonts/lora/`), JetBrains Mono (`fonts/jetbrainsmono/`), Roboto Mono (`fonts/robotomono/`), Oswald (`fonts/oswald/`), Work Sans (`fonts/worksans/`), Manrope (`fonts/manrope/`), and Raleway (`fonts/raleway/`).

- fflate 0.8.4: MIT; `licenses/fflate-LICENSE.txt`.
- fzstd 0.1.1: MIT; `licenses/fzstd-LICENSE.txt`.
- immer 11.2.14: MIT; `licenses/immer-LICENSE.txt`.
- kiwi-schema 0.5.0: MIT; `licenses/kiwi-schema-LICENSE.txt`.
- lucide-react 1.89.0: ISC; `licenses/lucide-react-LICENSE.txt`.
- react 19.3.1: MIT; `licenses/react-LICENSE.txt`.
- react-dom 19.3.1: MIT; `licenses/react-dom-LICENSE.txt`.
- scheduler 0.28.0: MIT; `licenses/scheduler-LICENSE.txt`.
- svg-pathdata 9.0.0: MIT; `licenses/svg-pathdata-LICENSE.txt`.
- `@xmldom/xmldom` 0.9.12: MIT; `licenses/xmldom-LICENSE.txt`.
- quickjs-emscripten 0.32.0, quickjs-emscripten-core 0.32.0, and `@jitl/quickjs-ffi-types` 0.32.0: MIT; `licenses/quickjs-emscripten-LICENSE.txt`.
- `@jitl/quickjs-wasmfile-debug-asyncify`, `@jitl/quickjs-wasmfile-debug-sync`, `@jitl/quickjs-wasmfile-release-asyncify`, and `@jitl/quickjs-wasmfile-release-sync`, all 0.32.0: MIT, including the QuickJS terms in the npm `LICENSE`; `licenses/quickjs-wasmfile-LICENSE.txt`.

The renderer imports `quickjs-emscripten`, whose package entry re-exports all four WASM variants. Packaged production builds retain those four `.wasm` modules, and `release-component-inventory.mjs` verifies each packaged `.wasm` byte digest against the locked npm tarball integrity in `public/licenses/inventory.json`.

Lucide's complete notice includes ISC and Feather-derived MIT terms and both
copyright attributions. The generic ISC package field does not replace that text.
Kiwi's npm installation omits a license file; its notice was obtained from the
upstream repository's LICENSE.md. Pinning upstream provenance to the precise
package source revision remains a release-verification task.

## Font and vendored code

- Noto Sans SC 2.004-H2: SIL OFL-1.1; `public/fonts/OFL.txt`, `public/fonts/source.json`, and
  `licenses/NotoSansSC-OFL.txt`. Copyright 2014-2021 Adobe; Reserved Font Name Source.
  Preserve the OFL and copyright notice, including with embedded or bundled fonts.
- Noto Sans TC 2.004-H2 (`public/fonts/NotoSansTC.ttf`), Noto Sans JP 2.004-H2
  (`public/fonts/NotoSansJP.ttf`), and Noto Sans KR 2.004-H2 (`public/fonts/NotoSansKR.ttf`):
  SIL OFL-1.1. The three files are the unmodified variable `NotoSans{TC,JP,KR}[wght].ttf`
  builds from https://github.com/google/fonts (`ofl/notosanstc`, `ofl/notosansjp`,
  `ofl/notosanskr`); version 2.004-H2, wght 100–900 with the Regular default instance.
  Copyright 2014-2021 Adobe; Reserved Font Name Source. The shared `public/fonts/OFL.txt`
  is byte-identical to each upstream OFL and covers all four families; SHA-256 digests and
  upstream URLs are recorded in `public/fonts/source.json` (`files`). Missing-font
  substitution selects the script-matched family (TC→Noto Sans TC/HK, JP→Noto Sans JP,
  KR→Noto Sans KR, SC→Noto Sans SC), and these faces embed only into documents that
  actually use them.
- moxcms 0.8.1 and 0.9.1: BSD-3-Clause OR Apache-2.0. The kernel depends on 0.9.1.
  `image` 0.25.10 pulls the patched 0.8.1 tree under `vendor/moxcms/`. The BSD
  and Apache texts of those two versions are byte-identical; both are preserved
  under `vendor/moxcms/` and `public/licenses/moxcms-*.txt`. No new license
  election is made.

- flo_curves 0.8.1: Apache-2.0; original license in `vendor/flo_curves/LICENSE`
  and `public/licenses/flo_curves-Apache-2.0.txt`. The local ray-collision ordering
  correction is documented in `vendor/flo_curves/PATCHES.md`.
- ttf-parser 0.25.1 retains its MIT OR Apache-2.0 license. Both upstream license texts and the
  GPOS PairSet fix are preserved under `vendor/ttf-parser/`.

## Release gates

`node frontend/design-desktop/scripts/release-component-inventory.mjs --release-dir=<electron packager directory> --require-package` reads the distributed inventory from that directory's bytes. Lockfile names are attribution for files and linked binaries inside the package, not the component list. It does not accept a signed installer. Across the current `Cargo.lock` (362 package entries), the normal dependency trees of the four packaged Rust binaries (`futureox-design-desktop-backend`, `design-render`, `design-prepare`, `futureox-design-agent`) across Linux x64, macOS arm64, Windows x64, and `wasm32-unknown-unknown` contain 279 third-party crates (including `futures-core` 0.3.34 linked by `futureox-design-agent`, and Windows-only `winreg` 0.56.0 used by the desktop backend), all 279 of which carry verified license texts under `frontend/design-desktop/third-party-notices/cargo/`. Ten publish an SPDX identifier and no license file in the crate archive: `profiling` 1.0.18 and `spirv` 0.4.0+sdk-1.4.341.0 record their exact upstream git texts and hashes in `source.json`, and eight macOS crates (`block2` 0.6.2, `objc2` 0.6.5, `objc2-core-foundation` 0.3.2, `objc2-core-graphics` 0.3.2, `objc2-encode` 4.1.0, `objc2-foundation` 0.3.2, `objc2-metal` 0.3.2, and `objc2-quartz-core` 0.3.2) carry `LICENSE.md` from the git revision in each crate's `.cargo_vcs_info.json` with URL and SHA-256 in `source.json` (naming the SPDX license and linking to the MIT, Zlib, and Apache-2.0 texts without substituting a generic body). `freetype` 0.7.1's `COPYRIGHT` is copied from the crate archive beside its MIT and Apache texts, and `freetype-sys` 0.19.0 ships `LICENSE-FREETYPE` beside its MIT text.

Installed development packages (`vite`, `vitest`, `typescript`, `esbuild`, `postcss`, `jsdom`, `lightningcss`, `@playwright/test`, `@electron/packager`, `amaro`, and their 204-package dev closure) are not shipped runtime code and are verified absent from `app.asar` and bundle source maps. The `electron` npm package is a downloader; the runtime that ships is the Electron 44.7.0 distribution (`LICENSE` and `LICENSES.chromium.html` staged in-bundle). When inventorying a single-host `--release` bundle (such as `darwin-arm64`), Linux and Windows platform-specific binaries are explicitly marked `NOT_RUN_ON_MACOS_HOST` while their Cargo dependency graphs and vendored Linux FFmpeg provenance are audited deterministically from locked manifests.

For historical published `v0.0.0.1` installers that predated in-package notice staging, `node frontend/design-desktop/scripts/release-notice-companion.mjs` generates and verifies a detached companion notice set (`index.json` + deduplicated `notices/<sha256>`) bound to the exact installer, ASAR, WASM, and native binary digests. `color_quant` 1.1.0, `fax` 0.2.7, `gif` 0.14.2, `tiff` 0.11.3, and `weezl` 0.1.12 carry their crate-archive license files in `third-party-notices/cargo/`.

The three `public/color-fixtures` images are synthetic output of `design-studio/crates/design-kernel/examples/color_assets.rs`. `PROVENANCE.json` records each file hash. The highlight images are project MIT text. `p3-red-icc.png` also embeds an ICC profile emitted by moxcms 0.9.1, whose BSD-3-Clause and Apache-2.0 texts ship with the package. `canvas-chrome-verify.html` and `sdf-shadow-verify.html` stay in the source tree and are withheld from the package: their shader text is a Figma transcription, and this repository does not have a redistribution license for it. See the release package note.

Reference fixtures are excluded from production assets, but remain in the source
repository and tests. Source publication still requires their ownership/permission
review. See `docs/UI_ASSET_PROVENANCE.md`, including unresolved derivation claims.
Do not remove required attribution when renaming internal implementation concepts.

## Retired Nomi artwork companion and Nomi AI chat/provider patterns

The previous optional sprite runtime and its artwork have been removed from the
current application source. Historical delivered archives retain their original
MIT license and attribution for Cookieboty/nomi-ai commit
`2d50d24dc0bae366d74918f90fe203e7a129a0b3`, copyright (c) 2026 Cookieboty and
contributors. This retirement does not change the terms of those archives.
No replacement artwork, upstream executable runtime, voice assets or model is
included in this pending replacement stage. See
`docs/NOMI_PET_INTEGRATION.zh-CN.md` for current scope and validation limits.

The built-in Figma AI Design Assistant (`design-studio/crates/design-agent/src/{presets,providers,stream,privacy,usage,router}.rs`,
`frontend/design-desktop/src/{design-agent-host,external-mcp-host,skills-host,memory-host,knowledge-host}.mjs`, and
`frontend/design-client/src/design-ai/{provider-presets.ts,mcp-tool-bridge.ts,slash-commands.ts,local-ai-store.ts,agent-loop.ts,design-changes.ts,design-system-extract.ts,ContextUsageRing.tsx,ToolTimeline.tsx,PermissionCard.tsx,ModelPickerPopover.tsx,MarkdownView.tsx,DesignChangesPanel.tsx,DesignAgentPanel.tsx,SettingsSections.tsx,AgentSettings.tsx,design-agent.css}`)
adapts provider/Coding Plan presets, cross-provider fallback routing, outbound
secret privacy redaction with streaming restoration, local usage/cost ledgers,
local design memory and offline BM25 knowledge base, monotonic on-demand tool
gating, multi-key failover, slash commands, external `mcp.json` danger
classification, and React multi-section Settings/chat/timeline/permission/diff/composer
UI styles from Cookieboty/nomi-ai commit `e615ff5377a996cccd03ea38889fea7beceb6463`
(MIT License, Copyright (c) 2026 Cookieboty and contributors). The complete MIT
license notice is shipped in `public/licenses/nomi-ai-MIT.txt` and recorded in
`public/licenses/inventory.json`.

## Desigma architecture and FIG geometry reference

The f64 vector geometry and shared FIG decoding refactor references Desigma
commit `bb09ba87b1b7e7246b5dfbf916d75e3f12abe870`,
https://github.com/deepfounder-ai/desigma (MIT OR Apache-2.0). The MIT notice
is retained in `public/licenses/desigma-MIT.txt` and its hash in the inventory.
Copyright (c) 2026 Deep Founder and the desigma contributors.

The reference separates render paths from editable networks and documents FIG
segment/tangent/region and path-command layouts. This project uses its existing
scene and renderer with f64 geometry, bounded decoding and source-preserving
storage; it does not embed Desigma's app or renderer. Desigma has no Sketch
importer in that revision; Sketch continues through this project's own codec.

## Bundled FFmpeg

The desktop package can include a separate linux-x64 `ffmpeg` executable under
`frontend/design-desktop/vendor/ffmpeg/linux-x64/`. It is FFmpeg 7.0.2,
GPL-3.0-or-later. SHA-256
`18b5fd65ba4de2754c548b6b3f38ec92fb8863b36f1b034d9175248aa78c3317`, build id
`c14244632ea1466c5ff03cc39da18022390ad696`, and the `ffmpeg -version`
configuration are in `linux-x64/source.json`.

`rebuild.sh` built that binary on 2026-11-10 from the tarballs in
`linux-x64/sources/`: FFmpeg n7.0.2, libvpx 1.15.2, and x264 commit
`b35605ace3ddf7c1a5d67a2eb553f034aef41d55`. No patches were applied. libx264 and
libvpx are linked into the executable. glibc and `libz.so.1` remain dynamic
system libraries. `--enable-gpl` and `--enable-version3` select
GPL-3.0-or-later. x264 is GPL-2.0-or-later and libvpx is BSD.

The earlier johnvansickle `7.0.2-static` executable is no longer shipped. Its
release-source index did not contain a matching source archive.

The binary is spawned by the Rust sidecar; it is not linked into Electron or
the design kernel. That spawn does not decide the license of the rest of the
application. License texts are `LICENSE.txt`, `BUILD.txt`, `COPYING.GPLv2`,
`COPYING.GPLv3`, `COPYING.LGPLv2.1`, `COPYING.LGPLv3`, `x264-COPYING`, and
`libvpx-LICENSE`. macOS and Windows paths are documented stubs and do not ship
a binary yet.

## RustCrypto SHA-2

The kernel uses the workspace `sha2` 0.11.1 dependency. The current lockfile
does not include `sha2-asm` 0.6.4, and native ARM builds no longer request its
old `asm` feature. The digest format remains unchanged. See `Cargo.lock` for
the resolved native and transitive dependency versions.
