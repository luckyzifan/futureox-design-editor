# Figma-shaped MCP facade

This is a thin compatibility surface for AI clients that already drive Figma through MCP. It is not a second document model. Every tool calls the existing Design API (`frontend/design-client/src/automation/`). The shared registry still advertises only `design_*` tools. The eight core Figma-shaped names live in `frontend/design-mcp/src/figma-facade.mjs`; the remaining Figma catalog names live in `frontend/design-mcp/src/figma-remote-tools.mjs`. Both are translated back into that API.

The server does not evaluate plugin JavaScript in Node. `use_figma` requires `fileKey`, `code`, and `description` and runs that JavaScript on the editor's QuickJS Plugin API host, with the `figma` global. `loadAllPagesAsync`, `setPluginData`, and `createImageAsync` are rejected. A host may still inject `registerFigmaPluginBridge({ run })` or `startLoopbackFigmaMcp({ pluginBridge })`; that bridge is used instead of the editor host. Without either one the tool returns `plugin_host_unavailable` and the source is not read.

`fileKey` selects the open document. It is the document id with hyphens removed when that value matches `^[0-9a-zA-Z]{22,128}$`; otherwise it is the SHA-256 hex of `futureox-file-key` and the document id. `whoami` returns it. A different key is rejected and does not read another file.

Screenshots are `preview.capture`: a CPU raster of design content, not an application window, the GPU canvas, or a Figma cloud render. `get_screenshot` defaults `contentsOnly` to false, so the PNG is the node bounds with overlapping page content inside them. `contentsOnly: true` renders that node alone. `get_design_context` still asks for the isolated node. The default result is a loopback URL. Fetching it requires the same `Authorization: Bearer` grant as MCP. `enableBase64Response` also includes the PNG when it fits the MCP response. `width` and `height` are the PNG; `original_width` and `original_height` are the node bounds. `renderedSize` and `naturalSize` repeat those pairs.

`get_design_context` returns local React and Tailwind for the required node. The JSX is derived from `context.get`; it is not produced by a Figma cloud code generator, and this facade is not a drop-in Figma MCP server. `clientFrameworks`, `clientLanguages`, and `skillNames` are comma-separated strings. `clientFrameworks` filters stored Code Connect labels (`react` selects the `React` label); omitting it, or passing `unknown`, uses the stored Dev Mode mappings. `excludeScreenshot` omits the screenshot. `forceCode` returns React and Tailwind when the node is larger than one context page. Image fills become URL constants when the fill has an http(s) URI or the embedded bytes can be published on this loopback connection. Embedded URLs use the same bearer as MCP. Fields without a Tailwind equivalent are listed in `unmapped`. Node ids accept `1:2`, `I1:2`, `I1:2;3:4`, and `T1:2;3:4;5:6`, plus ids this server already returns (`1:2;3:4`, `T1:2:3`).


For full-code `get_design_context` scopes with more than 20 distinct embedded
image sources, the local facade preserves its existing source export cap and
omits those embedded source references. The primary text states the omission;
`embeddedImageOmission` reports the distinct source count, limit, reason and
recovery tools. Use `get_metadata` to find child IDs, then request smaller
`get_design_context` scopes (at most 20 distinct embedded images in each).
For example, request individual image-bearing layers where necessary. This
does not paginate the original result, does not change screenshot output,
and does not override local authorization, source-byte or other export limits.

## Connect

1. Open the design in the desktop app and enable local automation (read-only, or read and edit for `use_figma` and `open_document`).
2. The enable dialog’s JSON includes `endpoint`, `sessionId`, `token`, and, when the listener started, `figmaMcp.url`.
3. For the Figma-shaped stdio catalog, choose **Copy Figma-compatible stdio config** in the MCP connection and permissions panel. The JSON entry is named `futureox_design_figma` and runs the packaged `figma-cli.mjs`. **Copy stdio client config** continues to provide the full `design_*` catalog.

Stdio, using the same socket variables as the full catalog:

```sh
node /absolute/path/futureox-design-editor/frontend/design-mcp/src/figma-cli.mjs
```

Environment: `FUTUREOX_DESIGN_SOCKET`, `FUTUREOX_DESIGN_SESSION`, `FUTUREOX_DESIGN_BRIDGE_TOKEN`. Do not pass the token as an argument.

Loopback HTTP is `http://127.0.0.1:<port>/mcp`. The desktop starts this listener when automation is enabled. **Copy Figma-compatible HTTP config** includes its current URL and `Authorization: Bearer <token>`. If the desktop cannot load the adapter, run `frontend/design-mcp/src/figma-http.mjs` with the same variables. The standalone launcher prints the URL to stderr and keeps the token out of logs.

Cursor-style client config:

```json
{
  "mcpServers": {
    "futureox-design": {
      "url": "http://127.0.0.1:PORT/mcp",
      "headers": { "Authorization": "Bearer TOKEN" }
    }
  }
}
```

Codex-style stdio config uses `node` and `frontend/design-mcp/src/figma-cli.mjs`, forwarding the three environment variables. Do not commit the token.

The HTTP listener implements dual-era Streamable HTTP. Use the URL and bearer token from the active desktop automation grant. Native clients can omit the `Origin` header. When present it must match the listener origin.

- **Modern (`2026-07-28`)** is stateless per the current transport: `server/discover` and other modern requests need no `initialize` and no `Mcp-Session-Id`, and no session ID is minted. Every request carries the per-request `_meta` envelope and the standard `MCP-Protocol-Version`, `Mcp-Method`, and applicable `Mcp-Name` headers, validated against the body (`400` / `-32020` on mismatch, `400` / `-32022` for unsupported versions, `404` / `-32601` for unknown methods). Modern export resources live in one bounded listener-wide authorization context (up to 32 concurrent POSTs), not a protocol session.
- **Legacy (`2025-11-25`)** keeps its handshake and session lifecycle: a successful `initialize` returns a distinct `Mcp-Session-Id`; send it and the negotiated `MCP-Protocol-Version` on subsequent requests. `POST` accepts one JSON-RPC request or notification and answers with a JSON-RPC object (`application/json`). `GET` with `Accept: text/event-stream` opens one server-notification stream for that session; a second concurrent GET receives `409`. `DELETE` releases the session and ends its stream. The listener holds up to eight legacy sessions per grant and retires idle sessions after 30 minutes of inactivity (an open event stream keeps its session alive). Legacy session stores stay isolated from each other and from the modern context.

The listener stays loopback-only with Host/Origin checks and still requires the desktop `Authorization: Bearer` grant; it never opens unauthenticated read or write access. [MCP Streamable HTTP transport 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports) · [2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

Tool arguments may also assert the active local `sessionId`. Use the current `Mcp-Session-Id` for HTTP, or `FUTUREOX_DESIGN_SESSION` from the packaged Figma stdio config. The assertion is checked before the tool reads the document. Figma cloud session IDs do not select a Futureox document.

## Web editor

The browser page does not listen on a port and cannot host stdio. The in-app Design API buttons (context, check, export) still run inside the page. An external AI client needs the desktop bridge, either the listener the desktop starts or `figma-http.mjs` / `figma-cli.mjs` pointed at that bridge.

## Tools

| Tool | Design API | Notes |
|---|---|---|
| `get_metadata` | `page.list`, `node.find` | Requires `fileKey`. Omit `nodeId` to list pages as `<canvas>` elements. The first page that is not already a connected guid is `0:1`. `nodeId` accepts `1:2`, an instance id such as `I1:2` or `I1:2;3:4`, or a three-part `T` id such as `T1:2;3:4;5:6`, including URL hyphens. Those stored ids are spoken back unchanged. An unknown id in that form returns the page list. Any other `nodeId` is `invalid_params`. There is no input `cursor`. The XML has no selection preamble and no `hasMotion` attribute, and one page or subtree stops at 2000 nodes or the 256 KiB tool-response budget (omitting the redundant `nodes` array when needed and setting `truncated: true` if capped). |
| `get_selection` | `selection.get`, `node.get` | `[Futureox extension]` Active page and selection. At most 20 node summaries. Not a Figma tools-index name; listed by default. |
| `get_design_context` | `context.get`, `variable.list`, `style.list`, `preview.capture`, `raster.sourceAssets` | Requires `fileKey` and `nodeId`, including `1:2`, `I1:2`, and `T1:2;3:4;5:6`. Returns local React and Tailwind, not Figma cloud code. `clientFrameworks`, `clientLanguages`, and `skillNames` are comma-separated strings. `clientFrameworks` filters Code Connect labels; omit it or pass `unknown` for the stored Dev Mode mappings. `disableCodeConnect`, `excludeScreenshot`, and `forceCode` are booleans. A screenshot is included unless `excludeScreenshot` is true. Embedded image fills are read with `raster.sourceAssets` only when the page is not sparse and at most 20 distinct images can be paired. |
| `get_screenshot` | `preview.capture` | Requires `fileKey` and a Figma `nodeId`. PNG only. `maxDimension` defaults to 1024 and is an integer from 1 to 65536. The default result is a temporary URL and curl instructions; `enableBase64Response` also includes the PNG. `renderedSize` and `naturalSize` are separate. `contentsOnly: false` includes overlapping page content. |
| `get_variable_defs` | `variable.list`, `style.list`, `node.get` | Requires `fileKey` and `nodeId`. Variables and styles used on that node, including alias targets, style references (paint/text/effect/grid), and active literal style-level variable bindings on shared paint/text/effect styles. Installed library variables include `libraryKey` and `libraryName`. |
| `download_assets` | `preview.capture`, `vector.export`, `raster.sourceAssets` | Requires `fileKey` and `nodeId`. Up to 20 comma-separated Figma ids. The connected schema pattern is one id; this server also accepts the tools-and-prompts list. By default an explicit `defaultFormat` or `defaultScale` overrides that field of the node export settings; Figma's remote `download_assets` instead uses authored export settings first and treats these defaults as fallbacks only. Set `FUTUREOX_FIGMA_PRESET_FIRST=1` (or `true`) to opt into that vendor preset-first precedence locally; it is off by default and native `design_*` tools are unchanged. Omitted fields use the first png, jpg, svg, pdf, or pdf-vector setting, then png at scale 1. PDF bytes are the product CPU bitmap PDF. Returns temporary URLs for the renders, for up to 20 original JPEG, PNG, GIF, or WebP fills (`format`, `rawImagesTruncated`; no Figma imageHash), and for up to 20 SVG URLs from the local vector-subtree rule. All renders, raw images, and SVG assets in one call share one byte and entry cap bounded by the temporary asset store so earlier URLs in the same batch are never evicted; excess items stop publishing and report `truncated` / `rawImagesTruncated` / `svgAssetsTruncated`. A 1x render that does not use a node export scale is capped at 4096 px. |
| `use_figma` | editor Plugin API host | Listed when the session can edit. Requires `fileKey`, `code`, and `description`. Runs Plugin API JavaScript. `loadAllPagesAsync`, `setPluginData`, and `createImageAsync` are unsupported. |
| `open_document` | `workspace.open` | `[Futureox extension]` Listed when the session can edit and has a workspace write grant. Opens a saved local design and can end the automation session. Not a Figma tools-index name; listed by default. |
| `get_code_connect_map` | local Code Connect store, `node.get`, `selection.get` | Read mappings for `nodeId`, `nodeIds`, or the selection. Stale or invalid references are surfaced with `stale`/`invalid` flags. Empty results return `unsupported_remote_capability`. |
| `get_code_connect_suggestions` | local component identity, local Code Connect store | Suggest unconfirmed mappings and report unmapped local components without inventing a source; stale references are ignored. |
| `get_figjam` | none | Listed; every call returns `unsupported_remote_capability`. Futureox has no FigJam board model. |
| `get_motion_context` | `animation.list`, `animation.get`, `prototype.get`, `node.find` | Authored local clips, keyframes, derived CSS, and prototype interactions for `nodeId`. Not Figma timeline playback. |
| `get_shader` | local `shader.get` | Reads a bounded local authored WGSL shader definition (metadata, uniform parameters, optional source) when the session exposes `shader.get`; returns `not_found` for unknown local ids. Without `shader.get` every call returns `unsupported_remote_capability`. |
| `list_shaders` | local `shader.list` | Lists local authored WGSL shader fills/effects when the session exposes `shader.list`. This is document data, not the Figma cloud shader library; without `shader.list` every call returns `unsupported_remote_capability`. |
| `add_code_connect_map` | local component identity, local Code Connect store | Write scope only. Stores one mapping at the current document revision; never edits the design document. |
| `send_code_connect_mappings` | local Code Connect store | Write scope only. Confirms stored mappings at the same document revision; stale revisions return `stale_revision` and stale references return `not_found`. |
| `weave_list_tools`, `weave_get_tool_inputs`, `weave_run_tool`, `weave_get_tool_run_output`, `weave_cancel_tool_run`, `weave_upload_asset` | none | Listed for Figma clients. Public parameter names are advertised, including `recipeId` on `weave_upload_asset` and `numberOfRuns` 1–10 on `weave_run_tool`, and are not interpreted. Every call returns `unsupported_remote_capability`; this document session exposes no Weave account, credits, hosted recipe catalog, upload ticket, or run queue. |
| `weave_find_model`, `weave_run_model`, `weave_get_model_run_output` | none | Listed for Figma clients. Every call returns `unsupported_remote_capability`; this document session exposes no Weave-compatible model catalog, pricing, or prediction service. |
| `weave_request_report` | none | Connected Figma server only; not in the public tools-and-prompts index. Listed and returns `unsupported_remote_capability`. |
| `create_session` | `document.get` | Requires the open document `fileKey` and a 1–2000 character `description`. Returns that `fileKey` and the active local automation session as `sessionId`. A different key is `file_key_mismatch`. Not a Figma cloud file session. |
| `create_branch` | none | Connected arguments are `fileKey`, `branchName`, and optional `sessionId`. A well-formed call returns `unsupported_remote_capability` and creates nothing. Futureox has no branch or merge model. |

### Local catalog additions

These names keep the public Figma input schema. Write tools are listed when the session can edit; every handler rechecks scope. A read-only session lists only the read entries, matching the core facade's existing filtering.

| Tool | Design API | Local behavior |
|---|---|---|
| `whoami` | `document.get` (optional) | Local application identity: handle `futureox-local`, `email: null`, one plan `local::0`, seat `owner`, and the bound document. It is not a Figma account or OAuth grant. |
| `create_new_file` | `workspace.importCopy` | Saves a blank local Design document and returns `documentHandle`; it does not switch the editor. Only `editorType: design` exists locally; `figjam`, `slides`, and `figmake` return `unsupported_editor_type`. `planKey` and `projectId` are accepted for schema compatibility. `rootHandle` is the local workspace grant; `mutationId` is generated when omitted. Open the result with `open_document`. |
| `get_comments` | `review.list` | Reads local document reviews as threads with replies, positions, kind, and resolved state. `pageId`, `nodeId`, `resolved`, `threadId`, `offset`, and `limit` (1–100) work. Replies are bounded to 20 per thread and each text to 2,000 characters, with truncation flags. `author`, `mentionedUser`, `unread`, and `threadStarterOnly` return `unsupported_filter`; there are no Figma reactions, mentions, unread state, or image attachments. |
| `get_libraries` | `document.get`, `collection.list`, `variable.list`, `component.list`, `style.list` | Returns the single `local-document` library with its collections, variable count, component count, and style count. `offset` paginates the one-entry library list. Team, organization, Community, and cross-file libraries do not exist locally. |
| `search_design_system` | `document.get`, `variable.list`, `component.list`, `style.list` | Answers `queries` in order for `entity: component`, `variable`, or `style` by case-insensitive name match, at most 20 matches per query. Component matches include variant axes, property keys, and slot keys from the local main-component index. `includeLibraryKeys` adds `libraryKey: local-document`; `disableCodeConnect` is accepted for schema compatibility and has no effect; the local Code Connect map is not consulted by this search. |
| `get_context_for_code_connect` | `node.get`, `component.get`, `node.find` | Returns local component metadata: variants, component properties, slots, component-set identity, instance link, template keys, instance ids, and up to 100 descendant summaries. `codeConnect.available` is false; no template or mapping is generated. |
| `upload_assets` | `batch.apply` of `svg.import` and `node.create` | Imports up to 60 inline assets of at most 512 KiB each (896 KiB combined encoded payload per call so requests fit within the 1 MiB loopback HTTP request body limit). SVG `content` becomes editable vector layers. PNG, JPEG, GIF, or WebP `dataUrl` becomes a rectangle with the exact embedded image fill. Every item is validated before the first write. The call then submits one `batch.apply` with the revision read before that write. The editor commits every asset together or publishes nothing. A conflicting revision, reported by the Design API as `stale_revision`, does not leave an earlier asset from the same call committed. `nodeId`/`nodeIds` select a parent container, not an existing fill. `scaleMode` and `batchCommit` are accepted and do not split the upload into separate commits. A call without `assets` returns `inline_assets_required`; no upload URL is fabricated. |

`upload_assets` has no upload-URL phase. Both the advertised schema and runtime validation bound each inline asset to 512 KiB (≤ 700,000-character base64 `dataUrl`) and each request's combined inline payload to 896 KiB so valid calls fit inside the 1 MiB loopback HTTP body limit as well as the 8 MiB stdio and socket budgets.

### Listed remote-only tools

These names are visible in `tools/list` with their documented input schemas. Every call validates arguments first and then returns `unsupported_remote_capability` with `error.details.capability`, `error.details.hint`, and `error.details.docs`; no remote job, file, layer, credit charge, or resource URI is fabricated.

| Tool | Validation kept | Reason |
|---|---|---|
| `export_video` | `nodeId` xor `jobId`; `fps` 5–60; `quality` low/medium/high; `constraint` SCALE ≤ 10 or WIDTH/HEIGHT ≤ 4096 px; `ttlSeconds` 30–604800 | Not exposed through this MCP session. The desktop app renders timeline frames and encodes MP4/WebM with its bundled FFmpeg outside MCP. Use `download_assets` or `vector.export` for still assets. |
| `generate_figma_design` | `fileKey`, optional `captureId`, `nodeId` | No browser capture or live-site layer conversion. |
| `generate_diagram` | required `mermaidSyntax`, `name`; optional `fileKey`, `planKey` | No FigJam document type or Mermaid layout service. |
| `generate_image` | required `prompt`; optional `width`, `height`, `model`, `fileKey`, `nodeId`, `planKey` | No image model or AI-credit service. Import existing images with `upload_assets`. |
| `generate_vector_illustration` | required `fileKey`, `prompt`; `kind` icon/illustration; `width`/`height` 16–2048; optional `currentPageId`, `parentNodeId` | No vector generation model. Import existing SVG with `upload_assets`. |
| `html_to_figma` | required `fileKey`, `html`; optional `name`, `pageId`, `parentId`, `selector` | `document.import` explicitly rejects HTML and no HTML layout converter exists. |
| `send_code_to_figma` | required `fileKey`; optional `pageId`, `repairFrom`, `upload.archivePath` | No Make file or code-layer build service. `workspace.importCopy` accepts native, Sketch, and FIG documents only. |
| `list_generative_plugins` | optional `cursor` | No account plugin library. |
| `get_generative_plugin` | required `id`; optional 40-hex `version`, `includeSource` | No plugin source store or resource URI. |
| `create_generative_plugin` | required `name`, `description`, `planKey` | No plugin platform or build service. |
| `update_generative_plugin` | required `id`, `commitMessage`; `files[].path` code.ts/ui.html; optional `metadata` | No plugin source store or build service. |
| `list_shaders` | optional `cursor` | Local desktop/Dev Mode read uses `shader.list`; remote catalog entry accepts cursor for shape compatibility. |
| `get_shader` | required `id`; optional `version`, `includeSource` | Local desktop/Dev Mode read uses `shader.get`; remote variant accepts 40-hex version for shape compatibility. |
| `list_file_shaders` | required `fileKey` | No remote shader registry; returns a typed `unsupported_remote_capability` error, not an empty success. |
| `create_shader` | required `name`, `description`, `planKey`, `kind` effect/fill | No shader platform or build service. |
| `update_shader` | required `id`, `kind`, `commitMessage`; `files[].path` main.ts; optional `metadata` with `isAnimated`/`usesMouse` | No shader source store or build service. |

`get_metadata` has no input `cursor`. XML nests the nodes in the requested page or subtree. An unknown connected node id returns the page list with `unresolvedNodeId`. A node id outside `1:2`, instance ids (`I1:2` or `I1:2;3:4`), and three-part `T` ids (`T1:2;3:4;5:6`) is `invalid_params`. Stored ids in those forms are returned unchanged; other local ids stay stable synthetic `session:local` ids. This is not the Figma account tool: the page list is Futureox `<canvas>` XML, there is no "Currently selected nodes" preamble, layers do not get `hasMotion`, and the outline is capped at 2000 nodes and the 256 KiB MCP tool-response budget (omitting the redundant `nodes` array when needed and returning `truncated: true` if capped instead of failing with `result_too_large`).

Use the `create_design_system_rules` MCP prompt to draft project guidance from supported local reads. Retrieve the prompt without arguments through `prompts/get`.

`use_figma` runs the `code` string on the editor Plugin API host. The supported calls are the ones in [FIGMA_PLUGIN_HOST_V1.md](FIGMA_PLUGIN_HOST_V1.md), except `loadAllPagesAsync`, `setPluginData`, and `createImageAsync`, which return `unsupported_api`.

Plugin bridge contract, registered by host code with `registerFigmaPluginBridge({ run })` or injected through `startLoopbackFigmaMcp({ pluginBridge })`. When a bridge is registered it is used instead of the editor host:

```js
run({ code, description, fileKey, documentId, session, revision }, context) => AutomationResponse
```

`description` is limited to 2000 characters and `code` to 50000. The MCP process never evaluates `code`. The desktop automation bridge dispatches `plugin.run` to the editor. The renderer accepts that dispatch before the design-method catalog and runs the QuickJS Plugin API host. `plugin.run` stays out of the `design_*` catalog, so a missing catalog entry is not `METHOD_NOT_FOUND` and the source is not evaluated in the MCP process. This is the Futureox host, not the official Figma remote Plugin API.

## Weave, sessions, and branches

The facade validates the connected input shapes for Weave catalog search, tool inputs, tool runs and cancellation, model search and prediction lookup, and credit-usage reports. Valid calls return `unsupported_remote_capability`. No account is contacted, credits spent, calls queued, or reports sent. The local `sessionId` assertion remains separate.

`frontend/design-mcp/src/figma-weave-tools.mjs` registers the connected server's Weave, session, and branch names so `tools/list` answers a Figma client instead of an unknown-tool error. Every call is explicit:

- The nine `weave_*` names and `weave_request_report` return `unsupported_remote_capability` with `error.details.capability` and `error.details.docs`. Weave runs recipes and models on a Figma account with credits; this document session exposes no Weave account, credits, hosted catalog, upload ticket, job queue, or hosted prediction service, and no remote request is made. The desktop Design Assistant is a separate editor feature and is not reachable from this MCP session. Advertised fields follow the public [tools and prompts](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/) parameter list: `weave_upload_asset` includes `recipeId`, and `weave_run_tool` `numberOfRuns` is 1–10. Those fields are not validated or interpreted. The connected server's JSON schema is not published here, so unknown arguments are accepted and still return the same typed error.
- `weave_request_report`, `create_session`, and `create_branch` appear on the connected Figma MCP server but not in the public tools-and-prompts index. `weave_request_report` is registered for comparison. `create_session` and `create_branch` use the connected argument lists below.
- `create_session` requires `fileKey` and `description`. `fileKey` must be the open document key (`whoami` returns it): 22–128 alphanumeric characters, the document id with hyphens removed when that matches, otherwise the SHA-256 hex of `futureox-file-key` and the document id. A different key returns `file_key_mismatch` with `error.details.fileKey` set to the open document key and does not issue a session. On success the result includes that `fileKey` and the active local automation transport session (`Mcp-Session-Id` over HTTP, `FUTUREOX_DESIGN_SESSION` over packaged stdio) with the current `documentId` and `revision`. Later facade tools accept that `sessionId`. `description` is a 1–2000 character label and is returned with the session. It does not create a Figma cloud file session, select another document, or change authentication, document ownership, or session lifetime. A transport with no session assertion returns `session_unavailable`. Omitting `fileKey` or `description` is `invalid_params` and does not read the document.
- `create_branch` requires `fileKey` and `branchName` and accepts an optional `sessionId`. `fileKey` is checked for the same 22–128 character shape, `branchName` must contain a non-whitespace character, and `sessionId` must be the UUID from `create_session` for this connection. A well-formed call returns `unsupported_remote_capability` and does not read or copy the document. Futureox has no cloud branch or merge model; save a copy of the design and open it with `open_document`. This is not `create_new_file`.
- These names stay on the Figma-shaped entry. The shared `design_*` registry still advertises only `design_*` operations, so a native client never sees a name that always fails.

## Desktop and Dev Mode tools

The eight desktop/Dev Mode names are listed so a Figma client gets a translated result instead of `unknown_tool`. They call the live Design API or return a typed boundary; no name contacts Figma, evaluates plugin code, or stores a design document.

### Motion

`get_motion_context` requires `nodeId` and `fileKey` (the Figma-shaped schema requires both; `fileKey` is accepted and ignored) and accepts optional `recursive`. It reads `animation.list`, `animation.get`, and authored `prototype.get` interactions for the node, or for readable descendants with `recursive: true`. The result is `futureox.figma-motion.v1` with bounded clips, keyframes, prototype interactions, and a derived CSS `@keyframes` snippet. Spring easing has no CSS equivalent and is copied, not converted. This is not Figma timeline playback, Motion (motion.dev) code generation, or a rendered animation. A session without `animation.list`/`animation.get` and `prototype.get` returns `unsupported_remote_capability`.

### Code Connect

`get_code_connect_map`, `get_code_connect_suggestions`, `add_code_connect_map`, `send_code_connect_mappings`, and `get_design_context` use the host-owned bounded local Code Connect store when the desktop automation bridge advertises `codeConnect.list`/`codeConnect.save`/`codeConnect.remove` (the desktop app persists validated JSON locally and shares it with the Dev Mode panel). Facades without those host methods retain a bounded process-local fallback map keyed by the live `documentId`. This is not the Figma cloud Code Connect service.

- `add_code_connect_map` requires `nodeId`, `fileKey`, `source`, `componentName`, and `label`; `snippet`, `version`, `mutationId`, and `replace` are optional. `nodeId` must identify a local main component or instance (`not_a_component` otherwise); instances resolve to their main component id. The mapping records the document revision at write time. A second mapping for the same `nodeId` and `label` with a different source returns `mapping_conflict` unless `replace: true`. The design document is not modified.
- `get_code_connect_map` resolves `nodeId`/`nodeIds` or the current selection, follows instances to their main component, and returns stored mappings with `confirmed`, `documentRevision`, and a `stale` flag. Stored mappings whose node was deleted, is no longer a component/instance, or whose instance `componentId` changed are surfaced with `invalid: true` and `invalidReason` instead of being treated as active or applied to a different component. When no local mapping exists it returns `unsupported_remote_capability` with `details.mappingCount: 0` instead of an empty or invented map.
- `get_code_connect_suggestions` returns stored unconfirmed mappings as `suggested`, and local components without an active mapping as `unmapped` with `source: null`. Stale references are ignored rather than suggested. It does not invent code sources. A request whose nodes contain no component or instance returns `unsupported_remote_capability`.
- `send_code_connect_mappings` confirms stored mappings. Every entry must match a live mapping added at the same document revision; otherwise the call returns `not_found`, `mapping_conflict`, or `stale_revision` and confirms nothing. Re-adding at the current revision is the recovery path.
- `mutationId` is idempotent: replaying the same payload returns the earlier result with `replayed: true`; reusing the id with another payload returns `mutation_conflict`.

All four tools accept the common local `sessionId` assertion. Code Connect write tools are listed only in a write-scope catalog.

### FigJam and shaders

`get_figjam` is discoverable, validates its advertised arguments, and returns `unsupported_remote_capability` with `error.details.capability` and `error.details.docs`; Futureox has no FigJam board model or connectors.

`get_shader` and `list_shaders` read local authored WGSL shader fills/effects from the open document through `shader.get` and `shader.list` when the desktop automation session exposes those read-only methods. They validate their advertised arguments before any Design API call, never contact Figma, and never modify the document. Sessions without those methods keep returning `unsupported_remote_capability`. This is local document data, not a Figma cloud shader library or shader build service.

## Futureox extension tools

`get_selection` and `open_document` are Futureox extension tools. Neither name is in the Figma tools-and-prompts index or the connected Figma server catalog. They remain listed by default so existing Futureox clients keep working; their descriptions start with `[Futureox extension]` so a strict client can identify them without a hidden catalog change.

Set `FUTUREOX_FIGMA_STRICT_TOOLS=1` (or `true`) to omit exactly those two names from `tools/list`. The switch affects presentation only: `tools/call` still resolves both names, all other tools stay listed, and authentication/authorization is unchanged. The loopback HTTP listener still requires its bearer token; there is no new unauthenticated access path.

## Gaps versus the Figma MCP server

Local semantics (real local capability, not Figma service parity):

- `whoami` returns the local application identity and `local::0`. There is no Figma email, plan, team, seat, OAuth grant, or AI credit.
- `create_new_file` saves a blank local Design file through `workspace.importCopy`. FigJam, Slides, and Make files are unsupported locally.
- `get_comments` reads local document reviews. Remote feedback threads, reactions, mentions, unread state, and image attachments are not available.
- `get_libraries` and `search_design_system` read local collections, variables, main components, and shared styles (paint, text, effect, and layout-grid). Team/Community libraries and cross-file component search do not exist locally.
- `get_context_for_code_connect` returns local component metadata. A Figma cloud Code Connect store does not exist locally; the Code Connect names use the labeled local host/fallback store described above.
- `get_motion_context` reads authored local animation clips, keyframes, and prototype interactions and derives CSS. It is not Figma timeline playback.
- `upload_assets` imports inline SVG and raster assets in one `batch.apply`. There is no upload-URL endpoint; each inline asset is capped at 512 KiB and each call's combined inline payload at 896 KiB to stay inside the 1 MiB loopback HTTP body limit. A conflicting revision rejects that single write and commits none of the call's assets. The Design API reports that conflict as `stale_revision`.

Remote-only capabilities (listed, typed `unsupported_remote_capability` with a capability name and hint):

- `export_video` (not exposed through this MCP session; the desktop app encodes with its bundled FFmpeg outside MCP)
- `generate_figma_design`, `generate_diagram`, `generate_image`, `generate_vector_illustration`, `html_to_figma`, `send_code_to_figma`
- `list_generative_plugins`, `get_generative_plugin`, `create_generative_plugin`, `update_generative_plugin`
- `list_file_shaders`, `create_shader`, `update_shader` (remote shader registry/build only; local `list_shaders`/`get_shader` read authored document shaders when the session exposes `shader.list`/`shader.get`)
- `get_figjam` (no FigJam board model)

Still absent:

- Remote `https://mcp.figma.com/mcp`, OAuth, and multi-user accounts

Listed but unsupported (Weave, session, branch):

- `weave_list_tools`, `weave_get_tool_inputs`, `weave_upload_asset`, `weave_run_tool`, `weave_get_tool_run_output`, `weave_cancel_tool_run`, `weave_find_model`, `weave_run_model`, and `weave_get_model_run_output` are visible in `tools/list`. Their public parameter names are advertised and not interpreted; every call returns `unsupported_remote_capability`. This document session exposes no Weave account, credits, recipe catalog, upload store, model catalog, or job queue.
- `weave_request_report` (connected server only) is visible and returns `unsupported_remote_capability`.
- `create_branch` (connected server only) is visible. `fileKey`, `branchName`, and optional `sessionId` are validated, then the call returns `unsupported_remote_capability`. Futureox has no branch or merge model and creates nothing.
- `get_figjam` is visible in `tools/list`; every call returns `unsupported_remote_capability` and does not call the Design API. `get_shader`/`list_shaders` are visible in `tools/list` and read local authored document shaders when `shader.get`/`shader.list` are exposed, otherwise they return `unsupported_remote_capability` without calling the Design API.

Partial:

- `create_session` requires the open document `fileKey` and a 1–2000 character `description`, then returns that key and the active local automation transport session. Other facade tools accept the returned `sessionId`. A different `fileKey` is `file_key_mismatch`. It does not create a Figma cloud session and is not in the public tools-and-prompts index.
- Code Connect tools read and write the host-owned bounded local store shared with the desktop Dev Mode panel when `codeConnect.*` host methods are advertised, with a process-local fallback otherwise; mappings are keyed by the live document revision and validated against local component/instance identity. There is no Figma cloud Code Connect store and no team library. The store is not part of the design document and `send_code_connect_mappings` does not modify the document.
- `get_motion_context` reads authored local animation and prototype data and derives CSS. It is not Figma timeline playback, Motion (motion.dev) generation, or rendered output.
- `get_shader` and `list_shaders` read local authored WGSL shader definitions when the session exposes `shader.get`/`shader.list`. They are not the Figma cloud shader library, source store, or build service.
- `get_selection` and `open_document` are labeled Futureox extension tools, listed by default; `FUTUREOX_FIGMA_STRICT_TOOLS=1` removes them from `tools/list` only.

- `use_figma` runs Plugin API JavaScript on the editor QuickJS host. The MCP process does not eval it. `description` is at most 2000 characters and `code` at most 50000. `loadAllPagesAsync`, `setPluginData`, and `createImageAsync` are unsupported.
- `download_assets` accepts up to 20 Figma node ids at one editor revision and returns temporary loopback URLs. The same bearer required by MCP is required to fetch them. Formats are PNG, JPG, SVG, and PDF, plus up to 20 original JPEG, PNG, GIF, or WebP fills (`rawImagesTruncated` when there are more). Renders, raw images, and SVG assets share one byte and entry budget bounded by the temporary asset store so earlier URLs in the same response are never evicted; excess assets stop publishing with explicit truncation flags (`truncated`, `rawImagesTruncated`, `svgAssetsTruncated`). By default an explicit `defaultFormat` or `defaultScale` overrides the authored node export setting, unlike Figma's remote `download_assets` where authored settings take precedence and these values are fallbacks only. Set `FUTUREOX_FIGMA_PRESET_FIRST=1` (or `true`) to opt into the vendor preset-first precedence locally; the default behavior and native `design_*` tools stay unchanged. Render scales range from 0.01× to 4×. 1× renders without export settings are capped at 4096 px.
- `get_design_context` returns local React and Tailwind, with Code Connect snippets from the local host/fallback store unless `disableCodeConnect` is set; stale or invalid references are not applied. `clientFrameworks` is a comma-separated string such as `react`. A screenshot is included unless `excludeScreenshot` is true. Image download URLs are the document's remote URI or a bearer-protected loopback URL for embedded bytes. This is not the Figma cloud design-to-code service.
- `get_screenshot` is a CPU design-content PNG, not a GPU or window screenshot. It requires a Figma `nodeId`. `maxDimension` defaults to 1024. The default result is a URL; `enableBase64Response` also includes the PNG. `renderedSize` and `naturalSize` are separate.
- `get_variable_defs` requires `nodeId` and returns the variables and styles used on that node, including active style-level variable bindings on referenced shared styles. Installed library variables are labeled with that library.
- `fileKey` must match the open document. `get_metadata` speaks connected node ids (`1:2`, `I1:2`, `T1:2;3:4;5:6`) and returns the page list for an unknown id in that form. There is no metadata input cursor. The outline is still Futureox XML, without a selection preamble or `hasMotion`, and stops at 2000 nodes or the 256 KiB tool-response budget (omitting the redundant `nodes` array when needed so large pages stay readable with `truncated: true` if capped).
- Streamable HTTP supports stateless modern `2026-07-28` POST discovery/requests (no `initialize` or `Mcp-Session-Id`), and legacy `2025-11-25` `POST`, one `GET` event stream per session, `Mcp-Session-Id`, `MCP-Protocol-Version` and `DELETE`, still behind the loopback bearer grant and Host/Origin checks.

The full `design_*` catalog remains available through `frontend/design-mcp/src/cli.mjs` for clients that already speak the Futureox operation names.

### Opt-in unknown-node recovery errors

Set `FUTUREOX_FIGMA_METADATA_RECOVERY_ERRORS=1` on the process launching the
Figma MCP facade (stdio CLI or loopback HTTP host) before starting it. For a
well-formed `nodeId` absent from the successfully bound local file,
`get_metadata` then returns a tool error (`isError: true`, `not_found`), with
the normalized `unresolvedNodeId` and an ordered page list under `error.details`.
The list is limited to 100 pages and 16 KiB of UTF-8 JSON; `pageCount` and
`pagesTruncated` describe recovery-list completeness. Use a listed page ID for
the next request. This is a Futureox error envelope, not a claim about Figma's
exact wire fields. Invalid ID syntax, wrong file keys, valid nodes, omitted node
IDs, and native `design_*` tools are unchanged. With the switch unset, existing
clients still get the successful page fallback. This setting is independent of
`FUTUREOX_FIGMA_STRICT_TOOLS` and cannot be supplied as a tool argument.
