# Futureox Design Figma plugin host (v1)

This host runs a documented subset of the Figma Plugin API against the open Futureox document. It is a local editor feature. It is not Figma and not a Figma account. The Plugins panel and MCP `use_figma` both run this host. `use_figma` is the Futureox tool of that name; it does not call the official Figma remote MCP service, and the MCP process does not eval the source.

## Run the sample

1. Open a design in Futureox Design.
2. Choose **插件** / **Plugins** in the header.
3. Choose **运行示例** / **Run sample**.

The sample is `frontend/design-client/src/plugins/sample/` (`manifest.json` + `code.js`). It creates a 320×140 frame named “Plugin sample”, fills it with `#3459d4`, and adds a white text layer “Futureox”. One or more undo steps labeled `Plugin: Labeled frame` remove it.

## Load a plugin folder or archive

Choose **载入插件文件夹** / **Load plugin folder** and pick a directory that contains a Figma-style `manifest.json` and the built JavaScript entry it names. Or choose **载入 .zip / .figma** / **Load .zip / .figma** in the Plugins panel. A `.figma` plugin file is a zip. The archive may nest the plugin in one folder. The loader reads `manifest.json`, the `main` script, and the UI files declared in the manifest. Other files are ignored. Paths must stay inside the plugin folder.

If the manifest has a `menu`, the panel lists those commands and runs the one you pick. `figma.command` is that command, or `undefined` when there is no menu.

The desktop app updates the native Plugins menu when its local `plugins` folder changes. It also scans the folder at startup and when the plugin panel opens. Installed folders without an ID get a stable local identity based on the folder. IDs written as JSON numbers must be positive safe integers. Larger IDs can be written as strings.

For a desktop folder or archive with a missing `main.js` entry, the loader can strip types from a same-directory `main.ts` file of up to 256 KiB. The resulting standalone script runs in QuickJS. A packaged JavaScript entry takes precedence. Packages with runtime imports, build dependencies, or TypeScript features that require transformation need a compiled JavaScript entry.

`frontend/design-client/src/plugins/sample-ui/` is a small UI plugin. Its `ui.html` posts `{ pluginMessage: { type: "create-label", text } }`. The host answers with `{ pluginMessage, pluginId }`.

- The desktop panel opens the page in a sandboxed Electron window with Node integration disabled and context isolation enabled. Direct network requests and remote subresources are blocked. Local `data:` and `blob:` images/fonts created by the plugin UI stay allowed, including hidden `showUI({ visible: false })` pages extracting colors from plugin-owned image bytes. Explicit `fetch()` calls can use the host's public HTTPS broker.
- The web panel runs the main script and reports that the plugin UI window is available in the desktop app.

Manifest rules:

- `api` must be `1.0.0`. `editorType` accepts `figma`, `figjam`, `dev`, `slides`, and `buzz`; `figjam` and `dev` cannot be listed together. The panel lists `figma` manifests in design and `dev` manifests in the Dev toggle. A Dev-only manifest opened from the menu runs in inspection, or in code generation when it declares `capabilities: ["codegen"]` and no `inspect`. A FigJam, Slides, or Buzz manifest is accepted and reports `editor_type_unavailable` when launched.
- `capabilities` may list `textreview`, `codegen`, `inspect`, and `vscode`. A `codegen` capability must declare `codegenLanguages`, and the first value is the language of a generate event. A valid `codegenPreferences` array is kept: `action` entries (with `propertyName` and `label`) render as buttons in the plugin panel's codegen section and dispatch `preferenceschange` to that plugin's sandbox; `select` and `unit` entries are validated and kept without a rendered editor. Local Text Review mode is not available: a manifest declaring `textreview`, or a launch with the `textreview` command, is rejected at launch with `unsupported_api` (`Text Review mode is not available in Futureox Design`).
- Dev inspection and code generation plugins can read the design, open a sandboxed UI and update their own plugin metadata. Design edits are denied.
- `documentAccess` is ignored. The open document is already local.
- `networkAccess` may name domains. Main-script `fetch` uses those origins. Desktop UI `fetch` accepts public IPv4 CORS GET and HEAD for declared HTTPS origins and wildcard subdomains. Each window allows 32 requests, up to four at a time and 1 MiB per response. UI path patterns and development domains do not grant access. UI requests carry no credentials and redirects are refused.
- `permissions` may be non-empty. They are not granted.
- `main` and `ui` paths are relative to the plugin folder. A string `ui` supplies `__html__`. A named map such as `{ "import": "import.html", "export": "export.html" }` supplies `__uiFiles__`; a `main` entry also supplies `__html__`. A manifest can declare up to 16 pages with a combined UTF-8 limit of 512 KiB.

## How a call reaches the document

Plugin JavaScript runs in QuickJS. The only bridge is a fixed set of host operations. Those operations call the shared editor automation API (`batch.apply` and the existing node, page, component, and boolean methods) and commit through `Editor.change`. There is no second document model. Each flush is one undo entry. A synchronous throw before the next flush drops the unflushed edits. The same rule applies when the script's completion promise rejects: QuickJS does not report that rejection as an eval error or a pending-job error, so the host reads the completion promise after pending jobs and declared host work finish. A rejection fails the run, the panel shows the message, and that turn's queue is discarded. Edits already flushed by `figma.closePlugin`, `figma.commitUndo`, `exportAsync`, or a read that flushes stay committed; earlier undo history is not rolled back. `figma.closePlugin` still flushes, then stops the script, including when it runs inside an async function. A rejection that is not the script's completion value (for example `void` around the async call, or a later expression) is not visible to this QuickJS build.

Desktop content security policy still has no `unsafe-eval`. The plugin UI window uses `connect-src 'none'`. Main-thread `fetch` reaches only domains declared in `networkAccess`. Node `getPluginData` / `setPluginData` is stored in the inert FD extension `design.futureox/plugin-data` and shares the undo step of that flush. A file that carries the extension cannot be appended into another document until the extension is removed; open it on its own to keep the data.

Desktop `figma.clientStorage` persists across launches of the same profile. Its promises wait for the local SQLite sidecar. Installed folders use the authorized folder and manifest ID as their identity. Archives use the digest of the loaded archive, so changing the archive creates a new storage identity. The browser keeps its existing client storage adapter. Old browser-only blobs are preserved and stay outside the desktop database because their originating package identity was never recorded.

Limits: main script 2 MiB, UI 512 KiB, plugin UI window load 10 seconds, guest heap 64 MiB, 8 seconds of guest execution without successful host progress (successful host calls and completed async host work extend the execution slice), a host-owned 30-minute per-turn ceiling, 20,000 host calls, and 10,000 nodes in one `findAll`. A codegen result carries at most 20 sections of 200,000 characters, and one request re-runs generate at most 8 times. Timers allow delays up to five seconds and share 64 pending slots. A turn can run up to 128 one-shot callbacks. Repeating timers have a 10 ms minimum period and allow up to 2,000 callbacks per plugin run. Stopping the plugin cancels pending timers.

`figma.ui.onmessage` follows Figma's single-handler semantics: assigning it replaces the previous callback, and the host never fans out messages to overwritten handlers. Controllers that invert or decode several selected image nodes asynchronously must either await each request/response serially or install one dispatch-table handler before posting parallel requests; per-node `Promise.all` handlers that reinstall `figma.ui.onmessage` race and can leave a request pending or deliver a reply to the wrong node (#5103).

## What a real .zip or .figma plugin can do

A typical community plugin can load from a folder or a zip, read and set the selection, create rectangles, ellipses, frames, text, and the other shapes in the table, import an SVG string, create an image from bytes and paint with its SHA-1 hash, export SVG, create local paint/text/effect styles and local variables, change fills, strokes, size, position, text, and auto-layout fields that are marked supported or partial, call `figma.showUI`, exchange `pluginMessage` with the iframe, use `figma.clientStorage`, write `setPluginData`, `fetch` a declared origin from the main thread, and finish with `figma.closePlugin`. One flush is one undo step labeled `Plugin: <name>`.

## Plugins compared

Source checked on 2026-11-02, not executed inside Figma:

- [destefanis/design-lint](https://github.com/destefanis/design-lint) (MIT, community Design Lint)
- [figma/plugin-samples](https://github.com/figma/plugin-samples) (official samples, including svg-inserter and vote-tally)
- [feathericons/figma-feather](https://github.com/feathericons/figma-feather) (Feather Icons)
- [basiclines/figma-content-buddy](https://github.com/basiclines/figma-content-buddy)
- [basiclines/figma-super-tidy](https://github.com/basiclines/figma-super-tidy)
- [kawamurakazushi/figma-sort-it](https://github.com/kawamurakazushi/figma-sort-it)
- [thomas-lowry/nester](https://github.com/thomas-lowry/nester)
- [thomas-lowry/sorter](https://github.com/thomas-lowry/sorter)

Those plugins need `createNodeFromSvg`, `findAllWithCriteria`, `primaryAxisSizingMode` / `counterAxisSizingMode`, `textAutoResize`, `textCase`, `textDecoration`, `documentchange`, local paint/text styles, `fillStyleId`, image hashes, and local variables. The host now covers that local subset, plus SVG `exportAsync` and main-thread `fetch` to a declared `networkAccess` origin. Design Lint’s remote styles, text-style font size, and team-library variables are still blocked. Feather Icons can insert a local SVG string. A fetch to its icon origin works only when that origin is declared; the UI frame still cannot connect.

Behavior follows the [Figma Plugin API](https://www.figma.com/plugin-docs/api/api-reference/) where a coverage row names a property. Differences stay in the notes.

## Still blocked

The members that exist but cannot complete here report a named error instead of `unsupported_api`: `figma.importStyleByKeyAsync` and `figma.importComponentByKeyAsync` reject with `library_unavailable`. Local grid styles use the document's `grid` shared-style kind and bind frames through `styleRefs.layoutGrids`, so they stay visible to the Inspector, automation and MCP; legacy plugin-data grid bindings remain readable. `figma.teamLibrary` reads an empty catalog only when the manifest declares the `teamlibrary` permission, and otherwise rejects with `permission_denied`. `figma.parameters` parses and validates manifest parameters and registers input handlers, but no parameter prompt is opened, so `input` never fires; a launcher that supplies values makes `run.parameters` available. `figma.annotations` reads local node annotations and categories in every mode; Design-mode plugins with edit access can write them, while Inspect and Codegen writes reject with a scope-limited `permission_denied` diagnostic. `figma.currentUser` is a frozen local identity, never a Figma account. `SceneNode.setRelaunchData` stores descriptions in the plugin-data extension and `getRelaunchData` reads them, but no property-panel button is rendered. `strokeStyleId` reads and writes local paint-style references; per-range text writes follow the rows below. `loadFontAsync` embeds desktop system-catalog families through `font.import` admission; it never downloads a font. Viewport center is the camera origin, not the visual center, and `scrollAndZoomIntoView` does not change zoom. Plugin data lives in FD extension metadata, so a document that has it cannot be appended into another file. `createImage` accepts 256 KiB of PNG, JPEG, or WebP. GIF bytes are refused. There is no collaboration server. Local Text Review mode is unavailable: manifests declaring the `textreview` capability or launched with the `textreview` command are rejected with `unsupported_api`, and `figma.on("textreview")` reports the same error instead of treating a normal run as full compatibility. This is not Figma and not a published-plugin catalog.

## Loading unbuilt Figma samples

A local folder or archive may point `main` at a build product that a fresh checkout does not contain. The host accepts `.js`, `.mjs`, `.ts`, and `.tsx` main paths and, when the declared entry and UI are missing, reads only a bounded candidate set: the declared directory, the folder root, `src/`, `plugin-src/`, and `source/`, using the same file stem (or `index`) with `.ts`, `.tsx`, or `.js`—including build directories such as `dist/`, `build/`, or `out/` mapping to `src/`—and conventional entry names (`plugin`, `main`, `code`, `index`, `app`, `entry`) when the declared stem is a generic build-output name; for a missing HTML page it checks the declared location, `src/`, `ui-src/`, `plugin-src/`, `source/`, `ui/`, and `src/ui/`. Nothing else in the folder is read.

The desktop compiles resolved TypeScript entries in an isolated worker with a 48 MB heap, a three-second limit, and a 256 KiB source limit. Electron 44 uses its built-in TypeScript transform. Standalone Node versions that only support stripping use the development dependency Amaro 1.1.11, the transformer version embedded in Electron 44. The transformed text is syntax-checked as a classic script and then executed by the same QuickJS runtime with the same prelude, 64 MiB guest heap, host-call budget, network policy, and document permission checks as a built bundle. The compiler never executes plugin code and does not receive document or network access. This does not grant extra sandbox authority.

Supported source forms are type annotations, interfaces, type-only imports, `as` assertions, enums, and namespaces. For runtime `import`/`export` module graphs the desktop host also runs a bounded source bundler in the same isolated worker: relative modules, bounded TypeScript path aliases (including common `@/` and `~/` source roots), JSON/CSS imports, and a small host-owned shim table for source-only catalog dependencies (`util`, `culori/fn`, `colorthief`) are folded into one classic script. Bundles are capped at 128 reachable modules, 4 MiB input, 256 KiB per module, and 1 MiB main / 512 KiB UI output. Not supported without a build: TSX/JSX (the type stripper does not lower JSX), arbitrary bare package imports, dynamic `import()`/`import.meta`, decorators, and malformed syntax. Those entries stay declared but report `PLUGIN_SOURCE_UNSUPPORTED` when opened; build the JavaScript named by `main` instead. A plain JavaScript fallback is syntax-checked as a classic script in the same worker, so runtime modules or malformed source also report `PLUGIN_SOURCE_UNSUPPORTED` rather than a raw QuickJS parser error. Browser-only zip loading has no type stripper or module bundler: use the desktop app, which supplies the bounded compiler/bundler, or ship the built JavaScript. On desktop, a fallback UI page's bounded relative `<script src>` entries (and an empty template with a sibling UI script, such as `ui.html` + `ui.ts`) are bundled inline into the UI HTML; unsafe paths fail closed and unsupported scripts leave the bounded HTML fallback in place. Browser-only `srcdoc` windows still cannot load relative scripts; the main script still runs.

When a Figma Discover catalog install downloads a GitHub source archive whose declared `main` or UI build product is absent, the desktop host checks bounded public GitHub release pages for a release ZIP archive from the same repository with the same manifest id and complete declared entry/UI. A matching built release is installed instead of the unbuilt source tree; if none is available and the bounded source fallback can produce classic entry/UI artifacts, the catalog installer materializes those declared build files into the staged package (keeping the bounded source files) so the installed plugin runs offline without a build. Previously installed catalog folders that still contain only unbuilt source use the same bounded bundler on read. Malformed or path-escaping main/UI sources fail closed and reject the catalog install. Release discovery never uses the document or caller input to widen hosts, downloads, or byte limits.

## API coverage

`supported` runs with the behavior below. `partial` runs, with the difference in the note. `unsupported` throws `unsupported_api` or is absent. The same list is in `frontend/design-client/src/plugins/rich-host/coverage.ts` and in the Plugins panel.

| API | Status | Notes |
| --- | --- | --- |
| `figma.createRectangle` | supported | Appended to the current page. Default size is 100×100. |
| `figma.createEllipse` | supported | Appended to the current page. Default size is 100×100. |
| `figma.createFrame` | supported | Appended to the current page. Default size is 100×100. |
| `figma.createSection` | supported | Appended to the current page. |
| `figma.createPolygon` | supported | Appended to the current page. pointCount defaults to 3. |
| `figma.createStar` | supported | Appended to the current page. pointCount defaults to 5. |
| `figma.createLine` | supported | Appended to the current page. Minimum thickness is 0.01 document units. |
| `figma.createText` | supported | Characters start empty. The built-in face is used until fontName is set. |
| `figma.createComponent` | supported | Creates an empty frame and converts it with component.create. |
| `figma.createComponentFromNode` | supported | Uses component.create. A non-container is wrapped by the editor. |
| `figma.createPage` | supported | Creates a page in the open document. Pass { name, makeCurrent }. |
| `figma.group` | partial | Same-parent nodes only. Bounds come from the editor group command, not Figma’s group algorithm. |
| `figma.ungroup` | partial | Ordinary group, frame, section, or boolean containers. Auto-layout and components reject. |
| `figma.union` | partial | vector.boolean.create. Operand order follows the editor’s bottom-to-top rule. |
| `figma.subtract` | partial | vector.boolean.create. Visible strokes and text reject. |
| `figma.intersect` | partial | vector.boolean.create. |
| `figma.exclude` | partial | vector.boolean.create. |
| `figma.getNodeById` | supported | Returns a node, a page, or null. Ids are document UUIDs, not Figma 1:2 ids. |
| `figma.currentPage` | supported | Get and set the editor’s active page. |
| `figma.currentPage.selection` | supported | Get and set the active page selection. |
| `figma.currentPage.appendChild` | supported | Reparents while preserving world position, then local x/y can be set. |
| `figma.currentPage.findAll` | partial | Walks at most 10,000 nodes by default (host-narrowable via `limits.findNodes`) and throws a structured `plugin_limit` error on overflow. The callback runs inside the plugin sandbox. |
| `figma.currentPage.findOne` | partial | Same host-configurable walk limit (default 10,000) as `findAll`. |
| `figma.root` | supported | Document name and page children. The root is not a frame. |
| `DocumentNode.documentColorProfile` | supported | Read-only LEGACY, SRGB, or DISPLAY_P3 profile derived from the local document color management configuration. Writes throw unsupported_api; managed spaces outside the Figma enum fail closed. |
| `figma.notify` | supported | Shows the editor status line and the plugin log. No toast UI. |
| `figma.closePlugin` | supported | Flushes pending edits, then stops the script. The message is returned to the host. |
| `figma.showUI` | partial | Accepts __html__, a manifest page from __uiFiles__, or an HTML string up to 512 KiB. The desktop panel opens a sandboxed window and injects standard --figma-color-* theme tokens when themeColors is true. |
| `figma.ui.show` | supported | Shows the plugin iframe after hide or showUI({ visible: false }). |
| `figma.ui.hide` | supported | Hides the iframe. The plugin keeps running. |
| `figma.ui.close` | partial | Hides the iframe. The plugin keeps running until closePlugin. show() can open it again. |
| `figma.commitUndo` | supported | Flushes the current turn as its own undo entry. Later edits in the same run are a new undo step. |
| `figma.editorType` | partial | "figma" in design and "dev" in the Dev inspection or codegen context. A FigJam, Slides, or Buzz manifest parses but reports that this editor has no such surface. |
| `figma.mode` | partial | "default" in design, "inspect" from the Dev toggle, and "codegen" for a Dev codegen launch. FigJam, Slides, Buzz, and Text Review launches are refused. |
| `figma.pluginId` | partial | The manifest id. It is not a published Figma plugin id. |
| `figma.command` | partial | The menu command the host launched, or undefined when the manifest has no menu. |
| `figma.fileKey` | partial | Always null. Local documents have no Figma file key. |
| `figma.mixed` | partial | A unique Symbol. Mixed corner radius and mixed text run properties read as this value. Assigning it throws. |
| `figma.ui.postMessage` | supported | Delivers a JSON value as event.data.pluginMessage. The frame also receives pluginId. |
| `figma.ui.onmessage` | supported | Called when the UI posts { pluginMessage }. Assigning a new handler replaces the previous one; it is not a listener list (use `figma.ui.on('message')` for additive listeners). Serialize multi-request async work or use one dispatch handler (#5103). |
| `figma.ui.on` | partial | Only the message event is accepted. |
| `figma.ui.resize` | supported | Updates the host frame size. It does not reflow the document. |
| `figma.loadFontAsync` | partial | Document families and Noto Sans SC weights (including Italic/Oblique styles) resolve immediately; on desktop other families load from the system catalog through font.import admission and missing or restricted fonts reject. Italic/oblique styles match italic catalog faces when installed and apply italic text runs; network fonts are not fetched. |
| `figma.listAvailableFontsAsync` | partial | Lists built-in weight styles, document families, and the host desktop font catalog (bounded to 4,096 deduplicated family/style entries). It never reads font bytes or fetches network fonts. |
| `SceneNode.id` | supported | Document UUID. |
| `SceneNode.name` | supported | At most 200 characters. |
| `SceneNode.type` | supported | RECTANGLE, ELLIPSE, FRAME, SECTION, GROUP, POLYGON, STAR, LINE, VECTOR, TEXT, SLICE, COMPONENT, COMPONENT_SET, INSTANCE, BOOLEAN_OPERATION, or PAGE. |
| `SceneNode.x` | supported | Parent-local translation x of the node origin, matching relativeTransform tx. |
| `SceneNode.y` | supported | Parent-local translation y of the node origin. |
| `SceneNode.width` | supported | Local width. Minimum 0.01. |
| `SceneNode.height` | supported | Local height. Minimum 0.01. |
| `SceneNode.resize` | supported | Sets width and height while solving child layout constraints (MIN, CENTER, MAX, STRETCH, SCALE) and re-anchoring reference bounds. |
| `SceneNode.resizeWithoutConstraints` | supported | Sets width and height directly without moving or scaling constrained children. |
| `SceneNode.visible` | supported | Authored visibility. |
| `SceneNode.locked` | supported | Locked nodes reject later edits, as in the editor. |
| `SceneNode.opacity` | supported | 0 to 1. |
| `SceneNode.isMask` | supported | Mask flag on Figma BlendMixin node kinds (not SECTION or SLICE). Setting true defaults maskType to ALPHA; a mask clips subsequent siblings in children/paint order. |
| `SceneNode.maskType` | supported | Reads ALPHA by default; writes ALPHA, VECTOR, or LUMINANCE (OUTLINE is accepted as the legacy VECTOR alias). Does not toggle isMask. |
| `SceneNode.rotation` | partial | Clockwise degrees around the node center. Skew is dropped when rotation is set. Scale is kept. |
| `SceneNode.relativeTransform` | partial | 2×3 matrix [[a, c, tx], [b, d, ty]]. Singular matrices are rejected. |
| `SceneNode.absoluteTransform` | partial | World 2×3 matrix from parent transforms. Stroke and effects are not included. |
| `SceneNode.absoluteBoundingBox` | partial | Axis-aligned page bounds of the node rectangle. Stroke and effects are not included. |
| `SceneNode.layoutAlign` | partial | MIN, CENTER, MAX, STRETCH, or INHERIT. Writes sizing.alignSelf. |
| `SceneNode.layoutGrow` | supported | 1 sets FILL and 0 sets FIXED along the parent container’s primary auto-layout axis (horizontal -> width, vertical -> height). |
| `SceneNode.blendMode` | partial | Mapped to the editor blend list, including PASS_THROUGH. Unlisted modes throw. |
| `SceneNode.fills` | partial | SOLID, GRADIENT_LINEAR, GRADIENT_RADIAL, GRADIENT_ANGULAR, GRADIENT_DIAMOND, and IMAGE. Any other paint throws on write and is returned as type UNSUPPORTED on read, so assigning the array back does not replace it with a solid. Gradient handles are an angle plus stops, not gradientTransform fidelity. |
| `GroupNode.backgrounds` | supported | Deprecated read/write alias of the node fills on group, frame, component, component set, and instance. Reads return [] when unfilled and the matching paints when filled. Pages expose a separate read-only canvas background. |
| `SceneNode.strokes` | partial | Same paint types as fills. A gradient or image stroke is not reported as SOLID. One strokeWeight is written onto every stroke. Unsupported paints throw on write and stay on the node. |
| `SceneNode.strokeWeight` | partial | Creates one black stroke when the node has none. |
| `SceneNode.strokeAlign` | partial | CENTER, INSIDE, or OUTSIDE. |
| `SceneNode.strokeCap` | supported | NONE, BUTT, ROUND, SQUARE, ARROW_LINES, ARROW_EQUILATERAL, TRIANGLE_FILLED, DIAMOND_FILLED, and CIRCLE_FILLED. |
| `SceneNode.strokeJoin` | partial | MITER, BEVEL, or ROUND. |
| `SceneNode.dashPattern` | partial | A list of dash lengths stored on the first stroke. |
| `SceneNode.cornerRadius` | partial | One number writes all four corners. Mixed corners read as figma.mixed. |
| `SceneNode.topLeftRadius` | supported | Independent corner radius. |
| `SceneNode.topRightRadius` | supported | Independent corner radius. |
| `SceneNode.bottomRightRadius` | supported | Independent corner radius. |
| `SceneNode.bottomLeftRadius` | supported | Independent corner radius. |
| `SceneNode.effects` | partial | DROP_SHADOW, INNER_SHADOW, LAYER_BLUR, BACKGROUND_BLUR, PROGRESSIVE_BLUR, GLASS, NOISE, and TEXTURE. Other effects throw. |
| `SceneNode.constraints` | partial | MIN, CENTER, MAX, STRETCH, and SCALE. Setting constraints clears authored reference size. |
| `SceneNode.clipsContent` | supported | Frame clip flag. |
| `FrameNode.layoutMode` | supported | NONE, HORIZONTAL, VERTICAL, or GRID. |
| `FrameNode.gridColumnCount` | supported | Gets and sets the column count (1–64) on a GRID layout frame and updates `gridColumns` track length. |
| `FrameNode.gridRowCount` | supported | Gets and sets the row count (1–64) on a GRID layout frame. |
| `FrameNode.gridColumns` | supported | Gets and sets column tracks (`FIXED`, `FLEX`, `HUG`, or CSS track template strings) on a GRID layout frame. |
| `FrameNode.gridRows` | supported | Gets and sets row tracks (`FIXED`, `FLEX`, `HUG`, or CSS track template strings) on a GRID layout frame. |
| `FrameNode.itemSpacing` | partial | Main-axis gap. Set layoutMode first when the frame has no layout. |
| `FrameNode.paddingTop` | partial | Auto-layout padding. |
| `FrameNode.paddingRight` | partial | Auto-layout padding. |
| `FrameNode.paddingBottom` | partial | Auto-layout padding. |
| `FrameNode.paddingLeft` | partial | Auto-layout padding. |
| `FrameNode.primaryAxisAlignItems` | partial | MIN, CENTER, MAX, SPACE_BETWEEN, SPACE_AROUND, or SPACE_EVENLY. |
| `FrameNode.counterAxisAlignItems` | partial | MIN, CENTER, or MAX. BASELINE throws. |
| `FrameNode.layoutSizingHorizontal` | partial | FIXED, HUG, or FILL. Hug still has to satisfy the editor’s text or auto-layout rule. |
| `FrameNode.layoutSizingVertical` | partial | FIXED, HUG, or FILL. |
| `TextNode.characters` | supported | Replaces the whole string. Existing text runs are cleared. |
| `TextNode.fontSize` | supported | Document units, 1 to 4096. Not a screen pixel size. |
| `TextNode.fontName` | partial | Whole-node reads return the effective run font, or figma.mixed when ranges differ; range getters/setters share the same resolution and a whole-node setter clears run font overrides. Noto Sans SC styles (including Italic/Oblique) map to weights and italic runs. Other families resolve after loadFontAsync has embedded them (desktop catalog) or when the document already carries them. |
| `TextNode.textAlignHorizontal` | partial | LEFT, CENTER, RIGHT, or JUSTIFIED. JUSTIFIED requires the document schema that already accepts justify. |
| `TextNode.textAlignVertical` | partial | TOP, CENTER, or BOTTOM. |
| `TextNode.lineHeight` | partial | PERCENT, PIXELS, or AUTO. Stored as a unitless multiplier from 0.1 to 10. PIXELS divides by the node font size. |
| `TextNode.letterSpacing` | partial | PIXELS or PERCENT of the font size, stored as pixels from -1000 to 1000. |
| `EllipseNode.arcData` | supported | Finite radian endpoints, up to one turn, inner radius 0–1; stored as editable arc geometry. |
| `PolygonNode.pointCount` | supported | 3 to 128. |
| `StarNode.innerRadius` | supported | 0.01 to 1. |
| `SceneNode.parent` | supported | Parent node or page. |
| `SceneNode.children` | supported | Direct children in paint order. |
| `FrameNode.numberOfFixedChildren` | partial | Reads the topmost consecutive direct children with an explicit fixed-scroll marker retained by FIG import on a scrolling frame. Defaults to zero. Setting the property is unavailable. |
| `SceneNode.appendChild` | supported | Preserves world position. |
| `SceneNode.insertChild` | supported | Index addresses the current sibling list; the end position appends and only out-of-range indexes throw. |
| `SceneNode.remove` | supported | Deletes the subtree. |
| `SceneNode.clone` | partial | Clones the node graph in the same parent at the exact source coordinates and name, leaving the selection unchanged. A ComponentNode clone stays an independent COMPONENT definition instead of becoming a linked instance; an InstanceNode clone stays linked to its main component. The Sketch adapter keeps editor duplicate semantics for Layer.duplicate(). |
| `SceneNode.findAll` | partial | Walks at most 10,000 nodes by default (host-narrowable via `limits.findNodes`) and throws a structured `plugin_limit` error on overflow. |
| `SceneNode.findOne` | partial | Same host-configurable walk limit (default 10,000) as `findAll`. |
| `ComponentNode.createInstance` | supported | Local component only. No team library. |
| `figma.combineAsVariants` | partial | Combines one or more local main components into a component set. Honors the optional parent container and insertion index without leaving components at page root; remote components are unavailable. |
| `InstanceNode.masterComponent` | partial | Legacy read-only alias of mainComponent for local instances, returning the linked ComponentNode or null. No team library. |
| `ComponentNode.remote` | supported | Always false for local ComponentNode and ComponentSetNode; this host has no published team library components (#4724). Other nodes expose no `remote` property. |
| `InstanceNode.getMainComponentAsync` | supported | Resolves the local main ComponentNode of an instance; returns null for a detached or unresolved instance. No team library. |
| `InstanceNode.detachInstance` | partial | Detaches a resolved outer instance. A brand-new instance is committed before detach. |
| `PageNode.backgrounds` | partial | Reads a snapshot of the page canvas paint in the document color space. Assigning paints raises an unsupported_api error. |
| `PageNode.name` | supported | Renames a page. |
| `PageNode.insertChild` | supported | Current-list index for page-level children; preserves world position when reparenting. |
| `DocumentNode.insertChild` | supported | Current-list index for pages. Moves a page without changing the current page, page content, node ids, or geometry; only out-of-range indexes throw. |
| `DocumentNode.appendChild` | supported | Moves a page to the end of the document page list. |
| `figma.createImage` | partial | Accepts PNG, JPEG, or WebP bytes up to the host-owned 8 MiB cap (host-narrowable only). GIF is refused because the document does not admit a GIF data URL. The hash is the SHA-1 of those bytes, the same content id a .fig archive uses for images/<hash>. |
| `figma.getImageByHash` | partial | Resolves a SHA-1 hash from this session or from an image paint already stored on a fill or stroke. getBytesAsync reads those bytes. getSizeAsync supports PNG and JPEG. |
| `figma.createImageAsync` | partial | Fetches through the declared-domain main-script bridge and applies the same image format and host-owned 8 MiB limit as createImage. |
| `figma.createVector` | supported | Creates an actual empty editable vector on the current page. |
| `VectorNode.vectorPaths` | partial | Read and set directly editable local paths using the existing SVG path parser; a filled compound path can preserve several closed contours and holes, and open stroke-only contours use `NONE`. Branches, retained render-only geometry reads, multiple independently filled entries and open filled contours are not supported; writes reject rather than changing the artwork. |
| `VectorNode.vectorNetwork` | partial | Reads a local editable graph with vertex coordinates, cubic tangents and representable ordered fill loops. Use the async setter to replace the graph. |
| `VectorNode.setVectorNetworkAsync` | partial | Replaces the editable graph with up to 2048 vertices and 2048 segments and uses editor Undo. Coordinates are local and the editor refits the layer to the actual curves. Supports straight or cubic segments, acyclic graphs and one explicit, branch-free closed fill loop with the node's paints. Multiple fill loops, implicit closed fill, per-region paints, style IDs and per-vertex decorations are rejected. |
| `figma.viewport.zoom` | supported | Get and set camera zoom from 0.02 to 256 while preserving the true visible viewport center. |
| `figma.viewport.center` | supported | Get and set the world point at the true visible center of the host canvas viewport. |
| `figma.viewport.scrollAndZoomIntoView` | supported | Computes the union bounding box of the nodes and adjusts both viewport center and zoom to fit them cleanly. |
| `figma.clientStorage` | supported | getAsync, setAsync, keysAsync, and deleteAsync. JSON values, undefined, and Uint8Array. 5 MB per plugin by the official size rule, with a host ceiling of 10000 keys. Stored in this client and not undone with the canvas. |
| `figma.variables` | partial | Local collections and COLOR, FLOAT, STRING, and BOOLEAN variables, synchronous and asynchronous lookups, typed local aliases, and resolveForConsumer returning { value, resolvedType } with consumer-inherited modes. Mode ids are mode names. setBoundVariable supports width, height, opacity, characters, visible, fontSize, and itemSpacing. setBoundVariableForPaint returns a new SolidPaint carrying boundVariables for color or opacity with the variable's resolved default-mode value; writing the paint back persists the binding into the document bindings, so it survives save/reopen and undo (#4723). Remote libraries are unavailable. |
| `figma.variables.getVariableByIdAsync` | partial | Looks up authored variables in the open document. Invalid or absent local IDs resolve to `null`. |
| `figma.teamLibrary` | partial | A manifest that declares the `teamlibrary` permission reads an empty local catalog; without that declaration both calls reject with `permission_denied`. There is no cloud library. |
| `figma.payments` | partial | Read-only status is NOT_SUPPORTED. Commerce is unavailable. |
| `figma.parameters` | partial | Manifest parameters are parsed, validated, and rendered in the Plugins parameter input UI before launch so `figma.on("run")` receives user-entered parameter values. `on`/`once`/`off` input handlers are also invocable via `controller.suggestParameters`. |
| `figma.codegen` | partial | A Dev codegen launch delivers `generate` for the selected node with the first manifest `codegenLanguages` value and PIXEL preferences. `refresh` re-runs generate. Manifest `codegenPreferences` action entries render as buttons in the plugin panel's Generated-code section and dispatch `preferenceschange` ({ propertyName }) to that plugin's sandbox only; select and unit entries are kept but not rendered, and codegen stays read-only (#4705). |
| `textreview` | unsupported | Text Review mode is not available in Futureox Design. A manifest that declares the `textreview` capability or launches the `textreview` command is rejected with `unsupported_api`, and `figma.on("textreview")` reports the same error. |
| `figma.annotations` | partial | Reads local node annotations and annotation categories in every mode. Design-mode plugins with edit access can write node annotations and add annotation categories; Inspect and Codegen writes reject with `permission_denied` and a capability diagnostic without enabling ordinary design edits. Annotations and categories survive undo and FD reopen (#4976). |
| `figma.currentUser` | partial | A frozen local identity `{ id: 'local', name: 'Local user', color, photoUrl: null }`. There is no account or collaboration session, so the id is not a Figma user id. |
| `figma.util.rgb` | supported | Returns {r, g, b} with channels from 0 to 1. |
| `figma.util.solidPaint` | supported | SOLID paint from #RGB, #RRGGBB, #RRGGBBAA, or an {r, g, b} object. |
| `figma.on` | partial | The Plugins panel forwards selectionchange, currentpagechange, and local documentchange. Document events include created/removed subtree roots and changed properties for supported authored-node fields, up to 256 changes. The plugin’s own edits do not emit these events. A drop listener can be registered, but the host does not synthesize file-drop events. `figma.on("textreview")` reports `unsupported_api` because Text Review mode is not available. |
| `figma.skipInvisibleInstanceChildren` | supported | Honored by `findAll`, `findOne`, and `findAllWithCriteria` to skip invisible descendants inside component instances when true. |
| `setTimeout` | partial | One-shot and repeating timers accept callback arguments, cancellation, and delays up to five seconds. setInterval uses a minimum 10 ms period and a bounded per-run callback budget. |
| `console` | partial | log, info, debug, warn, error, and clear operate on the current plugin log, with bounded output. Arguments use a bounded safe fallback: host scene-node, page, style, variable, and collection proxies log as stable descriptors, and Symbol, BigInt, cyclic arrays or objects, null/undefined, throwing conversions, and non-string values never abort the plugin. |
| `fetch` | partial | Main-script fetch uses the manifest policy. Desktop UI fetch proxies public CORS GET/HEAD to explicitly declared HTTPS origins. UI requests are capped at 1 MiB and cannot send credentials or follow redirects. |
| `figma.loadAllPagesAsync` | supported | Resolves immediately; every page of the local document is always loaded. |
| `figma.getNodeByIdAsync` | supported | Async form of `getNodeById`. Missing ids resolve null. |
| `figma.setCurrentPageAsync` | supported | Async form of the `currentPage` assignment. |
| `figma.getStyleByIdAsync` | supported | Async form of `getStyleById`. Local styles only. |
| `figma.getLocalPaintStylesAsync` | supported | Async form of `getLocalPaintStyles`. Remote library styles are absent. |
| `figma.getLocalTextStylesAsync` | supported | Async form of `getLocalTextStyles`. |
| `figma.getLocalEffectStylesAsync` | supported | Async form of `getLocalEffectStyles`. |
| `figma.getLocalGridStyles` | partial | Lists local grid styles stored in `designSystem.styles` (kind grid), shared with the Inspector, automation and MCP. |
| `figma.getLocalGridStylesAsync` | partial | Async form of `getLocalGridStyles`. |
| `figma.createSlice` | supported | Creates a slice node on the current page. |
| `figma.importComponentByKeyAsync` | unsupported | Throws `library_unavailable`. Remote component keys need a published Figma library and this host has no cloud library. |
| `figma.importStyleByKeyAsync` | unsupported | Throws `library_unavailable`. Remote style keys need a published Figma library and this host has no cloud library. |
| `figma.createGridStyle` | partial | Creates a local layout-grid style in `designSystem.styles` (kind grid) with name, description and layoutGrids so it is shared with the Inspector, automation and MCP and survives save and undo. |
| `SceneNode.exportAsync` | partial | SVG markup bytes resolve inline. PNG, JPG, and bitmap PDF use the product CPU renderer at scales 0.1–4, with a host-owned bounded 12 MiB base64 transport cap (host-narrowable only). |
| `SceneNode.getPluginData` | supported | String values for this manifest id. A missing key returns "". Pages and the document root use the same methods. Stored in the fdCompatibility extension design.futureox/plugin-data and undone with the edit. |
| `SceneNode.setPluginData` | supported | Up to 50 keys and 10000 characters. An empty string deletes the key. The same limits apply to pages and figma.root. |
| `SceneNode.getSharedPluginData` | supported | Reads a namespace another plugin on this file could also read. Missing keys return "". |
| `SceneNode.setSharedPluginData` | supported | Writes a namespaced string on the node, page, or root. An empty string deletes the key. |
| `SceneNode.setRelaunchData` | supported | Stores up to 20 command descriptions with the document plugin data (surviving save and undo) and renders clickable Relaunch shortcut buttons in the Inspector. An empty object clears the data. |
| `SceneNode.reactions` | partial | Reads complete authored navigation reactions with supported transitions. Conditions, other actions, imported inert receipts, and writes are outside this projection. |
| `SceneNode.getRelaunchData` | supported | Reads descriptions written by `setRelaunchData`. Nodes with none return an empty object. |
| `SceneNode.boundVariables` | partial | Reads official VARIABLE_ALIAS shapes for scalar bindings written by setBoundVariable across width, height, opacity, characters, visible, fontSize, itemSpacing, padding, and corner radii, plus fills and strokes paint color/opacity/width. Writing fills whose paints carry boundVariables persists fill color/opacity bindings (#4723). |
| `TextNode.getStyledTextSegments` | partial | Reads UTF-16 ranges and groups equal adjacent styles. Supports fontSize, fontWeight, fontStyle, fontName, fills, fillStyleId, hyperlink, textDecoration, textCase, lineHeight, letterSpacing, paragraphSpacing, paragraphIndent, and textStyleId. |
| `figma.currentPage.findAllWithCriteria` | partial | Filters by types only, up to the host `findNodes` limit (default 10,000). `pluginData` criteria throws. |
| `figma.createNodeFromSvg` | partial | Imports the SVG through the editor SVG importer and returns the created root. Scripts, external URLs, and animation are rejected. A multi-root import is grouped. The import is its own undo step. |
| `figma.createPaintStyle` | partial | Creates a local paint style. name, description and paints can be set. No cloud library or style key. |
| `figma.createTextStyle` | partial | Creates a local text style. name, description, fontName, fontSize, lineHeight, letterSpacing, textCase, textDecoration, and paragraph spacing can be set. |
| `figma.createEffectStyle` | partial | Creates a local effect style. name, description and effects can be set. No cloud library. |
| `figma.getSelectionColors` | supported | Collects deduplicated visible fill/stroke paints and referenced local paint styles across the current selection and its descendants, bounded by the host findNodes limit. |
| `figma.getLocalPaintStyles` | partial | Lists local paint styles. Remote library styles are absent. Grouped and flat style names are returned verbatim (`group/name` or a flat name); the host never synthesizes a missing slash group or `undefined` (#4637). |
| `figma.getLocalTextStyles` | partial | Lists local text styles with each style's persisted or referenced `fontSize` instead of a hardcoded 16. |
| `figma.getLocalEffectStyles` | partial | Lists local effect styles. |
| `figma.getStyleById` | partial | Returns a local paint, text, effect, or grid style or null. Import by key is not available. |
| `figma.base64Encode` | supported | Encodes up to 8 MiB. |
| `figma.base64Decode` | supported | Decodes base64 text up to 12 MiB to bytes. |
| `FrameNode.primaryAxisSizingMode` | partial | FIXED or AUTO after layoutMode. AUTO preserves the authored Hug mode. Wrapped lines use the current main-axis size when laying out their children. |
| `FrameNode.counterAxisSizingMode` | partial | FIXED or AUTO after layoutMode. AUTO hugs the counter axis. |
| `FrameNode.layoutWrap` | partial | NO_WRAP or WRAP after layoutMode; legacy NONE writes are accepted. Wrapped lines use the current main-axis size and preserve the authored sizing mode. |
| `FrameNode.counterAxisSpacing` | partial | Wrapped-row gap. Set layoutMode first. null follows itemSpacing until an explicit number is written. |
| `FrameNode.counterAxisAlignContent` | partial | AUTO or SPACE_BETWEEN on wrapped auto-layout frames. |
| `SceneNode.layoutPositioning` | partial | AUTO or ABSOLUTE. ABSOLUTE sets sizing.absolute. |
| `SceneNode.minWidth` | partial | minWidth, maxWidth, minHeight, and maxHeight write sizing limits. null resets the default bound. |
| `TextNode.textAutoResize` | partial | NONE, WIDTH_AND_HEIGHT, HEIGHT, or TRUNCATE. TRUNCATE clears wrapping and does not clip glyphs. |
| `TextNode.textCase` | supported | ORIGINAL, UPPER, LOWER, TITLE, SMALL_CAPS, or SMALL_CAPS_FORCED (including text ranges and text styles). |
| `TextNode.textDecoration` | partial | NONE, UNDERLINE, or STRIKETHROUGH on the whole string. |
| `TextNode.paragraphSpacing` | partial | 0 to 10000. |
| `TextNode.paragraphIndent` | partial | -10000 to 10000. |
| `SceneNode.fillStyleId` | partial | Local paint style id, or null. No team-library styles. |
| `SceneNode.strokeStyleId` | partial | Local paint style id bound to strokes, or null. No team-library styles. |
| `SceneNode.textStyleId` | partial | Local text style id on text nodes, or null. |
| `SceneNode.effectStyleId` | partial | Local effect style id, or null. |
| `FrameNode.layoutGrids` | partial | Reads and replaces local square, row and column grids on frames and components, including automatic counts. Identical values preserve the shared style binding. Variable-bound grids are unsupported. |
| `FrameNode.gridStyleId` | partial | Local document grid style id bound through `styleRefs.layoutGrids`, or null. Frames only; legacy plugin-data bindings are still readable. |
| `TextNode.insertCharacters` | supported | Inserts UTF-16 characters on grapheme boundaries with optional `BEFORE` / `AFTER` style inheritance. |
| `TextNode.deleteCharacters` | supported | Deletes UTF-16 characters on grapheme boundaries while shifting subsequent `TextRun` offsets. |
| `TextNode.setRangeFontSize` | supported | Writes `fontSize` (1–4096) on `[start, end)` and `getRangeFontSize` reads it back (or `figma.mixed`). |
| `TextNode.getRangeAllFontNames` | partial | Lists distinct faces in first occurrence order for a nonempty UTF-16 range. Returns authored variation overrides, not unrecorded default axes from the font file. |
| `TextNode.setRangeFontName` | partial | Writes loaded family/weight on `[start, end)` and `getRangeFontName` reads it back (or `figma.mixed`). |
| `TextNode.setRangeFills` | partial | Writes `SOLID` fill color on `[start, end)` and `getRangeFills` reads it back (or `figma.mixed`). |
| `TextNode.setRangeTextDecoration` | supported | Writes `NONE`, `UNDERLINE`, or `STRIKETHROUGH` on `[start, end)` and `getRangeTextDecoration` reads it back. |
| `TextNode.setRangeTextCase` | supported | Writes `ORIGINAL`, `UPPER`, `LOWER`, `TITLE`, `SMALL_CAPS`, or `SMALL_CAPS_FORCED` on `[start, end)` and `getRangeTextCase` reads it back. |
| `TextNode.setRangeLetterSpacing` | supported | Writes `PIXELS` or `PERCENT` `letterSpacing` on `[start, end)` and `getRangeLetterSpacing` reads it back. |
| `TextNode.setRangeLineHeight` | supported | Writes `AUTO`, `PERCENT`, or `PIXELS` `lineHeight` on `[start, end)` and `getRangeLineHeight` reads it back. |
| `TextNode.setRangeHyperlink` | partial | Writes `http://`, `https://`, or `mailto:` URL targets (or `null`) on `[start, end)` and `getRangeHyperlink` reads it back. |
| `TextNode.setRangeFillStyleId` | partial | Reads the local fill style id through `getRangeFillStyleId` or `figma.mixed`; a full-range `setRangeFillStyleId`/`setRangeFillStyleIdAsync` applies a local paint style, while partial-range style ids throw `unsupported_api`. |
| `TextNode.setRangeTextStyleId` | partial | Reads the local text style id through `getRangeTextStyleId` or `figma.mixed`; a full-range `setRangeTextStyleId`/`setRangeTextStyleIdAsync` applies a local text style, while partial-range style ids throw `unsupported_api`. |

Local `.sketchplugin` bundles (`Contents/Sketch/manifest.json` + command scripts) are also accepted by the archive and folder loaders and execute inside the same offline QuickJS sandbox through a built-in `sketch` / `sketch/dom` / `sketch/ui` / `sketch/settings` compatibility shim. Legacy CocoaScript command callbacks also receive `context.command.identifier()` / `name()`, `context.selection.count()` / `objectEnumerator()`, `layer.name()` / `setName()` and `document.showMessage()`. Each script module runs with an isolated CommonJS-style `this` receiver, so skpm entries written as `var globalThis = this; globalThis['onRun'] = ...` resolve only their own declared handlers. Synchronous CocoaScript input methods such as `document.askForUserInput_initialValue` cannot block the sandbox and reject with an explicit `unsupported_api` error naming that method; use callback-based `sketch/ui` `UI.getInputFromUser` instead.
