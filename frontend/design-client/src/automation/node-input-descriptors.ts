/** Native authored-node inputs. Bounds mirror model.ts/validateDocument,
 * stroke-profile.ts, and kernel scene/font/text_path/connectors validators.
 * These are whole-property replacements, not recursive merge patches.
 * Document/kind/reference and cross-field constraints remain model-authoritative.
 */
import { MAX_GRADIENT_STOPS, LAYOUT_GAP_LIMIT, blendModes, type DesignNode } from '../model'
import { resourceLimits } from '../resource-budget'
type Schema = Record<string, unknown>
const num = (minimum = -1e7, maximum = 1e7): Schema => ({ type: 'number', minimum, maximum })
const integer = (minimum: number, maximum: number): Schema => ({ type: 'integer', minimum, maximum })
const str = (maxLength?: number): Schema => ({ type: 'string', ...(maxLength === undefined ? {} : { maxLength }) })
const en = (...values: readonly string[]): Schema => ({ type: 'string', enum: values })
const bool: Schema = { type: 'boolean' }
const array = (items: Schema, maxItems: number, minItems = 0): Schema => ({ type: 'array', items, minItems, maxItems })
const tuple = (items: Schema, length: number) => array(items, length, length)
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false })
const nullable = (value: Schema): Schema => ({ anyOf: [value, { type: 'null' }] })
const describe = (value: Schema, description: string): Schema => ({ ...value, description })
const id = { type: 'string', minLength: 1, maxLength: 128 }
const unit = num(0, 1)
const point = obj({ x: num(), y: num() }, ['x', 'y'])
const color = describe(str(), 'Native color string; validated against document color-management settings.')
export const nodeTransformSchema = describe(tuple(num(), 6), 'Parent-local affine matrix [a,b,c,d,tx,ty]: x′=a*x+c*y+tx, y′=b*x+d*y+ty. Negative coordinates, reflection and negative scales are allowed. Absolute determinant |a*d-b*c| must be at least 1e-9; singular matrices are rejected by model validation.')
const paintTransform = describe(tuple(num(), 6), 'Paint affine matrix [a,b,c,d,tx,ty]; absolute determinant must be at least 1e-12.')
const shaderUniformSchema = obj({
  key: describe(str(64), 'Valid WGSL identifier; unique per shader.'),
  label: str(120), type: en('float', 'int', 'bool', 'color', 'vec2', 'vec3', 'vec4'),
  value: { anyOf: [num(), bool, str(64), array(num(), 4)] },
  min: num(), max: num(), step: num(Number.MIN_VALUE, 1e7),
}, ['key', 'type', 'value'])
const shaderDefinition = describe(obj({
  id: describe(str(128), 'Stable local shader id.'), name: str(200), version: str(128), language: en('wgsl'),
  entryPoint: str(64), source: describe(str(16384), 'Bounded fragment-only WGSL source; host-owned uniform futureox.'),
  uniforms: array(shaderUniformSchema, 16),
}, ['id', 'name', 'language', 'source']), 'Local authored WGSL shader definition (schema 44).')
const paint = obj({
  id: str(), kind: en('solid', 'linear', 'radial', 'image', 'angular', 'diamond', 'mesh', 'pattern', 'shader'), color, opacity: unit, shader: nullable(shaderDefinition),
  visible: bool, angle: num(), stops: describe(array(obj({ offset: unit, color }, ['offset', 'color']), MAX_GRADIENT_STOPS), 'Gradient kinds require at least two stops.'),
  image: describe(nullable(str()), 'PNG/JPEG/WebP base64 data URL; subject to request byte budget.'), fit: en('cover', 'contain', 'stretch'), blend: en(...blendModes), transform: nullable(paintTransform),
  adjust: describe(obj({ exposure: num(-1, 1), contrast: num(-1, 1), temperature: num(-1, 1), tint: num(-1, 1), highlights: num(-1, 1), shadows: num(-1, 1), color: num(-1, 1), highlightShadowThreshold: unit, detail: num(-1, 1), vignette: num(-1, 1), brightness: num(-1, 1) }), 'Image paints only; missing adjustments use identity defaults.'),
  tile: describe(obj({
    mode: en('none', 'grid', 'stagger_horizontal', 'stagger_vertical'), size: tuple(num(0), 2), offset: tuple(num(), 2),
    alignment: tuple(en('start', 'center', 'end'), 2), scale: num(Number.MIN_VALUE, 1e6), rotation: num(-1e6, 1e6), spacing: tuple(num(0, 1e7), 2),
  }, ['mode', 'size', 'offset']), 'Image paints only. Zero size uses the native image extent; scale multiplies that extent and does not rescale an explicit size. Rotation is degrees about the alignment pin. Spacing is the transparent gap after the image. Alignment pins the scaled image to the fill: start, center, or end.'),
  mesh: describe(obj({
    rows: integer(2, 8),
    columns: integer(2, 8),
    points: array(obj({ x: num(-2, 3), y: num(-2, 3), color, opacity: unit }, ['x', 'y', 'color']), 64, 4),
  }, ['rows', 'columns', 'points']), 'Mesh paints only (schema 38+). Control lattice of rows*columns vertices.'),
}, ['kind', 'color', 'opacity', 'angle', 'stops'])
const marker = en('none', 'arrow', 'triangle', 'reversed-triangle', 'circle', 'open-circle', 'diamond', 'square', 'open-square', 'bar')
const stroke = obj({ id: str(), paint, width: num(0, 10000), align: en('inside', 'center', 'outside'), cap: en('butt', 'round', 'square'), join: en('miter', 'round', 'bevel'), miterLimit: describe(num(1, 1000), 'FIG/Sketch/SVG miter limit. Omitted means 4, the historical renderer cap. Sketch reads style.miterLimit; its usual authored value is 10.'), dash: describe(str(1000), 'Comma/space-separated nonnegative dash lengths; nonzero values must be at least 1e-6 and at most 1e7.'), dashOffset: num(), centerDashes: describe(bool, 'Sketch borderOptions.centerDashes. When true, gaps are adjusted so each sharp corner falls on a dash center. Authored dash lengths stay unchanged.'), visible: bool, startMarker: marker, endMarker: marker,
  widthProfile: describe(array(obj({ position: unit, left: num(0, 4), right: num(0, 4) }, ['position', 'left', 'right']), 512), 'Positions must increase by at least 1e-6. Branched networks/text are unsupported; closed paths require matching endpoint widths.'),
}, ['paint', 'width', 'align', 'cap', 'join', 'dash'])
const colorControls = obj({ space: en('srgb','display-p3'), brightness: num(-1,1), contrast: num(0,4), saturation: num(0,4), hue: describe(num(), "Hue angle in radians, bounded to +/- 1e7.") }, ["brightness","contrast","saturation","hue"])
const gradientBlur = obj({
  start: tuple(num(-1e7, 1e7), 2), end: tuple(num(-1e7, 1e7), 2),
  startCount: num(0, 64), endCount: num(0, 64), smooth: bool,
  sketch: obj({
    shape: en('linear', 'radial'), ellipse: num(0, 1e6),
    stops: array(obj({ offset: unit, strength: unit }, ['offset', 'strength']), 64),
  }, ['shape', 'ellipse', 'stops']),
}, ['start', 'end', 'startCount', 'endCount', 'smooth'])
const effect = obj({ motionZoomOrigin: nullable(describe(tuple(num(-1e6, 1e6), 2), 'Retained normalized zoom origin while motion blur is active.')), zoomBlur: describe(obj({amount:num(0,1000),center:tuple(num(-1e6,1e6),2)}, ['amount','center']), 'Zoom-blur only: dimensionless amount, normalized node-local focal point; radius must be zero.'), colorControls, motionAngle: describe(num(-1e7,1e7), "Motion blur direction in node-local degrees, also retained while zoom blur is active. For motion blur radius is Gaussian sigma."), id: str(), kind: en('shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise', 'texture', 'color-controls', 'gaussian-blur', 'motion-blur', 'zoom-blur', 'shader'), shader: nullable(shaderDefinition), visible: bool, radius: num(0, 1000), x: num(), y: num(), spread: num(), color, opacity: unit, blend: en(...blendModes), amount: num(),
  showShadowBehindNode: describe(bool, 'Optional FIG drop-shadow flag. When false, outer shadow is knocked out inside visible fill coverage.'),
  glass: describe(obj({ bevelSize: num(0.001, 1000), depth: num(0, 1000), refraction: unit, dispersion: unit, lightAngle: num(), lightIntensity: unit, splay: unit, material: en('clear', 'tinted', 'custom'), tintColor: color }, ['depth', 'refraction', 'dispersion', 'lightAngle', 'lightIntensity']), 'Glass kind only; mutually exclusive with texture/gradientBlur.'),
  texture: describe(obj({ noiseSize: tuple(num(0.001, 10000), 2), clipToShape: bool, noise: en('figma', 'gabor', 'perlin') }, ['noiseSize', 'clipToShape']), 'Texture kind only; mutually exclusive with glass/gradientBlur.'),
  noise: describe(obj({ mode: en('monotone', 'duotone', 'multitone'), density: unit, noiseSize: tuple(num(0.001, 10000), 2), secondaryColor: color, seed: integer(0, 4294967295) }, ['mode', 'density', 'noiseSize']), 'Noise kind only; monotone/duotone/multitone procedural noise parameters.'),
  gradientBlur: describe(gradientBlur, 'Layer or background blur only, with node-local endpoints. Mutually exclusive with glass and texture.'),
  inactiveGradientBlur: describe(obj({ baseRadius: num(0, 1000), parameters: gradientBlur }, ['baseRadius', 'parameters']),
    'Retained progressive settings while a layer or background blur uses uniform radius.'),
}, ['kind', 'radius', 'x', 'y', 'spread', 'color', 'opacity', 'amount'])
for (const key of ['glass', 'texture', 'noise', 'gradientBlur', 'inactiveGradientBlur', 'colorControls']) {
  const properties = effect.properties as Record<string, Schema>
  properties[key] = nullable(properties[key])
}
const network = describe(obj({ vertices: array(obj({ id: str(), x: num(), y: num() }, ['id', 'x', 'y']), 10000), edges: array(obj({ id: str(), from: str(), to: str(), c1: nullable(point), c2: nullable(point) }, ['id', 'from', 'to']), 20000), fillRule: en('evenodd', 'nonzero'), filledFaces: array(array(str(), 10000), 10000), curveModes: { type: 'object', additionalProperties: en('straight', 'mirrored', 'independent', 'asymmetric') } }, ['vertices', 'edges']), 'Vertex and edge IDs must be unique; edges reference existing vertices and filledFaces reference existing edges.')
const align = en('start', 'center', 'end', 'stretch')
const gridTracksInput = array({ anyOf: [
  obj({ mode: en('fixed'), value: num(0, 1e5), min: num(0, 1e5), max: num(0, 1e5) }, ['mode', 'value']),
  obj({ mode: en('flex'), value: num(0.01, 1e5), min: num(0, 1e5), max: num(0, 1e5) }, ['mode', 'value']),
  obj({ mode: en('hug'), min: num(0, 1e5), max: num(0, 1e5) }, ['mode']),
] }, 64)
export const gridLayoutInputs = {
  gridColumns: gridTracksInput, gridRows: gridTracksInput, alignContent: en('space-between'),
  sketchWrapAlignment: en('start','center','end','space-between','space-around','space-evenly'),
  bordersAffectLayout: bool, stackingOrder: en('first-on-top', 'last-on-top'),
}
export const gridSizingInputs = {
  columnStart: integer(1, 64), rowStart: integer(1, 256),
  widthRatio: num(0, 100), heightRatio: num(0, 100),
  justifySelf: { anyOf: [align, { type: 'null' }] },
}
const curve:Schema={anyOf:[en('close'),...Object.entries({move:2,line:2,quad:4,cubic:6}).map(([key,length])=>obj({[key]:tuple(num(),length)},[key]))]}
const cornerSource = obj({network, radii:array(num(0),10000,3), smoothing:unit, smoothings:array(unit,10000,3), scale:tuple(num(Number.MIN_VALUE,1e7),2)},['network','radii','smoothing','scale'])
const vectorGeometry=describe(obj({fillRule:en('evenodd','nonzero'),fill:array(curve,131072),stroke:array(curve,131072),cornerSource},['fillRule','fill']), 'Schema 16 f64 render curves, at most 131072 commands in total. Fill contours close explicitly. Optional corner source preserves a straight network for explicit radius editing.')
const textCase = en('original', 'upper', 'lower', 'title', 'smallCaps', 'smallCapsForced')
const textParagraph = obj({ align: en('start','center','end','justify'), minimumLineHeight: num(0,10000), maximumLineHeight: num(0,10000), spacing: num(0,10000), indent: num(-10000,10000) }, ['align','minimumLineHeight','maximumLineHeight','spacing','indent'])
const textStyle = obj({ verticalAlign: en('top','center','bottom'), fontId: describe(id, 'default or an existing document font ID.'), fallbacks: array(id, 16), weight: num(1, 1000), italic: bool, lineHeight: num(0.1, 10), lineHeightPixels: num(0.1, 40960), lineHeightAuto: bool, letterSpacing: num(-1000, 1000), wrap: bool, wrapStyle: en('auto', 'balance', 'pretty'), truncation: en('none', 'ending'), maxLines: integer(1, 10000), align: en('start', 'center', 'end', 'justify'), direction: en('auto', 'ltr', 'rtl'), paragraphSpacing: num(0, 10000), paragraphIndent: num(-10000, 10000), textCase, writingMode: en('horizontal', 'vertical'), features: describe(array(str(32), 16), 'Valid HarfBuzz/OpenType feature syntax, e.g. -liga or kern.'), variations: array(obj({ tag: describe({ type: 'string', minLength: 4, maxLength: 4 }, 'Four ASCII alphanumeric characters; wght is reserved, use weight instead.'), value: num(-10000, 10000) }, ['tag', 'value']), 16) })
const endpoint = obj({ point, nodeId: nullable(id), anchor: nullable(obj({ x: unit, y: unit }, ['x', 'y'])) }, ['point'])
/** Null on these top-level fields removes the property, preserving patchNode semantics. */
export const OPTIONAL_NODE_FIELDS = new Set<string>(['sketchData', 'vectorGeometry','vectorBrush', 'dynamicStroke', 'repeat', 'network', 'textStyle', 'textRuns', 'layout', 'sizing', 'constraints', 'layoutGrid', 'layoutGrids', 'prototypeOverflow', 'fixedToViewport', 'guides', 'arc', 'cornerRadius', 'constrainProportions', 'booleanOperation', 'exportSettings', 'textPath', 'pathOffset', 'connector', 'board', 'maskType', 'devStatus', 'strokeWeights', 'codeLayer'])
const layoutGrid = obj({ axis: en('column', 'row', 'uniform'), count: integer(0, 64),
  gutter: num(0), margin: num(0), color, visible: bool, opacity: unit,
  alignment: en('start','center','end','stretch'), sectionSize: num(0.01) }, ['axis','count','color'])
const fields = {
  sketchData: obj({ datasetId: str(256), order: en('sequential', 'random'), cursor: integer(0, 5000), field: str(256) }, ['datasetId', 'order', 'cursor']),
  vectorGeometry,
  vectorBrush: describe(obj({
    source: network,
    mode: en('stretch','scatter'),
    direction: en('forward','backward'),
    width: num(.001,10000),
    spacing: num(.001,1e7),
    seed: integer(0,4294967295),
    rotation: num(-Math.PI*2,Math.PI*2),
    rotationVariance: num(0,Math.PI*2),
    scaleVariance: num(0,.99),
    scatter: num(0,10000),
    followTangent: bool,
    sourceBounds: tuple(num(-1e7, 1e7), 4),
    layers: array(obj({ source: network, color, opacity: unit }, ['source', 'color']), 16),
    tiltAngle: num(-Math.PI * 2, Math.PI * 2),
    tiltScale: num(-0.95, 2),
    tiltSamples: array(obj({ position: unit, tiltX: num(-90, 90), tiltY: num(-90, 90) }, ['position', 'tiltX', 'tiltY']), 512),
  }, ['source','mode','width','spacing','seed','rotation','rotationVariance','scaleVariance','scatter','followTangent']), 'Editable embedded closed nonzero/evenodd brush source (including multi-contour/hole artwork, multi-color layers, and stylus tilt modulation) and multi-contour vector guides; optional direction reverses orientation along the guide.'),
  dynamicStroke: describe(obj({ frequency: num(0, 100), wiggle: num(0, 100), smoothen: unit, seed: integer(0, 4294967295) }, ['frequency', 'wiggle', 'smoothen']), 'Deterministic Figma Draw Dynamic Stroke guide perturbation and Catmull-Rom smoothing (schema 15).'),
  repeat: describe(obj({ count: integer(1, 256), translation: point, pivot: point, rotation: num(-Math.PI*200, Math.PI*200), scale: obj({ x: num(0.01,100), y: num(0.01,100) }, ['x','y']) }, ['count','translation','pivot','rotation','scale']), 'Non-destructive total count including source; translation and pivot in parent coordinates, rotation in radians, positive per-step scales. Bounded derived scene: 16384 nodes / 16 MiB.'),
  name: str(), transform: nodeTransformSchema,
  width: describe(num(1e-6), 'Local width. Minimum 0.01 for most kinds; line/vector allow 0.000001. Maximum 10000000.'),
  height: describe(num(1e-6), 'Local height. Minimum 0.01 for most kinds; line/vector allow 0.000001. Maximum 10000000.'),
  visible: bool, locked: bool, opacity: unit, blend: en(...blendModes, 'pass-through'), fills: array(paint, 16), strokes: array(stroke, 16),
  strokeWeights: describe(tuple(num(0, 10000), 4), 'Figma Individual Strokes: [top, right, bottom, left] border weights in design pixels (0–10000). Supported on rectangle, frame, and section nodes without an explicit vector network. Requires document schema 38.'),
  effects: array(effect, 16), radii: tuple(num(0), 4), smoothing: unit, clip: bool, mask: bool, maskType: en('alpha', 'luminance', 'outline', 'shape'),
  points: describe(num(0, 128), 'Polygon/star require at least 3; other kinds allow 0.'), innerRadius: describe(unit, 'Ratio of inner to outer radius for a star.'), network,
  text: str(100000), fontSize: num(1, 4096), textStyle,
  textRuns: describe(array(obj({ start: integer(0, 100000), end: integer(0, 100000), fontId: id, fontSize: num(1, 4096), weight: num(1, 1000), italic: bool, paragraph: textParagraph, color, underline: bool, strikethrough: bool, link: describe(str(4096), 'http://, https:// or mailto: URL.'), textCase, letterSpacing: describe(num(-1000, 1000), 'Extra design pixels after each cluster in this run. Requires schema 21.'), lineHeight: describe(num(0.1, 10), 'Line-box multiplier of this run font size. Requires schema 21.'), baselineOffset: describe(num(-4096, 4096), 'Design-pixel baseline shift; positive raises the glyphs. Requires schema 43.') }, ['start', 'end']), 4096), 'Ordered nonoverlapping [start,end) UTF-16 intervals on complete grapheme boundaries of the node text; start must be less than end. letterSpacing and lineHeight require schema 21; baselineOffset requires schema 43.'),
  layout: describe(obj({ ...gridLayoutInputs, mode: en('none', 'horizontal', 'vertical', 'grid'), gap: num(-LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT), lineGap: num(-LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT), padding: tuple(num(0, 1e5), 4), wrap: bool, reverseFlow: bool, justify: en('start', 'center', 'end', 'stretch', 'space-between', 'space-around', 'space-evenly', 'unsafe-center', 'unsafe-end'), align: en('start','center','end','stretch','unsafe-center','unsafe-end','baseline'), columns: integer(1, 64), fillRows: bool }), 'Containers only. Omitted fields use native defaults.'),
  sizing: describe(obj({ ...gridSizingInputs, width: en('fixed', 'hug', 'fill', 'relative'), height: en('fixed', 'hug', 'fill', 'relative'), minWidth: num(0.01), minHeight: num(0.01), maxWidth: num(0.01), maxHeight: num(0.01), absolute: bool, alignSelf: nullable(align), columnSpan: integer(1, 64), rowSpan: integer(1, 64) }), 'Maxima must be >= minima. Hug requires text or active auto-layout. Omitted fields use native defaults.'),
  constraints: obj({ horizontal: en('start', 'center', 'end', 'stretch', 'scale'), vertical: en('start', 'center', 'end', 'stretch', 'scale'), referenceWidth: nullable(num(0.01)), referenceHeight: nullable(num(0.01)) }),
  layoutGrid: describe(layoutGrid, 'Single frame grid. Count 0 uses Auto with a fixed section size.'),
  layoutGrids: describe(array(layoutGrid, 16), 'Ordered frame guides. Replaces the whole list and is mutually exclusive with a single layoutGrid.'),
  prototypeOverflow: en('none', 'horizontal', 'vertical', 'both'),
  fixedToViewport: describe(bool, 'Sketch fix position when scrolling. Presence requires document schema 37. True keeps the layer in the prototype viewport while its frame scrolls.'),
  guides: describe(array(obj({ id, axis: en('x', 'y'), position: num() }, ['id', 'axis', 'position']), 1000), 'Frame/section only for nonempty lists; IDs unique per owner; document total <=20000.'),
  arc: describe(obj({ startAngle: num(), sweepAngle: num(-2 * Math.PI, 2 * Math.PI), innerRadius: unit }, ['startAngle', 'sweepAngle', 'innerRadius']), 'Ellipse without an explicit network; angles in radians.'),
  cornerRadius: describe(num(0), 'Nonzero only on polygon/star without an explicit network.'), constrainProportions: bool, booleanOperation: en('union', 'subtract', 'intersect', 'exclude', 'compoundNonzero', 'compoundEvenodd'),
  exportSettings: describe(array(obj({ id, format: en('png', 'svg', 'jpeg', 'webp', 'pdf', 'pdf-vector', 'tiff', 'heic'), scale: num(0.001, 128), suffix: describe(str(80), 'No control characters or \\ / : * ? " < > |.') }, ['id', 'format', 'scale', 'suffix']), resourceLimits().maxNodeExportSettings), 'IDs must be unique.'),
  textPath: describe(obj({ network, offset: num(), normal: num(), reverse: bool }, ['network']), 'Text nodes only; one continuous nonempty path, at most 10000 edges.'),
  pathOffset: describe(num(-10000, 10000), 'Nonzero unsupported on text/frame/section/group/slice.'),
  connector: describe(obj({ from: endpoint, to: endpoint, style: en('straight', 'elbow') }, ['from', 'to', 'style']), 'Vector nodes only. Attached endpoints require an anchor and an existing nonslice/nonconnector target other than self.'),
  board: describe(obj({ kind: en('sticky', 'table', 'code-block', 'shape-whiteboard-square', 'shape-whiteboard-ellipse', 'shape-whiteboard-rounded-rectangle', 'shape-whiteboard-triangle-up', 'shape-whiteboard-triangle-down', 'shape-whiteboard-diamond', 'sites-responsive-set'), rows: integer(0, 4294967295), columns: integer(0, 4294967295), language: en('plain', 'javascript', 'typescript', 'rust', 'python', 'json') }, ['kind']), 'Table requires rows 1–50 and columns 1–30 with product <=600.'),
  codeLayer: describe(obj({ language: en('javascript'), source: describe(str(32768), 'Bounded local JavaScript source; executes only in the host zero-network QuickJS sandbox.'), entry: en('render'), autoplay: bool, revision: integer(0, 10000000) }, ['language', 'source']), 'Sandboxed canvas Code Layer on a frame (schema 44). Source is inert data and never executes in the automation process.'),
  devStatus: describe(en('ready', 'completed'), 'Delivery status for an authored frame or section. ready means ready for development; completed means development is done. Requires document schema 37. Generated instance children cannot carry a status.'),
} satisfies Partial<Record<keyof DesignNode, Schema>>
export const NODE_FIELDS = new Set<string>(Object.keys(fields))
export const nodePatchSchema = describe(obj(Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, OPTIONAL_NODE_FIELDS.has(key) ? describe(nullable(value), 'Null removes this optional property. ' + String(value.description ?? '')) : value]))), 'Whole-property replacements of native authored fields only. Identity, child structure and design-system/custom metadata use dedicated operations. Kind, document schema version, references and cross-field invariants are checked at commit. All requests remain subject to JSON structural and byte budgets.')
