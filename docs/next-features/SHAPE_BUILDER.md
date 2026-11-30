# Region Shape Builder

## Contract and implemented scope

Shape Builder operates directly on the main Web/Electron canvas (`ShapeBuilderCanvasOverlay`) as the `'shape-builder'` tool mode (`G9` direct main-canvas editing), activated via:

- Figma Draw mode shortcut `M` (`set-tool-shape-builder`) and the Draw toolbelt button / Drawing tools menu.
- Figma Design Arrange & Edit menu (`形状构建器…` / `Shape builder…`) and Sketch Window Tools menu.
- `ShapeBuilderDialog` remains available for standalone dialog workflows and compatibility tests.
- Typed MCP methods `vector.shapeBuilder.preview` and `vector.shapeBuilder.apply` share the exact same kernel decomposition and atomic `batch.apply` commit/rollback contract.

On the main canvas, current camera pan/zoom, parent artboards (`frame` with `clip: true`), guides, and unselected reference layers remain live underneath:

- Hovering planar regions highlights candidate regions in world/camera space.
- Dragging sweeps and merges crossed regions live (including coalesced pointer samples); single-clicking a closed region extracts/merges that region as an independent vector.
- Holding `Alt` / `Option` while clicking or dragging erases/subtracts crossed regions.
- Multi-step merge and `Alt`-erase strokes within one tool session accumulate on an isolated working draft and commit as **one atomic undoable `Editor` history record** on `Enter`, `Done`, tool switch (`commitPendingEdits`), or save/export. Pressing `Escape` cancels the session with **zero document mutation**.

## Admitted inputs, paint remapping, and explicit warnings

Sources are `1–64` same-parent, visible, unlocked, unmasked leaf shapes (`rectangle`, `ellipse`, `polygon`, `star`, `vector`, `line`), including children inside clipped frames/artboards:

- **Visible strokes**: Closed shapes with visible strokes expand each visible stroke in local space (`stroke::expand` + analytic cubic `curve_boolean::combine` against `fill_path` for `inside`/`outside` alignment so shared seams have zero polygon slivers), attributing each stroke band its own `StyleSource` in painter's stacking order.
- **Open divider lines**: Unfilled open `line` and open `vector` contours alongside closed shapes close outside the scene bounds into half-plane cutters in `flo_curves::GraphPath`, slicing crossed closed shapes along the exact cubic curve with zero width gap. When all selected inputs are stroked open paths, their visible strokes expand into closed bands.
- **Gradient & Image paints**: Solid fills copy directly; `linear`, `radial`, `angular`, `diamond` gradients and `image` fills (`stretch`, `cover`, `contain` using header-inspected natural dimensions) remap their UV `paint.transform` (`B_target⁻¹ · B_source · T_source`) into each generated vector's local bounding box (`schemaVersion >= 4`), preserving world-space shading across split and merged regions.
- **Explicit non-silent UI warnings**: Non-lossless source attributes (expanded stroke outlines, open divider stroke widths, omitted layer blur/shadow effects on split fragments, baked path offsets, and pattern tile realignment) are returned in `warnings` and surfaced in the HUD/dialog rather than silently dropped or hard-rejected.

Locked, hidden, masked, boolean-group, instance, repeat, and vector-brush operands still fail explicitly before any document mutation.

## Geometry, budgets, and cancellable session

- Budgets: up to `64` source shapes, `16,384` source segments, `512` connected regions, and `16,384` output segments. Merging `>64` selected regions folds `curve_boolean::combine` unions in chunks of `64`.
- Authoritative picking: `shape_builder.rs` compiles cubic Bézier edge polynomials and control-hull AABBs into a bounded 2-slot `PICK_CACHE` (`Mode::Pick`), enabling `O(1)` session lookup during pointer hover and drag sweeps (`250,000` curve-check / `2,048` cut guardrails).
- Cancellable execution: `createShapeBuilderSession` dispatches partition/apply work through `./kernel/geometry-worker.ts` in browser/Electron runtimes (and microtask-fenced WASM in JSDOM/Node tests), aborting and terminating superseded or `Escape`-cancelled jobs immediately (`uiStalls == 0`).
