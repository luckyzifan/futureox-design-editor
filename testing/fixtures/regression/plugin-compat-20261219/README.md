# Real plugin compatibility fixtures

These files are verbatim extracts from open-source plugin samples, copied so the
plugin host can be tested against real manifests and entry points without a
network fetch. The upstream MIT licences are kept beside the fixtures.

| Fixture | Upstream | Commit | Files |
| --- | --- | --- | --- |
| `figma/piechart` | https://github.com/figma/plugin-samples/tree/main/piechart | `03131bef561eb25ee2b704e3b39e40acc70330e0` | manifest, code.ts, ui.html |
| `figma/create-rects-shapes` | https://github.com/figma/plugin-samples/tree/main/create-rects-shapes | same | manifest, code.ts |
| `figma/png-crop` | https://github.com/figma/plugin-samples/tree/main/png-crop | same | manifest, code.ts |
| `figma/svg-inserter` | https://github.com/figma/plugin-samples/tree/main/svg-inserter | same | manifest, code.ts |
| `figma/barchart` | https://github.com/figma/plugin-samples/tree/main/barchart | same | manifest, code.ts, ui.html |
| `community/figma-sort-it` | https://github.com/kawamurakazushi/figma-sort-it | `40ac606f5c99bc48b9d65e8071c802cb72ab6506` | manifest, code.ts |
| `community/nester` | https://github.com/thomas-lowry/nester | `5c23340ed7c1afbd7e53f3924bd706298e07b937` | manifest, code.js |
| `community/chroma` | https://github.com/kaleidocode-app/chroma/tree/1e054c6e2d967a919e805cabd3db59cf67713f30 | `1e054c6e2d967a919e805cabd3db59cf67713f30` | manifest, built code.js, MIT LICENSE |
| `community/reattach-instance` | https://github.com/renancamm/figma-reattache-instance | `3b4b1a8402397e788ecd87a9c0806e78c65c038b` | manifest, code.js |
| `community/component-to-page` | https://github.com/thomas-lowry/component-to-page | `e8f8c6222ef368774baf130f04826fae5a170dc3` | manifest, code.js, ui.html |
| `sketch/hello-world` | https://github.com/sketch-hq/sketchapi/tree/develop/examples/hello-world | `5e8981d07be030512b2f9db7765112843fb059a2` | built `plugin.sketchplugin` (manifest + bundle) |
| `sketch/text-utilities` | https://github.com/sketch-hq/sketchapi/tree/develop/examples/text-utilities | same | built `plugin.sketchplugin` (manifest + bundle) |
| `sketch/selection-changed` | https://github.com/sketch-hq/sketchapi/tree/develop/examples/selection-changed | same | built `plugin.sketchplugin` (manifest + bundle) |
| `sketch/date-time` | https://github.com/sketch-hq/date-time-sketchplugin | `3803aec919d893f2bf01675e4a61b3b6e70f850f` | locally built `plugin.sketchplugin` (manifest + bundle) |
| `sketch/resources` | https://github.com/sketch-hq/sketchapi/tree/develop/examples/resources | `5e8981d07be030512b2f9db7765112843fb059a2` | locally built `plugin.sketchplugin` (manifest + bundle + World.pdf) |
| `sketch/svgo-export` | https://github.com/sketch-hq/sketchapi/tree/develop/examples/svgo-export | same | locally built `plugin.sketchplugin` bundle; the 1240-file `node_modules/svgo` tree is replaced by a tiny deterministic CLI stub in this fixture |
| `sketch/paddy` | https://github.com/DWilliames/paddy-sketch-plugin | `6d2d3371bef49fa3cbfccc90bb60c6711320b899` | verbatim `Paddy.sketchplugin` and MIT `LICENSE` |
| `sketch/page-numbers` | https://github.com/gotomedia/Sketch-PageNumbers/tree/9328b97338af1c931f9dccad8cc8e73815dc4810 | `9328b97338af1c931f9dccad8cc8e73815dc4810` | verbatim `Page Numbers.sketchplugin` (manifest + `pagenumbers.cocoascript`) and MIT `LICENSE` |
| `sketch/layers-as-tile-pattern` | https://github.com/sketch-hq/layers-as-tile-pattern-sketchplugin/releases/tag/v1.0.3 | `v1.0.3` (archive SHA-256 `a6c9f830de510d271976a90cb3da7940167725a1d6fa811418efb29077442dcb`) | verbatim `plugin.sketchplugin` (manifest, built scripts, icon) |
| `sketch/library-replacer` | https://github.com/sketch-hq/library-replacer-sketchplugin/releases/tag/v1.0.3 | `v1.0.3` (archive SHA-256 `27b8986926a6319deef5bfc6caaab688acb634df7c2f511ebccc9cce34365b28`) | verbatim `plugin.sketchplugin` (manifest, built script, icon) |
| `sketch/artboard-title-creator` | https://github.com/sonburn/artboard-title-creator/tree/2b77c1fee9d1dc997544fd97431f29523768fb67 | `2b77c1fee9d1dc997544fd97431f29523768fb67` (archive SHA-256 `0ab678d8722940275c247cb2891f72374d2c4b4ef27556f32acbb1ccf9cfd77a`) | verbatim `Artboard Title Creator.sketchplugin` (manifest, script, icon) and MIT `LICENSE` |
| `sketch/isometry` | https://github.com/maxkonovalov/Isometry/tree/20dbf2fbf83f43451cf1182596bb62c0c642dbc6 | `20dbf2fbf83f43451cf1182596bb62c0c642dbc6` (archive SHA-256 `06564d0661b187b0fa256374e3ebee3311eec733809a830e9609a8ee41270210`) | verbatim built `Isometry.sketchplugin` (manifest + `__plugin.js`) and MIT `LICENSE` |
| `sketch/automate-sketch` | https://github.com/Ashung/Automate-Sketch/tree/4cc9ccf72052dc39f976ffdbc7aca3df2ada5738 | `4cc9ccf72052dc39f976ffdbc7aca3df2ada5738` (archive SHA-256 `66286945abc4cd556326eaccc99367367eac64476676a9b044d5a0b202afe271`) | verbatim `automate-sketch.sketchplugin` v96.3.20230530 (manifest, modules, commands, resources) and MIT `LICENSE` |

The Sketch examples were built locally with their upstream `skpm-build`
configuration (no source edits). The date-time example was built with
`NODE_OPTIONS=--openssl-legacy-provider npm run build`; its MIT licence is in
`sketch/date-time/LICENSE`. Only the output `Contents/Sketch/{manifest.json,*.js}`
is included. The Figma samples are the upstream TypeScript entries; the host's
bounded TypeScript stripper compiles them at load time, exactly as the desktop
load-folder path does.

The fixture licence files are `figma/LICENSE.md` (Figma plugin samples),
`sketch/LICENSE.md` (Sketch API examples) and each community plugin's `LICENSE`.
