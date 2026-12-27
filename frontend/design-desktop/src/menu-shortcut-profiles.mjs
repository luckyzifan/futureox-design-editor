import { nativeAcceleratorFromShortcut } from './keyboard-shortcuts.mjs'

/** Profile-specific accelerator overrides for the Electron native menus.
 *
 * Default `follow-layout` menus stay byte-for-byte unchanged. When an explicit
 * shortcut profile is decoupled from the UI layout, existing native menu rows
 * adopt the selected profile's chords (or lose an accelerator the profile does
 * not bind). Commands and chords mirror shortcut-profiles.ts for supported
 * menu rows; keep this table and its parity test in sync when profile bindings
 * change. */
const PATH_COMMANDS = {
  "Arrange > Align Bottom": "align-bottom",
  "Arrange > Align Horizontal Centers": "align-horizontal-center",
  "Arrange > Align Left": "align-left",
  "Arrange > Align Right": "align-right",
  "Arrange > Align Top": "align-top",
  "Arrange > Align Vertical Centers": "align-vertical-center",
  "Arrange > Align > Bottom": "align-bottom",
  "Arrange > Align > Horizontally": "align-horizontal-center",
  "Arrange > Align > Left": "align-left",
  "Arrange > Align > Right": "align-right",
  "Arrange > Align > Top": "align-top",
  "Arrange > Align > Vertically": "align-vertical-center",
  "Arrange > Fit Layers to Pixel Bounds": "toggle-pixel-snapping",
  "Arrange > Move Backward": "send-backward",
  "Arrange > Move Forward": "bring-forward",
  "Arrange > Bring to Front": "bring-to-front",
  "Arrange > Group as Frame": "frame-selection",
  "Arrange > Group as Section": "section-selection",
  "Arrange > Ignore Stack": "sketch-ignore-stack",
  "Arrange > Move to Back": "send-to-back",
  "Arrange > Move to Front": "bring-to-front",
  "Arrange > Move to Parent": "sketch-move-up",
  "Arrange > Send to Back": "send-to-back",
  "Arrange > Stack > Add Stack Layout": "auto-layout",
  "Arrange > Stack > Remove Stack Layout": "remove-auto-layout",
  "Edit > Copy as PNG": "copy-as-png",
  "Edit > Duplicate > Duplicate Behind": "duplicate-behind",
  "Edit > Paste > Paste as Rich Text": "paste-as-rich-text",
  "Edit > Paste > Paste Style without Corners": "paste-properties-no-corners",
  "Edit > Select Inverse": "select-inverse",
  "Edit > Select Matching": "select-matching",
  "Edit > Find…": "open-layer-find",
  "Edit > Find Next": "find-next",
  "Edit > Find Previous": "find-previous",
  "Edit > Pick Color": "set-tool-eyedropper",
  "Edit > Select > Select All Frames and Graphics": "select-all-top-level",
  "Edit > Select > Select All Including Locked and Hidden": "select-all-force",
  "Edit > Select > Select Containing Component": "select-containing-symbol",
  "Edit > Select > Select Matching Layers": "select-matching",
  "Edit > Select > Select Parent": "select-parent",
  "Edit > Select Parent": "select-parent",
  "File > Document Settings…": "sketch-document-settings",
  "File > Show or Hide Agents": "sketch-toggle-agents",
  "File > Start or Resume Session": "sketch-start-agent-session",
  "Insert > Graphic": "set-tool-graphic",
  "Insert > Pen": "set-tool-pen",
  "Insert > Pencil": "set-tool-pencil",
  "Insert > Section": "set-tool-section",
  "Insert > Slice": "set-tool-slice",
  "Layer > Component > Detach All Contents": "sketch-detach-all-contents",
  "Layer > Component > Detach": "detach-instance",
  "Layer > Convert to Outlines": "outline-stroke",
  "Layer > Combine > Add": "boolean-add",
  "Layer > Combine > Union": "boolean-union",
  "Layer > Combine > Subtract": "boolean-subtract",
  "Layer > Combine > Intersect": "boolean-intersect",
  "Layer > Combine > Exclude": "boolean-exclude",
  "Layer > Combine > Flatten": "flatten",
  "Layer > Mask > Use as Mask": "mask-selection",
  "Layer > Mask > Mask Image": "mask-image",
  "Layer > Rasterize & Convert > Convert to Outlines": "outline-stroke",
  "Layer > Create Component": "create-component",
  "Layer > Data > Refresh Data": "sketch-refresh-data",
  "Layer > Edit Parent Component": "edit-parent-component",
  "Layer > Edit": "edit-selection",
  "Layer > Pin > Auto Pin Contents": "auto-pin-contents",
  "Layer > Pin > Auto Pin": "auto-pin-selection",
  "Layer > Replace Component…": "sketch-replace-with-component",
  "Layer > Replace Graphic Template…": "sketch-replace-graphic-template",
  "Layer > Round to Pixel": "round-to-pixel",
  "Layer > Shared Style > Reset Overrides": "sketch-style-reset",
  "Layer > Size to Fit": "fit-frame-content",
  "Layer > Style > Pick Color": "set-tool-eyedropper",
  "Layer > Style > Toggle Borders": "toggle-sketch-borders",
  "Layer > Style > Toggle Fills": "toggle-sketch-fills",
  "Layer > Transform > Rotate": "toggle-rotation-origin",
  "Layer > Transform > Transform": "sketch-transform",
  "Object > Add Auto Layout": "auto-layout",
  "Object > Detach Instance": "detach-instance",
  "Object > Collapse Layers": "sketch-collapse-layers",
  "Object > Create Component": "create-component",
  "Object > Main Component > Go to Main Component": "go-to-main-component",
  "Object > More Layout Options > Suggest Auto Layout": "suggest-auto-layout",
  "Object > Multi-edit variants": "toggle-multi-edit-variants",
  "Object > Flatten": "flatten",
  "Object > Frame Selection": "frame-selection",
  "Object > Outline Stroke": "outline-stroke",
  "Object > Remove Auto Layout": "remove-auto-layout",
  "Object > Remove Fill": "remove-fill",
  "Object > Remove Stroke": "remove-stroke",
  "Object > Slots > Convert to Slot": "convert-to-slot",
  "Object > Use as Mask": "mask-selection",
  "Plugins > Run Last Plugin": "figma-run-last-plugin",
  "Prototype > Interaction > Create Interaction": "sketch-create-interaction",
  "Text > Adjust > Decrease Font Size": "decrease-font-size",
  "Text > Adjust > Increase Font Size": "increase-font-size",
  "Text > Adjust > Increase Indentation": "increase-text-indentation",
  "Text > Adjust > Decrease Indentation": "decrease-text-indentation",
  "Text > Align > Align Center": "text-align-center",
  "Text > Align > Align Left": "text-align-left",
  "Text > Align > Align Right": "text-align-right",
  "Text > Bigger": "increase-font-size",
  "Text > Bulleted List": "text-bullet-list",
  "Text > List Type > Bullet": "text-bullet-list",
  "Text > List Type > Numbered": "text-numbered-list",
  "Text > Change Typeface…": "text-change-typeface",
  "Text > Kern > Loosen": "increase-letter-spacing",
  "Text > Kern > Tighten": "decrease-letter-spacing",
  "Text > Numbered List": "text-numbered-list",
  "Text > Smaller": "decrease-font-size",
  "Vector > Delete and Heal Selection": "delete-and-heal",
  "Vector > Flatten": "flatten",
  "Vector > Join Selection": "join-paths",
  "Vector > Smooth Join Selection": "smooth-join",
  "View > Canvas Display > Grid Settings…": "sketch-grid-settings",
  "View > Canvas Display > Layout Settings…": "sketch-layout-settings",
  "View > Canvas Display > Rulers": "toggle-rulers",
  "View > Canvas Display > Show Grid": "toggle-grid",
  "View > Canvas Display > Show Layout": "toggle-layout-guides",
  "View > Canvas Display > Show Minimap": "toggle-overview",
  "View > Center Selection": "center-selection",
  "View > Layout Grids": "toggle-layout-guides",
  "View > Fit Canvas": "zoom-fit",
  "View > Interface Scale > Make Bigger": "interface-scale-in",
  "View > Interface Scale > Make Smaller": "interface-scale-out",
  "View > Interface Scale > Reset to Default": "interface-scale-reset",
  "View > Minimize UI": "minimize-ui",
  "View > Next Frame": "zoom-next-frame",
  "View > Find Next Frame": "zoom-next-frame",
  "View > Outlines": "toggle-outlines",
  "View > Outlines > Show Outlines": "toggle-outlines",
  "View > Panels > Open Layers Panel": "show-layers-panel",
  "View > Panels > Open Assets Panel": "show-assets-panel",
  "View > Panels > Open Design Panel": "show-design-panel",
  "View > Panels > Open Prototype Panel": "show-prototype-panel",
  "View > Pixel Grid": "toggle-pixel-grid",
  "View > Previous Frame": "zoom-previous-frame",
  "View > Find Previous Frame": "zoom-previous-frame",
  "View > Rulers": "toggle-rulers",
  "View > Show Prototyping": "sketch-show-prototyping",
  "View > Show/Hide Inspector": "toggle-right-inspector",
  "View > Show/Hide Sidebar": "toggle-left-sidebar",
  "View > Show/Hide UI": "toggle-ui",
  "View > Sidebar > Show/Hide Sidebar": "toggle-left-sidebar",
  "View > Sidebar > Collapse All Groups": "sketch-collapse-layers",
  "View > Sidebar > Focus Layer List": "sketch-focus-layers",
  "View > Sidebar > Reveal Selection in Layer List": "sketch-reveal-layer",
  "View > Toggle Pixel Grid": "toggle-pixel-grid",
  "View > Zoom to Fit": "zoom-fit",
  "View > Zoom to Selection": "zoom-selection"
}

const DECOUPLED_COMBOS = {
  "mac:sketch": {
    "sketch-document-settings": null,
    "sketch-toggle-agents": null,
    "sketch-start-agent-session": null,
    "select-all-force": null,
    "select-all-top-level": null,
    "select-matching": null,
    "select-parent": "\\",
    "select-containing-symbol": null,
    "set-tool-section": "Shift+S",
    "set-tool-graphic": null,
    "set-tool-pen": "P",
    "set-tool-pencil": "Shift+P",
    "set-tool-slice": "Ctrl+Shift+S",
    "edit-selection": null,
    "fit-frame-content": null,
    "create-component": "Mod+Alt+K",
    "sketch-replace-with-component": null,
    "detach-instance": "Mod+Alt+B",
    "sketch-detach-all-contents": null,
    "toggle-sketch-fills": null,
    "toggle-sketch-borders": null,
    "set-tool-eyedropper": "I",
    "sketch-style-reset": null,
    "edit-parent-component": null,
    "auto-pin-selection": null,
    "auto-pin-contents": null,
    "toggle-rotation-origin": null,
    "text-change-typeface": null,
    "increase-font-size": "Mod+Shift+.",
    "decrease-font-size": "Mod+Shift+,",
    "decrease-letter-spacing": "Alt+,",
    "increase-letter-spacing": "Alt+.",
    "text-align-left": "Mod+Alt+L",
    "text-align-center": "Mod+Alt+T",
    "text-align-right": "Mod+Alt+R",
    "sketch-create-interaction": null,
    "bring-to-front": "]",
    "send-to-back": "[",
    "auto-layout": "Shift+A",
    "remove-auto-layout": "Alt+Shift+A",
    "sketch-ignore-stack": null,
    "frame-selection": "Mod+Alt+G",
    "center-selection": null,
    "sketch-show-prototyping": null,
    "toggle-left-sidebar": "Mod+Shift+\\",
    "toggle-rulers": "Shift+R",
    "toggle-grid": null,
    "sketch-grid-settings": null,
    "toggle-layout-guides": "Shift+G",
    "sketch-layout-settings": null,
    "toggle-overview": null,
    "toggle-right-inspector": null,
    "toggle-ui": "Mod+\\",
    "zoom-fit": "Shift+1",
    "zoom-selection": "Shift+2",
    "toggle-pixel-grid": "Shift+'",
    "toggle-outlines": "Mod+Y",
    "outline-stroke": "Mod+Shift+O",
    "sketch-collapse-layers": null,
    "flatten": "Mod+E",
    "sketch-focus-layers": null,
    "sketch-reveal-layer": null
  },
  "mac:figma": {
    "copy-as-png": null,
    "set-tool-eyedropper": "Ctrl+C",
    "open-layer-find": null,
    "select-parent": null,
    "toggle-pixel-grid": "Ctrl+X",
    "toggle-rulers": "Ctrl+R",
    "toggle-outlines": "Shift+O",
    "outline-stroke": "Mod+Alt+O",
    "toggle-ui": "Mod+.",
    "minimize-ui": null,
    "toggle-left-sidebar": null,
    "zoom-fit": "Mod+1",
    "zoom-selection": "Mod+2",
    "interface-scale-in": null,
    "interface-scale-out": null,
    "interface-scale-reset": null,
    "frame-selection": "Mod+F",
    "auto-layout": "Mod+L",
    "remove-auto-layout": "Mod+Alt+L",
    "detach-instance": "Mod+Shift+Y",
    "flatten": null,
    "remove-fill": null,
    "remove-stroke": null,
    "increase-font-size": "Mod+Alt+=",
    "decrease-font-size": "Mod+Alt+-",
    "bring-to-front": "Mod+Alt+]",
    "send-to-back": "Mod+Alt+[",
    "align-left": null,
    "align-horizontal-center": null,
    "align-right": null,
    "align-top": null,
    "align-vertical-center": null,
    "align-bottom": null,
    "join-paths": null,
    "smooth-join": null,
    "delete-and-heal": null,
    "figma-run-last-plugin": null,
    "toggle-layout-guides": "Ctrl+L",
    "create-component": "Mod+Y",
    "go-to-main-component": null,
    "convert-to-slot": null,
    "suggest-auto-layout": null,
    "toggle-multi-edit-variants": null,
    "select-matching": "Mod+Shift+M",
    "select-inverse": null,
    "sketch-collapse-layers": null
  },
  "other:sketch": {
    "toggle-outlines": "Mod+Y",
    "sketch-document-settings": null,
    "sketch-toggle-agents": null,
    "sketch-start-agent-session": null,
    "duplicate-behind": null,
    "select-all-force": null,
    "select-matching": null,
    "section-selection": null,
    "paste-properties-no-corners": null,
    "select-parent": "\\",
    "select-containing-symbol": null,
    "set-tool-section": "Shift+S",
    "set-tool-graphic": null,
    "set-tool-pen": "P",
    "set-tool-pencil": "Shift+P",
    "set-tool-slice": "Mod+Alt+Shift+S",
    "edit-selection": null,
    "fit-frame-content": null,
    "sketch-replace-with-component": null,
    "detach-instance": "Mod+Alt+B",
    "sketch-detach-all-contents": null,
    "toggle-sketch-fills": null,
    "toggle-sketch-borders": null,
    "set-tool-eyedropper": "I",
    "sketch-style-reset": null,
    "sketch-refresh-data": null,
    "edit-parent-component": null,
    "round-to-pixel": null,
    "auto-pin-selection": null,
    "auto-pin-contents": null,
    "sketch-transform": null,
    "outline-stroke": "Mod+Shift+O",
    "text-change-typeface": null,
    "increase-font-size": "Mod+Shift+.",
    "decrease-font-size": "Mod+Shift+,",
    "decrease-letter-spacing": "Mod+Shift+Alt+,",
    "increase-letter-spacing": "Mod+Shift+Alt+.",
    "text-align-left": "Mod+Alt+L",
    "text-align-center": "Mod+Shift+Alt+T",
    "text-align-right": "Mod+Alt+R",
    "sketch-create-interaction": null,
    "bring-to-front": "]",
    "send-to-back": "[",
    "sketch-move-up": null,
    "auto-layout": "Shift+A",
    "remove-auto-layout": "Alt+Shift+A",
    "frame-selection": "Mod+Alt+G",
    "center-selection": null,
    "sketch-show-prototyping": null,
    "toggle-left-sidebar": "Mod+Shift+\\",
    "toggle-right-inspector": null,
    "toggle-ui": "Mod+\\",
    "zoom-previous-frame": "Shift+N",
    "zoom-next-frame": "N",
    "toggle-pixel-grid": "Shift+'",
    "sketch-collapse-layers": null,
    "toggle-layout-guides": "Shift+G",
    "flatten": "Mod+E",
    "sketch-focus-layers": null,
    "sketch-reveal-layer": null,
    "toggle-grid": null,
    "sketch-grid-settings": null,
    "sketch-layout-settings": null,
    "toggle-overview": null,
    "toggle-rulers": "Shift+R",
    "toggle-pixel-snapping": "Mod+Shift+'",
    "select-all-top-level": null,
    "toggle-rotation-origin": null,
    "sketch-ignore-stack": null,
    "paste-as-rich-text": null
  },
  "other:figma": {
    "toggle-outlines": "Shift+O",
    "align-left": null,
    "align-horizontal-center": null,
    "align-right": null,
    "align-top": null,
    "align-vertical-center": null,
    "align-bottom": null,
    "copy-as-png": null,
    "set-tool-eyedropper": "Shift+I",
    "open-layer-find": null,
    "select-parent": null,
    "toggle-pixel-grid": "Alt+X",
    "toggle-rulers": "Alt+R",
    "toggle-ui": "Mod+.",
    "minimize-ui": null,
    "toggle-left-sidebar": null,
    "zoom-fit": "Mod+1",
    "zoom-selection": "Mod+2",
    "interface-scale-in": null,
    "interface-scale-out": null,
    "interface-scale-reset": null,
    "frame-selection": "Mod+F",
    "auto-layout": "Mod+L",
    "remove-auto-layout": "Mod+Alt+L",
    "detach-instance": "Mod+Shift+Y",
    "flatten": null,
    "outline-stroke": "Mod+Alt+O",
    "remove-fill": null,
    "remove-stroke": null,
    "text-bullet-list": null,
    "text-numbered-list": null,
    "increase-font-size": "Alt+Mod+=",
    "decrease-font-size": "Alt+Mod+-",
    "bring-to-front": "Mod+Alt+]",
    "send-to-back": "Mod+Alt+[",
    "join-paths": null,
    "smooth-join": null,
    "delete-and-heal": null,
    "figma-run-last-plugin": null,
    "toggle-layout-guides": "Alt+L",
    "create-component": "Mod+Alt+K",
    "go-to-main-component": null,
    "convert-to-slot": null,
    "suggest-auto-layout": null,
    "toggle-multi-edit-variants": null,
    "select-matching": "Mod+Shift+M",
    "select-inverse": null,
    "sketch-collapse-layers": null
  }
}

export function layoutProfile(interfaceMode) {
  return interfaceMode === 'sketch' ? 'sketch-like' : 'figma-like'
}

const MODIFIER_ORDER = ['Mod', 'Ctrl', 'Alt', 'Shift']
const MODIFIER_NAMES = { Mod: 'CmdOrCtrl', Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift' }

function formatAccelerator(combo) {
  const modifiers = new Set(combo.split('+').slice(0, -1))
  const key = combo.split('+').at(-1)
  const keyName = key === 'ArrowUp' ? 'Up' : key === 'ArrowDown' ? 'Down' : key === 'ArrowLeft' ? 'Left' : key === 'ArrowRight' ? 'Right' : key
  return [...MODIFIER_ORDER.filter(mod => modifiers.has(mod)).map(mod => MODIFIER_NAMES[mod]), keyName].join('+')
}

function resolveCustomOverride(command, shortcutOverrides, platform) {
  if (!shortcutOverrides || typeof shortcutOverrides !== 'object') return null
  if (!Object.hasOwn(shortcutOverrides, command)) return null
  const combo = shortcutOverrides[command]
  if (combo === null || combo === '') return { clear: true }
  if (typeof combo !== 'string') return null
  const accelerator = nativeAcceleratorFromShortcut(combo, platform)
  return accelerator !== undefined ? { clear: false, accelerator } : null
}

function isBareKeyAccelerator(accelerator) {
  return typeof accelerator === 'string' && accelerator.length > 0 && !accelerator.includes('+')
}

/** Applies decoupled profile chords to supported menu rows, while
 * explicit user overrides take precedence — including clearing an existing
 * accelerator ('' / null) or binding a supported row that had no initial chord. */
export function applyProfileMenuAccelerators(items, { interfaceMode, shortcutProfile, platform = process.platform, shortcutOverrides = null }) {
  const layout = layoutProfile(interfaceMode)
  const effectiveProfile = !shortcutProfile || shortcutProfile === 'follow-layout' ? layout : shortcutProfile
  const decoupled = effectiveProfile !== layout
  const hasOverrides = Boolean(shortcutOverrides && typeof shortcutOverrides === 'object' && Object.keys(shortcutOverrides).length > 0)
  if (!decoupled && !hasOverrides) return items
  const tableKey = `${platform === 'darwin' ? 'mac' : 'other'}:${interfaceMode}`
  const table = decoupled && Object.hasOwn(DECOUPLED_COMBOS, tableKey) ? DECOUPLED_COMBOS[tableKey] : null
  const visit = (list, parent) => {
    for (const item of list ?? []) {
      if (!item || typeof item !== 'object') continue
      if (Array.isArray(item.submenu)) {
        visit(item.submenu, parent ? `${parent} > ${item.label}` : String(item.label))
        continue
      }
      const path = parent ? `${parent} > ${item.label}` : String(item.label)
      const command = Object.hasOwn(PATH_COMMANDS, path) ? PATH_COMMANDS[path] : undefined
      if (!command) continue
      const custom = resolveCustomOverride(command, shortcutOverrides, platform)
      if (custom) {
        if (custom.clear) {
          delete item.accelerator
        } else {
          const hadAccelerator = typeof item.accelerator === 'string'
          item.accelerator = custom.accelerator
          if (isBareKeyAccelerator(custom.accelerator) || (!hadAccelerator && item.registerAccelerator === undefined)) {
            item.registerAccelerator = false
          }
        }
        continue
      }
      if (!table || !Object.hasOwn(table, command)) continue
      const combo = table[command]
      if (combo === null) {
        delete item.accelerator
      } else {
        const hadAccelerator = typeof item.accelerator === 'string'
        const accelerator = formatAccelerator(combo)
        item.accelerator = accelerator
        if (isBareKeyAccelerator(accelerator) || (!hadAccelerator && item.registerAccelerator === undefined)) {
          item.registerAccelerator = false
        }
      }
    }
  }
  visit(items, '')
  return items
}
