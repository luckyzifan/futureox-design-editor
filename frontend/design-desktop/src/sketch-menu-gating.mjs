// Pure dynamic enabling map for Sketch native application menus (#5845).
// Capability IDs are attached to Sketch menu items BEFORE localizeNativeMenu so
// in-place updates work identically in English and Chinese without rebuilding
// the Electron Menu on every selection change.

export const SKETCH_MENU_CAPABILITIES = Object.freeze([
  'canvas',
  'canInsert',
  'hasPageLayers',
  'canRenameAll',
  'hasTopLevelFrames',
  'hasNavigableFrames',
  'hasSelection',
  'mutable',
  'canEditSelection',
  'canFitFrame',
  'canSizeToFill',
  'canSendComponents',
  'canShowInAssets',
  'canResetOverrides',
  'canUnlinkLibrary',
  'canFillRule',
  'canSharedStyleCreate',
  'canSharedStyleLinked',
  'canSharedStyleLocal',
  'canSharedStyleReset',
  'canSharedStyleLibrary',
  'canSharedStyleCorners',
  'canSharedStyleTextOpts',
  'canEditCorners',
  'canReplaceImage',
  'canRemoveBg',
  'canTrimImage',
  'canReduceImage',
  'canReplaceImageFill',
  'canEditParentComponent',
  'canAutoPinSelection',
  'canAutoPinContents',
  'canTransform',
  'canJoinPaths',
  'canPathTools',
  'canReverseOrder',
  'canBoolean',
  'canFlatten',
  'canMaskSelection',
  'canMaskImage',
  'canIgnoreMask',
  'canFlattenBitmap',
  'canResizeOriginal',
  'canEditBitmap',
  'canOutlineStroke',
  'canConvertVector',
  'canText',
  'canPreviewPrototype',
  'canCreateInteraction',
  'canWirePrototype',
  'canProtoTrigger',
  'canProtoTriggerToggle',
  'canProtoAnimation',
  'canProtoEasing',
  'canProtoGoToTarget',
  'canProtoScroll',
  'canProtoViewport',
  'canProtoFixed',
  'canProtoVisibility',
  'canProtoVisibilityTrigger',
  'canSetPrototypeStart',
  'canConvertToHotspot',
  'canRemovePrototypeLinks',
  'canBringForward',
  'canSendBackward',
  'canMoveUp',
  'canMoveToFrame',
  'canSendTo',
  'canStack',
  'canStackWrap',
  'canAlign',
  'canDistribute',
  'canTidy',
  'canMakeGrid',
  'canSetThumbnail',
  'canSelectChildren',
  'canSelectParent',
])

const CAPABILITY_BY_ID = Object.freeze({
  'sketch-convert-groups-to-frames': 'hasPageLayers',
  'sketch-send-components': 'canSendComponents',
  'sketch-show-in-assets': 'canShowInAssets',
  'sketch-reset-overrides': 'canResetOverrides',
  'sketch-unlink-from-library': 'canUnlinkLibrary',
  'sketch-shared-style-corners': 'canSharedStyleCorners',
  'sketch-shared-style-color': 'canSharedStyleTextOpts',
  'sketch-shared-style-alignment': 'canSharedStyleTextOpts',
  'sketch-shared-style-open-assets': 'canSharedStyleLinked',
  'sketch-auto-link-right': 'canWirePrototype',
  'sketch-trigger-tap': 'canProtoTrigger',
  'sketch-trigger-hover': 'canProtoTrigger',
  'sketch-trigger-press': 'canProtoTrigger',
  'sketch-trigger-toggle': 'canProtoTriggerToggle',
  'sketch-animation-instant': 'canProtoAnimation',
  'sketch-animation-dissolve': 'canProtoAnimation',
  'sketch-animation-smart': 'canProtoAnimation',
  'sketch-slide-right': 'canProtoAnimation',
  'sketch-slide-bottom': 'canProtoAnimation',
  'sketch-slide-left': 'canProtoAnimation',
  'sketch-slide-top': 'canProtoAnimation',
  'sketch-easing-linear': 'canProtoEasing',
  'sketch-easing-in': 'canProtoEasing',
  'sketch-easing-out': 'canProtoEasing',
  'sketch-easing-in-out': 'canProtoEasing',
  'sketch-easing-back-in': 'canProtoEasing',
  'sketch-easing-back-out': 'canProtoEasing',
  'sketch-easing-back-both': 'canProtoEasing',
  'sketch-preserve-scroll': 'canProtoAnimation',
  'sketch-go-to-target': 'canProtoGoToTarget',
  'sketch-scroll-none': 'canProtoScroll',
  'sketch-scroll-vertical': 'canProtoScroll',
  'sketch-scroll-horizontal': 'canProtoScroll',
  'sketch-scroll-both': 'canProtoScroll',
  'sketch-viewport-frame': 'canProtoViewport',
  'sketch-viewport-custom': 'canProtoViewport',
  'sketch-scroll-fixed': 'canProtoFixed',
  'sketch-visibility-show': 'canProtoVisibility',
  'sketch-visibility-hide': 'canProtoVisibility',
  'sketch-visibility-toggle': 'canProtoVisibility',
  'sketch-visibility-hover': 'canProtoVisibilityTrigger',
  'sketch-visibility-press': 'canProtoVisibilityTrigger',
  'sketch-visibility-both': 'canProtoVisibilityTrigger',
  'sketch-remove-interaction': 'canProtoTrigger',
  'sketch-send-to': 'canSendTo',
  'sketch-send-new-page': 'canSendTo',
  'sketch-move-to-frame': 'canMoveToFrame',
  'sketch-stack-direction-horizontal': 'canStack',
  'sketch-stack-direction-vertical': 'canStack',
  'sketch-stack-justify-start': 'canStack',
  'sketch-stack-justify-center': 'canStack',
  'sketch-stack-justify-end': 'canStack',
  'sketch-stack-justify-between': 'canStack',
  'sketch-stack-justify-evenly': 'canStack',
  'sketch-stack-justify-around': 'canStack',
  'sketch-stack-align-start': 'canStack',
  'sketch-stack-align-center': 'canStack',
  'sketch-stack-align-end': 'canStack',
  'sketch-stack-align-stretch': 'canStack',
  'sketch-stack-wrap': 'canStack',
  'sketch-stack-wrap-start': 'canStackWrap',
  'sketch-stack-wrap-center': 'canStackWrap',
  'sketch-stack-wrap-end': 'canStackWrap',
  'sketch-stack-wrap-between': 'canStackWrap',
  'sketch-stack-wrap-evenly': 'canStackWrap',
  'sketch-stack-wrap-around': 'canStackWrap',
  'sketch-stack-include-borders': 'canStack',
  'sketch-stack-layering-first': 'canStack',
  'sketch-stack-layering-last': 'canStack',
  'sketch-set-thumbnail': 'canSetThumbnail',
  'sketch-view-pixel-fitting': 'canvas',
  'sketch-view-prototyping': 'canvas',
  'sketch-view-selection': 'canvas',
  'sketch-view-highlight': 'canvas',
  'sketch-view-guides': 'canvas',
  'sketch-view-rulers': 'canvas',
  'sketch-view-grid': 'canvas',
  'sketch-view-layout': 'canvas',
  'sketch-view-minimap': 'canvas',
  'sketch-view-comments': 'canvas',
  'sketch-view-resolved': 'canvas',
  'sketch-view-pixel-preview': 'canvas',
})

const CAPABILITY_BY_PATH = Object.freeze({
  'Edit > Paste > Paste': 'canInsert',
  'Edit > Paste > Paste Over Selection': 'mutable',
  'Edit > Paste > Paste and Replace': 'mutable',
  'Edit > Paste > Paste as Rich Text': 'canInsert',
  'Edit > Paste > Paste in Place': 'canInsert',
  'Edit > Paste > Paste Style': 'mutable',
  'Edit > Paste > Paste Style without Corners': 'mutable',
  'Edit > Paste > Paste Fills': 'mutable',
  'Edit > Paste > Paste and Replace Fills': 'mutable',
  'Edit > Paste > Paste Image as Fill': 'mutable',
  'Edit > Paste > Paste Borders': 'mutable',
  'Edit > Paste > Paste and Replace Borders': 'mutable',
  'Edit > Paste > Paste Shadows': 'mutable',
  'Edit > Paste > Paste and Replace Shadows': 'mutable',
  'Edit > Paste > Paste Inner Shadows': 'mutable',
  'Edit > Paste > Paste and Replace Inner Shadows': 'mutable',
  'Edit > Paste > Paste Effects': 'mutable',
  'Edit > Paste > Paste Position': 'mutable',
  'Edit > Paste > Paste Size': 'mutable',
  'Edit > Paste > Paste Layout': 'mutable',
  'Edit > Paste > Paste Interactions': 'mutable',
  'Edit > Duplicate > Duplicate': 'mutable',
  'Edit > Duplicate > Duplicate Behind': 'mutable',
  'Edit > Duplicate > Duplicate Without Interactions': 'mutable',
  'Edit > Select > Select All': 'hasPageLayers',
  'Edit > Select > Select All Including Locked and Hidden': 'hasPageLayers',
  'Edit > Select > Select All Frames and Graphics': 'hasTopLevelFrames',
  'Edit > Select > Select Matching Layers': 'hasSelection',
  'Edit > Select > Select Next': 'hasSelection',
  'Edit > Select > Select Previous': 'hasSelection',
  'Edit > Select > Select Children': 'canSelectChildren',
  'Edit > Select > Select Parent': 'canSelectParent',
  'Edit > Select > Select Containing Component': 'canEditParentComponent',
  'Edit > Select > Deselect': 'hasSelection',
  'Edit > Select > Marquee': 'canvas',
  'Edit > Select > Find Layer': 'canvas',
  'Edit > Rename All…': 'canRenameAll',
  'Layer > Size to Fit': 'canFitFrame',
  'Layer > Size to Fill': 'canSizeToFill',
  'Layer > Width > Fixed': 'mutable',
  'Layer > Width > Fit': 'mutable',
  'Layer > Width > Fill': 'mutable',
  'Layer > Width > Relative': 'mutable',
  'Layer > Width > Size to Fit': 'canFitFrame',
  'Layer > Width > Size to Fill': 'canSizeToFill',
  'Layer > Height > Fixed': 'mutable',
  'Layer > Height > Fit': 'mutable',
  'Layer > Height > Fill': 'mutable',
  'Layer > Height > Relative': 'mutable',
  'Layer > Height > Size to Fit': 'canFitFrame',
  'Layer > Height > Size to Fill': 'canSizeToFill',
  'Layer > Create Component': 'mutable',
  'Layer > Replace Component…': 'mutable',
  'Layer > Replace Graphic Template…': 'mutable',
  'Layer > Style > Add Tint': 'mutable',
  'Layer > Style > Add Fill': 'mutable',
  'Layer > Style > Add Border': 'mutable',
  'Layer > Style > Add Shadow': 'mutable',
  'Layer > Style > Add Inner Shadow': 'mutable',
  'Layer > Style > Move Fills to Tints': 'mutable',
  'Layer > Style > Copy Fills to Tints': 'mutable',
  'Layer > Style > Set as Default Style': 'mutable',
  'Layer > Style > Add Glass': 'mutable',
  'Layer > Style > Add Fade': 'mutable',
  'Layer > Style > Add Layer Blur': 'mutable',
  'Layer > Style > Add Background Blur': 'mutable',
  'Layer > Style > Add Motion & Zoom Blur': 'mutable',
  'Layer > Style > Fill Rule > Even-Odd': 'canFillRule',
  'Layer > Style > Fill Rule > Non-Zero': 'canFillRule',
  'Layer > Style > Toggle Fills': 'mutable',
  'Layer > Style > Toggle Borders': 'mutable',
  'Layer > Style > Swap Fills and Borders': 'mutable',
  'Layer > Style > Pick Color': 'canvas',
  'Layer > Style > Remove Unused Styles': 'mutable',
  'Layer > Shared Style > Create Style': 'canSharedStyleCreate',
  'Layer > Shared Style > Rename Style': 'canSharedStyleLocal',
  'Layer > Shared Style > Detach from Style': 'canSharedStyleLinked',
  'Layer > Shared Style > Update Style': 'canSharedStyleLocal',
  'Layer > Shared Style > Reset Overrides': 'canSharedStyleReset',
  'Layer > Shared Style > Unlink from Library': 'canSharedStyleLibrary',
  'Layer > Shared Style > Unlink and Update Style': 'canSharedStyleLibrary',
  'Layer > Shared Style > Select Layers Using Style': 'canSharedStyleLinked',
  'Layer > Corners > Auto': 'canEditCorners',
  'Layer > Corners > Max': 'canEditCorners',
  'Layer > Corners > Rounded': 'canEditCorners',
  'Layer > Corners > Smooth': 'canEditCorners',
  'Layer > Corners > Angled': 'canEditCorners',
  'Layer > Corners > Inside Square': 'canEditCorners',
  'Layer > Corners > Inside Arc': 'canEditCorners',
  'Layer > Corners > Reset to Default': 'canEditCorners',
  'Layer > Image > Replace…': 'canReplaceImage',
  'Layer > Image > Remove Background from People': 'canRemoveBg',
  'Layer > Image > Remove Background from Object': 'canRemoveBg',
  'Layer > Image > Trim Transparency': 'canTrimImage',
  'Layer > Image > Reduce Image Size…': 'canReduceImage',
  'Layer > Image > Replace Image with Fill': 'canReplaceImageFill',
  'Layer > Data > Refresh Data': 'mutable',
  'Layer > Data > Disconnect from Data Source': 'mutable',
  'Layer > Data > Data Source…': 'mutable',
  'Layer > Edit Parent Component': 'canEditParentComponent',
  'Layer > Round to Pixel': 'mutable',
  'Layer > Pin > Auto Pin': 'canAutoPinSelection',
  'Layer > Pin > Auto Pin Contents': 'canAutoPinContents',
  'Layer > Pin > Pin to Left': 'mutable',
  'Layer > Pin > Pin to Right': 'mutable',
  'Layer > Pin > Pin to Top': 'mutable',
  'Layer > Pin > Pin to Bottom': 'mutable',
  'Layer > Pin > Pin to All': 'mutable',
  'Layer > Pin > Pin to None': 'mutable',
  'Layer > Pin > Reset Pins to Default': 'mutable',
  'Layer > Transform > Transform': 'canTransform',
  'Layer > Transform > Rotate': 'mutable',
  'Layer > Transform > Rotate 90° Left': 'mutable',
  'Layer > Transform > Rotate 90° Right': 'mutable',
  'Layer > Transform > Scale…': 'mutable',
  'Layer > Transform > Flip Horizontal': 'mutable',
  'Layer > Transform > Flip Vertical': 'mutable',
  'Layer > Path > Join': 'canJoinPaths',
  'Layer > Path > Scissors': 'canPathTools',
  'Layer > Path > Offset…': 'canPathTools',
  'Layer > Path > Reverse Order': 'canReverseOrder',
  'Layer > Path > Rotate Copies…': 'mutable',
  'Layer > Combine > Add': 'canBoolean',
  'Layer > Combine > Union': 'canBoolean',
  'Layer > Combine > Subtract': 'canBoolean',
  'Layer > Combine > Intersect': 'canBoolean',
  'Layer > Combine > Exclude': 'canBoolean',
  'Layer > Combine > Flatten': 'canFlatten',
  'Layer > Mask > Use as Mask': 'canMaskSelection',
  'Layer > Mask > Mask Image': 'canMaskImage',
  'Layer > Mask > Ignore Underlying Mask': 'canIgnoreMask',
  'Layer > Mask > Mask Mode > Outline Mask': 'mutable',
  'Layer > Mask > Mask Mode > Alpha Mask': 'mutable',
  'Layer > Clip Content': 'mutable',
  'Layer > Flatten Selection to Bitmap': 'canFlattenBitmap',
  'Layer > Resize to Original Size': 'canResizeOriginal',
  'Layer > Edit Bitmap': 'canEditBitmap',
  'Layer > Convert to Outlines': 'canOutlineStroke',
  'Layer > Convert to Vector': 'canConvertVector',
  'Layer > Rasterize & Convert > Flatten Selection to Bitmap': 'canFlattenBitmap',
  'Layer > Rasterize & Convert > Resize to Original Size': 'canResizeOriginal',
  'Layer > Rasterize & Convert > Edit Bitmap': 'canEditBitmap',
  'Layer > Rasterize & Convert > Convert to Outlines': 'canOutlineStroke',
  'Layer > Rasterize & Convert > Convert to Vector': 'canConvertVector',
  'Layer > Select Containing Component': 'canEditParentComponent',
  'Text > Insert Text': 'canInsert',
  'Text > Change Typeface…': 'canText',
  'Text > Bold': 'canText',
  'Text > Italic': 'canText',
  'Text > Underline': 'canText',
  'Text > Strikethrough': 'canText',
  'Text > Bigger': 'canText',
  'Text > Smaller': 'canText',
  'Text > Text on Path': 'canText',
  'Text > Kern > Use Default': 'canText',
  'Text > Kern > Use None': 'canText',
  'Text > Kern > Tighten': 'canText',
  'Text > Kern > Loosen': 'canText',
  'Text > Ligature > Use Default': 'canText',
  'Text > Ligature > Use None': 'canText',
  'Text > Ligature > Use All': 'canText',
  'Text > Transformation > None': 'canText',
  'Text > Transformation > Uppercase': 'canText',
  'Text > Transformation > Lowercase': 'canText',
  'Text > List Type > None': 'canText',
  'Text > List Type > Numbered': 'canText',
  'Text > List Type > Bullet': 'canText',
  'Text > List Type > List Options…': 'canText',
  'Text > Baseline > Use Default': 'canText',
  'Text > Baseline > Superscript': 'canText',
  'Text > Baseline > Subscript': 'canText',
  'Text > Baseline > Raise': 'canText',
  'Text > Baseline > Lower': 'canText',
  'Text > Align > Align Left': 'canText',
  'Text > Align > Align Center': 'canText',
  'Text > Align > Align Right': 'canText',
  'Text > Align > Justify': 'canText',
  'Text > Align > Align Top': 'canText',
  'Text > Align > Align Middle': 'canText',
  'Text > Align > Align Bottom': 'canText',
  'Text > OpenType Features > Standard Ligatures': 'canText',
  'Text > OpenType Features > Discretionary Ligatures': 'canText',
  'Text > OpenType Features > Tabular Numbers': 'canText',
  'Text > Reverse Writing Direction': 'canText',
  'Text > Convert to Outlines': 'canOutlineStroke',
  'Prototype > Preview Prototype…': 'canPreviewPrototype',
  'Prototype > Interaction > Create Interaction': 'canCreateInteraction',
  'Prototype > Interaction > Link to Previous Frame': 'canWirePrototype',
  'Prototype > Use Frame as Start Point': 'canSetPrototypeStart',
  'Prototype > Convert to Hotspot Layer': 'canConvertToHotspot',
  'Prototype > Remove All Interactions': 'canRemovePrototypeLinks',
  'Arrange > Move Forward': 'canBringForward',
  'Arrange > Move to Front': 'canBringForward',
  'Arrange > Move Backward': 'canSendBackward',
  'Arrange > Move to Back': 'canSendBackward',
  'Arrange > Move to Parent': 'canMoveUp',
  'Arrange > Move to Canvas': 'canMoveUp',
  'Arrange > Stack > Add Stack Layout': 'mutable',
  'Arrange > Stack > Remove Stack Layout': 'canStack',
  'Arrange > Smart Layout (Legacy) > No Layout': 'mutable',
  'Arrange > Smart Layout (Legacy) > Top to Bottom': 'mutable',
  'Arrange > Smart Layout (Legacy) > Middle': 'mutable',
  'Arrange > Smart Layout (Legacy) > Bottom to Top': 'mutable',
  'Arrange > Smart Layout (Legacy) > Left to Right': 'mutable',
  'Arrange > Smart Layout (Legacy) > Center': 'mutable',
  'Arrange > Smart Layout (Legacy) > Right to Left': 'mutable',
  'Arrange > Align > Left': 'canAlign',
  'Arrange > Align > Horizontally': 'canAlign',
  'Arrange > Align > Right': 'canAlign',
  'Arrange > Align > Top': 'canAlign',
  'Arrange > Align > Vertically': 'canAlign',
  'Arrange > Align > Bottom': 'canAlign',
  'Arrange > Align > Align in Frame > Left in Frame': 'canAlign',
  'Arrange > Align > Align in Frame > Horizontally in Frame': 'canAlign',
  'Arrange > Align > Align in Frame > Right in Frame': 'canAlign',
  'Arrange > Align > Align in Frame > Top in Frame': 'canAlign',
  'Arrange > Align > Align in Frame > Vertically in Frame': 'canAlign',
  'Arrange > Align > Align in Frame > Bottom in Frame': 'canAlign',
  'Arrange > Distribute > Horizontally': 'canDistribute',
  'Arrange > Distribute > Vertically': 'canDistribute',
  'Arrange > Tidy': 'canTidy',
  'Arrange > Make Grid…': 'canMakeGrid',
  'Arrange > Hide/Show Layers': 'mutable',
  'Arrange > Lock/Unlock Layers': 'mutable',
  'Arrange > Ignore Stack': 'mutable',
  'Arrange > Container > Frame': 'mutable',
  'Arrange > Container > Graphic': 'mutable',
  'Arrange > Container > Group': 'mutable',
  'Arrange > Container > Section': 'mutable',
  'Arrange > Container > Set as Template': 'mutable',
  'Arrange > Group as Frame': 'mutable',
  'Arrange > Group as Graphic': 'mutable',
  'Arrange > Group as Section': 'mutable',
  'Plugins > Developer > Copy Layer ID': 'hasSelection',
  'View > Center Selection': 'hasSelection',
  'View > Sidebar > Focus Layer List': 'canvas',
  'View > Sidebar > Collapse All Groups': 'canvas',
  'View > Sidebar > Reveal Selection in Layer List': 'hasSelection',
  'View > Canvas Display > Lock Guides': 'canvas',
  'View > Canvas Display > Reset Ruler Origin': 'canvas',
  'View > Canvas Display > Grid Settings…': 'canvas',
  'View > Canvas Display > Layout Settings…': 'canvas',
  'View > Canvas Display > Hide All Grids and Layouts': 'canvas',
  'View > Previous Frame': 'hasNavigableFrames',
  'View > Next Frame': 'hasNavigableFrames',
  'View > Fit Canvas': 'hasPageLayers',
  'View > Zoom to Selection': 'hasSelection',
  'View > Toggle Pixel Grid': 'canvas',
  'View > Outlines': 'canvas',
  'View > Actual Size': 'canvas',
  'View > Zoom In': 'canvas',
  'View > Zoom Out': 'canvas',
})

const VALID_SKETCH_MENU_CAPABILITIES = new Set(SKETCH_MENU_CAPABILITIES)
const CAP_ID_PREFIX = 'sketch-cap:'

function capabilityForTemplateItem(item, path) {
  if (typeof item.id === 'string') {
    if (Object.hasOwn(CAPABILITY_BY_ID, item.id)) return CAPABILITY_BY_ID[item.id]
    if (item.id.startsWith('sketch-insert-data:')) return 'canInsert'
    if (item.id.startsWith('sketch-populate-data:')) return 'mutable'
    if (item.id.startsWith('text-feature-')) return 'canText'
  }
  if (Object.hasOwn(CAPABILITY_BY_PATH, path)) return CAPABILITY_BY_PATH[path]
  if (path.startsWith('Insert > ')) return 'canInsert'
  return undefined
}

export function sketchCapabilityForId(id) {
  if (typeof id !== 'string') return undefined
  if (id.startsWith(CAP_ID_PREFIX)) {
    const end = id.indexOf(':', CAP_ID_PREFIX.length)
    if (end <= CAP_ID_PREFIX.length) return undefined
    const capability = id.slice(CAP_ID_PREFIX.length, end)
    return VALID_SKETCH_MENU_CAPABILITIES.has(capability) ? capability : undefined
  }
  if (Object.hasOwn(CAPABILITY_BY_ID, id)) return CAPABILITY_BY_ID[id]
  if (id.startsWith('sketch-insert-data:')) return 'canInsert'
  if (id.startsWith('sketch-populate-data:')) return 'mutable'
  if (id.startsWith('text-feature-')) return 'canText'
  return undefined
}

const MAX_CUSTOM_ID_CAPABILITIES = 1024
const customItemCapabilities = new WeakMap()
const customIdCapabilities = new Map()

function rememberCustomCapability(item, capability) {
  customItemCapabilities.set(item, capability)
  if (typeof item.id === 'string') {
    if (!capability) {
      customIdCapabilities.delete(item.id)
      return
    }
    if (customIdCapabilities.has(item.id)) customIdCapabilities.delete(item.id)
    customIdCapabilities.set(item.id, capability)
    if (customIdCapabilities.size > MAX_CUSTOM_ID_CAPABILITIES) {
      const oldest = customIdCapabilities.keys().next().value
      if (oldest !== undefined) customIdCapabilities.delete(oldest)
    }
  }
}

/** Stamps locale-independent capability IDs onto Sketch menu items before
 * localizeNativeMenu runs so Electron preserves them on MenuItem instances. */
export function attachSketchMenuCapabilities(template) {
  let seq = 0
  const visited = new Set()
  const visit = (items, parent) => {
    if (!Array.isArray(items) || visited.has(items)) return
    visited.add(items)
    for (const item of items) {
      if (!item || typeof item !== 'object' || item.type === 'separator') continue
      const path = parent ? `${parent} > ${item.label}` : String(item.label ?? '')
      if (Array.isArray(item.submenu)) {
        visit(item.submenu, path)
        continue
      }
      if (item.id) {
        if (
          item.id === 'sketch-edit-source' ||
          item.id === 'sketch-rename-last-format' ||
          sketchCapabilityForId(item.id)
        ) {
          continue
        }
        const capability = capabilityForTemplateItem(item, path)
        rememberCustomCapability(item, capability ?? null)
        continue
      }
      const capability = capabilityForTemplateItem(item, path)
      if (capability) item.id = `${CAP_ID_PREFIX}${capability}:${++seq}`
    }
  }
  visit(template, '')
  return template
}

function resolveMenuItemCapability(item, path, isSubmenu) {
  if (item.id === 'sketch-edit-source') {
    return { item, capability: 'canEditSelection', respectLibraryEdit: true }
  }
  if (item.id === 'sketch-rename-last-format') {
    return { item, capability: 'mutable', requireCurrentEnabled: true }
  }
  let capability
  if (customItemCapabilities.has(item)) {
    capability = customItemCapabilities.get(item) ?? undefined
  } else if (typeof item.id === 'string') {
    capability = sketchCapabilityForId(item.id) ?? customIdCapabilities.get(item.id)
  }
  if (!capability && !isSubmenu) {
    capability = capabilityForTemplateItem(item, path)
  }
  return capability ? { item, capability } : null
}

function indexSketchCapabilityItems(menu) {
  const entries = []
  const visited = new Set()
  const visit = (list, parent) => {
    if (!list || visited.has(list)) return
    visited.add(list)
    for (const item of list) {
      if (!item || typeof item !== 'object' || item.type === 'separator') continue
      const path = parent ? `${parent} > ${item.label}` : String(item.label ?? '')
      const sub = item.submenu?.items ?? item.submenu
      const isSubmenu = Array.isArray(sub)
      const entry = resolveMenuItemCapability(item, path, isSubmenu)
      if (entry) entries.push(entry)
      if (isSubmenu) visit(sub, path)
    }
  }
  visit(menu.items ?? menu, '')
  return entries
}

/** Updates every capability-gated Sketch MenuItem in place. When capabilities
 * is null/undefined, existing enabled states are preserved for legacy callers. */
export function applySketchMenuCapabilities(menu, capabilities, { active = true, sketchLibraryEdit = 'none', sketchRenameFormat = false } = {}) {
  if (!menu || !capabilities) return 0
  const isActive = Boolean(active)
  const entries = indexSketchCapabilityItems(menu)
  let updated = 0
  for (const entry of entries) {
    let next = isActive && Object.hasOwn(capabilities, entry.capability) && capabilities[entry.capability] === true
    if (entry.respectLibraryEdit) next = next && sketchLibraryEdit !== 'unavailable'
    else if (entry.requireCurrentEnabled) next = next && Boolean(sketchRenameFormat)
    if (entry.item.enabled !== next) {
      entry.item.enabled = next
      updated++
    }
  }
  return updated
}
