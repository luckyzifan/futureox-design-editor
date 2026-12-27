// Top-level application menu template assembly (pure platform-parameterized builder).
import { buildViewMenu, editorMenuCommands, buildFigmaPreferencesSubmenu, buildFigmaSecondaryMenus, buildSketchMenus, buildSketchSelectSubmenu, buildTrailingMenus, editHistoryMenuLabels } from './application-menu.mjs'
import { crossPlatformAccelerator, nativeMenuShortcut, nativeSettingsAccelerator, resolveNativeAccelerator } from './keyboard-shortcuts.mjs'
import { validHandle } from './security.mjs'
import { pendingNativeFileMenuLabel } from './linux-mime.mjs'
import { localizeNativeMenu } from './native-locale.mjs'
import { applyProfileMenuAccelerators } from './menu-shortcut-profiles.mjs'
import { applySketchMenuCapabilities, attachSketchMenuCapabilities } from './sketch-menu-gating.mjs'

/** Settings is routed by the renderer, so the native item is display-only and
 * keeps its accelerator in the right-hand shortcut column (#3323). */
export function settingsMenuItem({ platform, interfaceMode, figmaKeyboardLayout, shortcutProfile, shortcutOverrides = null, sendCommand }) {
  const effectiveMode = shortcutProfile === 'sketch-like'
    ? 'sketch'
    : shortcutProfile === 'figma-like'
      ? 'figma'
      : interfaceMode
  const fallback = nativeSettingsAccelerator(effectiveMode, figmaKeyboardLayout)
  const accelerator = resolveNativeAccelerator('open-settings', fallback, {
    platform,
    shortcutOverrides,
    aliases: ['settings'],
  })
  return {
    label: 'Settings… / 设置',
    accelerator,
    registerAccelerator: false,
    click: () => sendCommand('settings'),
  }
}

/** Chromium's Linux menu right-aligns accelerators to one column, but the row
 * with both the widest label and widest accelerator keeps only the 8px
 * inter-column gap. "Paste Over Selection" is that row in the Figma Edit menu,
 * so the Chinese Linux menu reserves two trailing non-breaking spaces to keep
 * Ctrl+Shift+V separated from the label (#3379). */
export function pasteOverSelectionMenuItem({ platform, interfaceLocale }) {
  return platform === 'linux' && interfaceLocale === 'zh-CN'
    ? { label: '粘贴到所选图层上方\u00a0\u00a0', preserveLabel: true }
    : { label: 'Paste Over Selection' }
}

export function buildApplicationMenuTemplate({
  platform,
  interfaceMode,
  interfaceLocale,
  figmaKeyboardLayout,
  shortcutProfile,
  sketchMenu,
  figmaMenu,
  sketchView = {},
  figmaView = {},
  pendingFiles = [],
  recentItems = [],
  recentItemLabel = filePath => filePath,
  onOpenRecent = () => {},
  onClearRecent = () => {},
  editHistory = { canUndo: false, canRedo: false },
  sketchLibrarySwap,
  sketchPrototypeMenu = {},
  sketchLibraryEdit,
  sketchFrameOrder,
  sketchSmartLayoutPause,
  autoSave = true,
  sketchPathAction,
  sketchThumbnailChecked = false,
  sketchStackState = null,
  sketchSharedStyleState = null,
  shortcutOverrides = {},
  viewMenu,
  localPlugins,
  launchDeclaredPlugin,
  automationMenu,
  sendCommand,
  openFromFileMenu,
  reportWindowError = () => {},
  onCloseTab,
  onCloseWindow,
}) {
  const safeSketchView = sketchView && typeof sketchView === 'object' ? sketchView : {}
  const sketchCommandBarAccelerator = typeof safeSketchView.commandBar === 'string' && safeSketchView.commandBar.trim()
    ? safeSketchView.commandBar.replace('Mod+', 'CmdOrCtrl+')
    : undefined
  const historyLabels = editHistoryMenuLabels(interfaceLocale, editHistory)
  const template = [
    ...(platform === 'darwin' ? [{
      role: 'appMenu',
      submenu: [
        { label: 'About Futureox Design', role: 'about' },
        { type: 'separator' },
        settingsMenuItem({ platform, interfaceMode, interfaceLocale, figmaKeyboardLayout, shortcutProfile, shortcutOverrides, sendCommand }),
        ...(figmaMenu ? [{
          label: 'Preferences',
          submenu: buildFigmaPreferencesSubmenu(figmaView, sendCommand),
        }] : []),
        { type: 'separator' },
        { label: 'Services', role: 'services', submenu: [] },
        { type: 'separator' },
        { label: 'Hide Futureox Design', role: 'hide' },
        { label: 'Hide Others', role: 'hideOthers' },
        { label: 'Show All', role: 'unhide' },
        { type: 'separator' },
        { label: 'Quit Futureox Design', role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New', ...nativeMenuShortcut('new', 'CmdOrCtrl+N', { platform, shortcutOverrides }), click: () => sendCommand('new') },
        { id: 'file-rename', label: 'Rename', ...nativeMenuShortcut('rename', 'CmdOrCtrl+R', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('rename') },
        // Profile-specific page chords belong to the renderer, not a global accelerator.
        { label: 'New Page', click: () => sendCommand('new-page') },
        ...(sketchMenu ? [
          { label: 'New from Template…', click: () => sendCommand('sketch-new-from-template') },
          { label: 'Open Workspace Document…', accelerator: crossPlatformAccelerator('Command+O', 'CmdOrCtrl+O', platform), click: () => sendCommand('sketch-open-workspace') },
          // Keep the shortcut in the native accelerator column instead of
          // embedding a tab in the label (Chromium paints tabs as an arrow and
          // the row loses right alignment, #3322). The renderer still owns the
          // chord on Linux, so the accelerator is display-only there.
          { label: 'Document Settings…',
            accelerator: crossPlatformAccelerator('Shift+Command+,', 'CmdOrCtrl+Shift+,', platform),
            ...(platform === 'linux' || platform === 'win32' ? { registerAccelerator: false } : {}),
            click: () => sendCommand('sketch-document-settings') },
          { label: 'Add as Library…', click: () => sendCommand('sketch-add-as-library') },
          { label: 'Enable Library…', click: () => sendCommand('sketch-enable-library') },
          { id: 'sketch-convert-groups-to-frames', label: 'Convert Groups to Frames…', click: () => sendCommand('convert-groups-to-frames') },
        ] : []),
        // In Sketch mode the renderer owns both open chords; keeping this row
        // display-only prevents the native accelerator from swallowing an
        // editor chord before the renderer can route it (#4802).
        { label: 'Open…', accelerator: sketchMenu ? crossPlatformAccelerator('Shift+Command+O', 'CmdOrCtrl+Shift+O', platform) : 'CmdOrCtrl+O',
          ...(sketchMenu ? { registerAccelerator: false } : {}),
          click: () => { void openFromFileMenu().catch(reportWindowError) } },
        { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', registerAccelerator: false, click: () => sendCommand('reopen-closed-tab') },
        ...(pendingFiles.length > 0 ? [{ label: pendingNativeFileMenuLabel(platform), click: () => sendCommand('openPending') }] : []),
        ...(platform === 'darwin' ? [{ role: 'recentDocuments', submenu: [
          { label: 'Clear Recent', role: 'clearRecentDocuments' },
        ] }] : [{
          label: 'Open Recent',
          submenu: [
            ...(recentItems.length > 0
              ? recentItems.map(filePath => ({
                  label: recentItemLabel(filePath),
                  preserveLabel: true,
                  click: () => { onOpenRecent(filePath) },
                }))
              : [{ label: 'No Recent Documents', enabled: false }]),
            { type: 'separator' },
            { label: 'Clear Recent Documents', enabled: recentItems.length > 0, click: () => { onClearRecent() } },
          ],
        }]),
        { type: 'separator' },
        { label: autoSave ? 'Edits are saved automatically' : 'Auto Save is off', enabled: false },
        { label: 'Save', ...nativeMenuShortcut('save', 'CmdOrCtrl+S', { platform, shortcutOverrides }), click: () => sendCommand('save') },
        ...(figmaMenu || sketchMenu ? [
          { label: 'Show Version History', click: () => sendCommand('show-version-history') },
          ...(figmaMenu ? [
            { label: 'Save to Version History', accelerator: 'CmdOrCtrl+Alt+S', registerAccelerator: false, click: () => sendCommand('save-version-history') },
          ] : sketchMenu ? [
            { label: 'Create Version', accelerator: crossPlatformAccelerator('Control+Command+S', 'CmdOrCtrl+Alt+Shift+S', platform), registerAccelerator: false, click: () => sendCommand('save-version-history') },
          ] : []),
        ] : []),
        { label: autoSave ? 'Duplicate document' : 'Save As…', accelerator: interfaceMode === 'sketch' ? 'CmdOrCtrl+Shift+S' : undefined,
          click: () => sendCommand(autoSave ? 'duplicate-document' : 'saveAs') },
        { label: 'Revert to Saved', click: () => sendCommand('revert') },
        { label: 'Export design copy (.fd)…', ...(interfaceMode === 'sketch' ? { accelerator: 'Alt+Shift+CmdOrCtrl+S', registerAccelerator: false } : figmaMenu ? {} : { accelerator: 'CmdOrCtrl+Shift+S', registerAccelerator: false }), click: () => sendCommand('saveAs') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+Shift+E', registerAccelerator: false, click: () => sendCommand('export-all-assets') },
        { label: 'Export Frames to PDF…', click: () => sendCommand('export-frames-pdf') },
        { label: 'Export PNG @2x', click: () => sendCommand('export-png') },
        ...(figmaMenu ? [
          { label: 'Place Image…', ...nativeMenuShortcut('place-image', 'CmdOrCtrl+Shift+K', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('place-image') },
        ] : []),
        { label: 'Export Figma (.fig)', click: () => sendCommand('export-fig') },
        { label: 'Export Sketch (.sketch)', click: () => sendCommand('export-sketch') },
        { label: 'Export Comments to CSV…', click: () => sendCommand('export-comments-csv') },
        { type: 'separator' },
        { label: 'Page Setup…', click: () => sendCommand('page-setup') },
        { label: 'Print…', ...nativeMenuShortcut('print-document', sketchMenu ? undefined : 'CmdOrCtrl+P', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('print-document') },
        { type: 'separator' },
        ...(interfaceMode === 'sketch' ? [
          { label: 'Reduce File Size…', click: () => sendCommand('sketch-reduce-file-size') },
          { id: 'sketch-view-command-bar', label: 'Command Bar', registerAccelerator: false,
            ...(sketchCommandBarAccelerator ? { accelerator: sketchCommandBarAccelerator } : {}), click: () => sendCommand('command-search') },
          ...(sketchMenu ? [
            { label: 'Show or Hide Agents', accelerator: crossPlatformAccelerator('Control+J', 'Control+Alt+J', platform), registerAccelerator: false, click: () => sendCommand('sketch-toggle-agents') },
            { label: 'Start or Resume Session', accelerator: crossPlatformAccelerator('Command+J', 'CmdOrCtrl+J', platform), registerAccelerator: false, click: () => sendCommand('sketch-start-agent-session') },
          ] : []),
        ] : []),
        { label: 'Recover unsaved design…', click: () => sendCommand('recover') },
        { type: 'separator' },
        // Figma/Sketch workspaces are tab hosts: ⌘W closes the active tab and
        // only the last tab (or ⇧⌘W) reaches the window close handshake.
        ...((figmaMenu || sketchMenu) ? [
          { label: sketchMenu ? 'Close Document' : 'Close Tab', accelerator: 'CmdOrCtrl+W', click: (_item, focusedWindow) => {
            (onCloseTab ?? onCloseWindow)(focusedWindow)
          } },
          { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: (_item, focusedWindow) => {
            onCloseWindow(focusedWindow)
          } },
          ...(platform === 'darwin' ? [] : [
            { type: 'separator' },
            { label: 'Quit', click: () => sendCommand('quit-app') },
          ]),
        ] : [{ role: 'close' }]),
      ],
    },
    { label: 'Edit', submenu: [
      ...(platform !== 'darwin' ? [
        settingsMenuItem({ platform, interfaceMode, interfaceLocale, figmaKeyboardLayout, shortcutProfile, shortcutOverrides, sendCommand }),
        ...(figmaMenu ? [{
          label: 'Preferences',
          submenu: buildFigmaPreferencesSubmenu(figmaView, sendCommand),
        }] : []),
        { type: 'separator' },
      ] : []),
      { id: 'editor-undo', label: historyLabels.undo,
        enabled: editHistory.canUndo, ...nativeMenuShortcut('undo', 'CmdOrCtrl+Z', { platform, shortcutOverrides }), click: () => sendCommand('undo') },
      { id: 'editor-redo', label: historyLabels.redo,
        enabled: editHistory.canRedo, ...nativeMenuShortcut('redo', 'CmdOrCtrl+Shift+Z', { platform, shortcutOverrides }), click: () => sendCommand('redo') },
      { type: 'separator' },
      { id: 'editor-cut', label: 'Cut', ...nativeMenuShortcut('cut', 'CmdOrCtrl+X', { platform, shortcutOverrides }), click: () => sendCommand('cut') },
      ...(sketchMenu ? [
        { label: platform === 'linux' && interfaceLocale !== 'en' ? '拷贝' : 'Copy', preserveLabel: platform === 'linux', submenu: [
          { id: 'editor-copy', label: platform === 'linux' && interfaceLocale !== 'en' ? '拷贝' : 'Copy', preserveLabel: platform === 'linux', ...nativeMenuShortcut('copy', 'CmdOrCtrl+C', { platform, shortcutOverrides }), click: () => sendCommand('copy') },
          { id: 'editor-copy-properties', label: platform === 'linux' && interfaceLocale !== 'en' ? '拷贝属性' : 'Copy Properties', preserveLabel: platform === 'linux', ...nativeMenuShortcut('copy-properties', 'CmdOrCtrl+Alt+C', { platform, shortcutOverrides }), click: () => sendCommand('copy-properties') },
          { type: 'separator' },
          { id: 'sketch-copy-css', label: 'Copy CSS Code', click: () => sendCommand('sketch-copy-css') },
          { id: 'editor-copy-as-html', label: 'Copy as HTML', click: () => sendCommand('copy-as-html') },
          { id: 'editor-copy-as-tailwind', label: 'Copy Tailwind CSS', click: () => sendCommand('copy-as-tailwind') },
          { id: 'editor-copy-as-swiftui', label: 'Copy SwiftUI Code', click: () => sendCommand('copy-as-swiftui') },
          { id: 'editor-copy-as-compose', label: 'Copy Compose Code', click: () => sendCommand('copy-as-compose') },
          { id: 'editor-copy-as-svg', label: 'Copy SVG Code', click: () => sendCommand('copy-as-svg') },
          { id: 'editor-copy-as-png', label: platform === 'linux' && interfaceLocale !== 'en' ? '拷贝为 PNG' : 'Copy as PNG', preserveLabel: platform === 'linux', registerAccelerator: false, click: () => sendCommand('copy-as-png') },
        ] },
        { label: 'Paste', submenu: [
          { label: 'Paste', ...nativeMenuShortcut('paste', 'CmdOrCtrl+V', { platform, shortcutOverrides }), click: () => sendCommand('paste') },
          { label: 'Paste Over Selection', ...nativeMenuShortcut('paste-over-selection', 'CmdOrCtrl+Shift+V', { platform, shortcutOverrides }), click: () => sendCommand('paste-over-selection') },
          { label: 'Paste and Replace', ...nativeMenuShortcut('paste-to-replace', 'CmdOrCtrl+Shift+R', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('paste-to-replace') },
          { label: 'Paste as Rich Text', accelerator: crossPlatformAccelerator('Alt+Shift+Command+V', 'CmdOrCtrl+Alt+Shift+V', platform), registerAccelerator: false, click: () => sendCommand('paste-as-rich-text') },
          { label: 'Paste in Place', click: () => sendCommand('paste-in-place') },
          { type: 'separator' },
          { label: 'Paste Style', ...nativeMenuShortcut('paste-properties', 'CmdOrCtrl+Alt+V', { platform, shortcutOverrides }), click: () => sendCommand('paste-properties') },
          { label: 'Paste Style without Corners', accelerator: crossPlatformAccelerator('Control+Alt+Command+V', 'Alt+Shift+V', platform), registerAccelerator: false, click: () => sendCommand('paste-properties-no-corners') },
          { type: 'separator' },
          { label: 'Paste Fills', click: () => sendCommand('paste-fills') },
          { label: 'Paste and Replace Fills', click: () => sendCommand('paste-replace-fills') },
          { label: 'Paste Image as Fill', click: () => sendCommand('paste-image-as-fill') },
          { label: 'Paste Borders', click: () => sendCommand('paste-borders') },
          { label: 'Paste and Replace Borders', click: () => sendCommand('paste-replace-borders') },
          { label: 'Paste Shadows', click: () => sendCommand('paste-shadows') },
          { label: 'Paste and Replace Shadows', click: () => sendCommand('paste-replace-shadows') },
          { label: 'Paste Inner Shadows', click: () => sendCommand('paste-inner-shadows') },
          { label: 'Paste and Replace Inner Shadows', click: () => sendCommand('paste-replace-inner-shadows') },
          { label: 'Paste Effects', click: () => sendCommand('paste-effects') },
          { type: 'separator' },
          { label: 'Paste Position', click: () => sendCommand('paste-position') },
          { label: 'Paste Size', click: () => sendCommand('paste-size') },
          { label: 'Paste Layout', click: () => sendCommand('paste-layout') },
          { label: 'Paste Interactions', click: () => sendCommand('paste-interactions') },
        ] },
        { label: 'Duplicate', submenu: [
          { label: 'Duplicate', ...nativeMenuShortcut('duplicate', 'CmdOrCtrl+D', { platform, shortcutOverrides }), click: () => sendCommand('duplicate') },
          { label: 'Duplicate Behind', ...nativeMenuShortcut('duplicate-behind', 'CmdOrCtrl+Shift+D', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('duplicate-behind') },
          { label: 'Duplicate Without Interactions', click: () => sendCommand('duplicate-without-interactions') },
        ] },
        // Display ⌫ in the macOS Edit menu without hijacking Backspace from focused inputs or canvas handlers.
        { id: 'editor-delete', label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
        { type: 'separator' },
        { id: 'sketch-find-color', label: 'Find and Replace Color…', click: () => sendCommand('sketch-find-color') },
        { id: 'sketch-replace-selected-library', label: 'Replace Library for Selected Items…',
          enabled: sketchLibrarySwap === 'selection', click: () => sendCommand('sketch-replace-selected-library') },
        { id: 'sketch-replace-library', label: 'Replace Library…',
          enabled: sketchLibrarySwap !== 'none', click: () => sendCommand('sketch-replace-library') },
      ] : [
        { id: 'editor-copy', label: 'Copy', ...nativeMenuShortcut('copy', 'CmdOrCtrl+C', { platform, shortcutOverrides }), click: () => sendCommand('copy') },
        { id: 'editor-copy-as-png', label: 'Copy as PNG', accelerator: interfaceMode === 'figma' ? 'CmdOrCtrl+Shift+C' : undefined,
          registerAccelerator: false, click: () => sendCommand('copy-as-png') },
        { id: 'editor-copy-properties', label: 'Copy Properties', ...nativeMenuShortcut('copy-properties', 'CmdOrCtrl+Alt+C', { platform, shortcutOverrides }), click: () => sendCommand('copy-properties') },
        { label: 'Paste Properties', ...nativeMenuShortcut('paste-properties', 'CmdOrCtrl+Alt+V', { platform, shortcutOverrides }), click: () => sendCommand('paste-properties') },
        { id: 'editor-copy-as-svg', label: 'Copy as SVG', click: () => sendCommand('copy-as-svg') },
        ...(figmaMenu ? [
          { id: 'editor-copy-as-css', label: 'Copy as CSS', click: () => sendCommand('copy-as-css') },
          { id: 'editor-copy-as-html', label: 'Copy as HTML', click: () => sendCommand('copy-as-html') },
          { id: 'editor-copy-as-tailwind', label: 'Copy Tailwind CSS', click: () => sendCommand('copy-as-tailwind') },
          { id: 'editor-copy-as-swiftui', label: 'Copy SwiftUI Code', click: () => sendCommand('copy-as-swiftui') },
          { id: 'editor-copy-as-compose', label: 'Copy Compose Code', click: () => sendCommand('copy-as-compose') },
          { label: 'Copy as Text', click: () => sendCommand('copy-as-text') },
          {
            label: 'Copy As',
            submenu: [
              { label: 'CSS (all Layers)', click: () => sendCommand('copy-as-css-all') },
              { label: 'Copy as Animated SVG', click: () => sendCommand('copy-as-animated-svg') },
            ],
          },
        ] : []),
        { label: 'Paste', ...nativeMenuShortcut('paste', 'CmdOrCtrl+V', { platform, shortcutOverrides }), click: () => sendCommand('paste') },
        { label: 'Paste to Replace', ...nativeMenuShortcut('paste-to-replace', 'CmdOrCtrl+Shift+R', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('paste-to-replace') },
        { ...pasteOverSelectionMenuItem({ platform, interfaceLocale }), ...nativeMenuShortcut('paste-over-selection', 'CmdOrCtrl+Shift+V', { platform, shortcutOverrides }), click: () => sendCommand('paste-over-selection') },
        { label: 'Paste in Place', click: () => sendCommand('paste-in-place') },
        { label: 'Duplicate', ...nativeMenuShortcut('duplicate', 'CmdOrCtrl+D', { platform, shortcutOverrides }), click: () => sendCommand('duplicate') },
        { id: 'editor-delete', label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
        ...(figmaMenu ? [
          { id: 'editor-rename', label: 'Rename', ...nativeMenuShortcut('rename', 'CmdOrCtrl+R', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('rename') },
          { type: 'separator' },
          { label: 'Set Default Properties', click: () => sendCommand('set-default-properties') },
          { label: 'Pick Color', ...nativeMenuShortcut('set-tool-eyedropper', crossPlatformAccelerator('Control+C', 'I', platform), { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('set-tool-eyedropper') },
          { type: 'separator' },
          { label: 'Find…', ...nativeMenuShortcut('open-layer-find', 'CmdOrCtrl+F', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('open-layer-find') },
          { label: 'Find and Replace…', click: () => sendCommand('find-and-replace') },
          { label: 'Find Next', ...nativeMenuShortcut('find-next', 'CmdOrCtrl+Shift+F', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('find-next') },
          { label: 'Find Previous', ...nativeMenuShortcut('find-previous', 'CmdOrCtrl+Shift+D', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('find-previous') },
        ] : []),
      ]),
      { type: 'separator' },
      ...(!sketchMenu ? [
        { label: 'Select Matching', ...nativeMenuShortcut('select-matching', figmaMenu ? 'CmdOrCtrl+Alt+A' : undefined, { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('select-matching') },
        { label: 'Select Inverse', ...nativeMenuShortcut('select-inverse', 'CmdOrCtrl+Shift+A', { platform, shortcutOverrides, registerAccelerator: false }), click: () => sendCommand('select-inverse') },
        { label: 'Select All', ...nativeMenuShortcut('select-all', 'CmdOrCtrl+A', { platform, shortcutOverrides }), click: () => sendCommand('select-all') },
        ...(figmaMenu ? [{ label: 'Select None', click: () => sendCommand('select-none') }] : []),
        { label: 'Select All with', submenu: [
          { id: 'select-same-properties', label: 'Same Properties', click: () => sendCommand('select-properties') },
          { id: 'select-same-fill', label: 'Same Fill', click: () => sendCommand('select-fill') },
          { id: 'select-same-stroke', label: 'Same Stroke', click: () => sendCommand('select-stroke') },
          { id: 'select-same-effect', label: 'Same Effect', click: () => sendCommand('select-effect') },
          { id: 'select-same-text', label: 'Same Text Properties', click: () => sendCommand('select-text') },
          { id: 'select-same-font', label: 'Same Font', click: () => sendCommand('select-font') },
          { id: 'select-same-instance', label: 'Same Instance', click: () => sendCommand('select-instance') },
          ...(figmaMenu ? [{ id: 'select-same-variant', label: 'Same Variant', click: () => sendCommand('select-variant') }] : []),
        ] },
        { label: 'Select Children', accelerator: 'Enter', registerAccelerator: false, click: () => sendCommand('select-children') },
        { label: 'Select Parent', accelerator: '\\', registerAccelerator: false, click: () => sendCommand('select-parent') },
      ] : buildSketchSelectSubmenu(sendCommand, Boolean(safeSketchView.renameFormat), platform, shortcutOverrides)),
    ] },
    ...(figmaMenu ? [viewMenu] : []),
    ...(sketchMenu ? buildSketchMenus({
      platform,
      interfaceLocale,
      sketchPrototypeMenu,
      sketchLibraryEdit,
      sketchFrameOrder,
      sketchSmartLayoutPause,
      sketchPathAction,
      sketchView: safeSketchView,
      sketchThumbnailChecked,
      sketchStackState,
      sketchSharedStyleState,
      shortcutOverrides,
      sendCommand,
    }) : figmaMenu ? [{
      label: 'Object',
      submenu: [
        { label: 'Frame Selection', accelerator: 'CmdOrCtrl+Alt+G', registerAccelerator: false, click: () => sendCommand('frame-selection') },
        { id: 'editor-group', label: 'Group', accelerator: 'CmdOrCtrl+G', registerAccelerator: false, click: () => sendCommand('group') },
        { id: 'editor-ungroup', label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', registerAccelerator: false, click: () => sendCommand('ungroup') },
        { label: 'Wrap in New Section', click: () => sendCommand('section-selection') },
        { label: 'Convert to Section', click: () => sendCommand('convert-section') },
        { label: 'Convert to Frame', click: () => sendCommand('convert-frame') },
        { type: 'separator' },
        { label: 'Add Auto Layout', accelerator: 'Shift+A', registerAccelerator: false, click: () => sendCommand('auto-layout') },
        { label: 'Remove Auto Layout', accelerator: 'Alt+Shift+A', registerAccelerator: false, click: () => sendCommand('remove-auto-layout') },
        { label: 'More Layout Options', submenu: [
          { label: 'Suggest Auto Layout', accelerator: crossPlatformAccelerator('Control+Shift+A', 'CmdOrCtrl+Alt+Shift+A', platform), registerAccelerator: false, click: () => sendCommand('suggest-auto-layout') },
          { label: 'Remove All Auto Layout', click: () => sendCommand('remove-all-auto-layout') },
          { type: 'separator' },
          { label: 'Resize to Fit', click: () => sendCommand('fit-frame-content') },
          { type: 'separator' },
          { label: 'Set Width to Hug', click: () => sendCommand('figma-width-hug') },
          { label: 'Set Width to Fill', click: () => sendCommand('figma-width-fill') },
          { label: 'Set Height to Hug', click: () => sendCommand('figma-height-hug') },
          { label: 'Set Height to Fill', click: () => sendCommand('figma-height-fill') },
          { type: 'separator' },
          { label: 'Lock/Unlock Aspect Ratio', click: () => sendCommand('toggle-aspect-ratio-lock') },
        ] },
        { type: 'separator' },
        { label: 'Slots', submenu: [
          { label: 'Convert to Slot', accelerator: 'CmdOrCtrl+Shift+S', registerAccelerator: false, click: () => sendCommand('convert-to-slot') },
          { label: 'Convert to Frame', click: () => sendCommand('convert-slot-to-frame') },
          { label: 'Wrap in New Slot', click: () => sendCommand('wrap-in-new-slot') },
          { label: 'Reset Slot', click: () => sendCommand('reset-slot') },
        ] },
        { label: 'Create Component', accelerator: 'CmdOrCtrl+Alt+K', registerAccelerator: false, click: () => sendCommand('create-component') },
        { label: 'Create Component Set', click: () => sendCommand('combine-variants') },
        { label: 'Multi-edit variants', accelerator: 'Q', registerAccelerator: false, click: () => sendCommand('toggle-multi-edit-variants') },
        { label: 'Check designs', click: () => sendCommand('check-designs') },
        { id: 'editor-detach-instance', label: 'Detach Instance', accelerator: 'CmdOrCtrl+Alt+B', registerAccelerator: false, click: () => sendCommand('detach-instance') },
        { label: 'Main Component', submenu: [
          { label: 'Go to Main Component', accelerator: crossPlatformAccelerator('Control+Alt+Command+K', 'CmdOrCtrl+Alt+Shift+K', platform), registerAccelerator: false, click: () => sendCommand('go-to-main-component') },
          { label: 'Push Changes to Main Component', click: () => sendCommand('push-instance-changes') },
          { label: 'Restore Main Component', click: () => sendCommand('restore-main-component') },
        ] },
        { label: 'Reset All Changes', click: () => sendCommand('reset-instance') },
        { label: 'Use as Mask', accelerator: crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', platform), registerAccelerator: false, click: () => sendCommand('mask-selection') },
        { type: 'separator' },
        { label: 'Show/Hide Selection', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, click: () => sendCommand('toggle-visibility') },
        { label: 'Hide Other Layers', click: () => sendCommand('hide-other-layers') },
        { label: 'Lock/Unlock Selection', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => sendCommand('toggle-lock') },
        { label: 'Collapse Layers', accelerator: 'Alt+L', registerAccelerator: false, click: () => sendCommand('collapse-layers') },
        { type: 'separator' },
        { label: 'Flip Horizontal', accelerator: 'Shift+H', registerAccelerator: false, click: () => sendCommand('flip-horizontal') },
        { label: 'Flip Vertical', accelerator: 'Shift+V', registerAccelerator: false, click: () => sendCommand('flip-vertical') },
        { label: 'Rotate 180°', click: () => sendCommand('rotate-180') },
        { label: 'Rotate 90° Left', click: () => sendCommand('rotate-90-left') },
        { label: 'Rotate 90° Right', click: () => sendCommand('rotate-90-right') },
        { label: 'Resize to Original Size', click: () => sendCommand('resize-to-original-size') },
        { label: 'Edit Bitmap', click: () => sendCommand('edit-bitmap') },
        { label: 'Rasterize Selection', click: () => sendCommand('flatten-to-bitmap') },
        { type: 'separator' },
        { label: 'Flatten', ...(platform === 'win32' ? { accelerator: 'Alt+Shift+F', registerAccelerator: false } : {}), click: () => sendCommand('flatten') },
        { label: 'Outline Stroke', accelerator: platform === 'win32' ? 'CmdOrCtrl+Alt+O' : crossPlatformAccelerator('Shift+Command+O', 'CmdOrCtrl+Shift+O', platform), registerAccelerator: false, click: () => sendCommand('outline-stroke') },
        {
          label: 'Boolean Groups',
          submenu: [
            { label: 'Union Selection', click: () => sendCommand('boolean-union') },
            { label: 'Subtract Selection', click: () => sendCommand('boolean-subtract') },
            { label: 'Intersect Selection', click: () => sendCommand('boolean-intersect') },
            { label: 'Exclude Selection', click: () => sendCommand('boolean-exclude') },
          ],
        },
        { type: 'separator' },
        { label: 'Remove Fill', accelerator: platform === 'win32' && (!figmaKeyboardLayout || ['us-qwerty', 'zh-pinyin'].includes(figmaKeyboardLayout))
            ? 'Alt+/' : crossPlatformAccelerator('Alt+/', 'Alt+,', platform), registerAccelerator: false, click: () => sendCommand('remove-fill') },
        { label: 'Remove Stroke', accelerator: 'Shift+/', registerAccelerator: false, click: () => sendCommand('remove-stroke') },
        { label: 'Swap Fill and Stroke', accelerator: 'Shift+X', registerAccelerator: false, click: () => sendCommand('swap-fills-and-strokes') },
        { type: 'separator' },
        { label: 'Delete Contents', click: () => sendCommand('delete-contents') },
        { label: 'Remove Interactions', click: () => sendCommand('remove-prototype-links') },
      ],
    }, ...buildFigmaSecondaryMenus(sendCommand, platform, figmaView)] : [{
      label: 'Object',
      submenu: [
        { id: 'editor-group', label: 'Group', accelerator: 'CmdOrCtrl+G', registerAccelerator: false, click: () => sendCommand('group') },
        { id: 'editor-ungroup', label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', registerAccelerator: false, click: () => sendCommand('ungroup') },
      ],
    }]),
    ...buildTrailingMenus({
      platform,
      figmaMenu,
      sketchMenu,
      viewMenu,
      localPlugins,
      launchDeclaredPlugin,
      automationMenu,
      shortcutOverrides,
      sendCommand,
    }),
  ]
  applyProfileMenuAccelerators(template, { interfaceMode, shortcutProfile, platform, shortcutOverrides })
  if (sketchMenu) attachSketchMenuCapabilities(template)
  return localizeNativeMenu(template, interfaceLocale, interfaceMode)
}

/**
 * Derive the Linux renderer menu from the same localized command factories.
 * Build a separate inert template. Never visit live callbacks, plugin grants,
 * recent file names, window handles, or the real automation menu.
 */
export function linuxCommandMenu({
  platform = 'linux',
  interfaceMode, interfaceLocale, figmaKeyboardLayout, shortcutProfile, sketchView = {}, figmaView, figmaPropertyLabels,
  figmaReview, guidesLocked, editHistory, sketchLibrarySwap, sketchPrototypeMenu = {},
  sketchLibraryEdit, sketchFrameOrder, sketchSmartLayoutPause, sketchPathAction,
  sketchThumbnailChecked, sketchStackState, sketchSharedStyleState, shortcutOverrides = {}, enabled, sketchCapabilities, appearance, autoSave = true, localPlugins = [],
  reportWindowError = () => {},
}) {
  const safeSketchView = sketchView && typeof sketchView === 'object' ? sketchView : {}
  const sketchMenu = interfaceMode === 'sketch', figmaMenu = interfaceMode === 'figma'
  const menuPlatform = platform === 'win32' ? 'win32' : 'linux'
  const appearanceState = appearance === 'light' || appearance === 'dark' ? appearance : 'system'
  let command
  const sendCommand = value => { command = value }
  const viewMenu = buildViewMenu({
    platform: menuPlatform, guiTest: false, figmaMenu, sketchMenu, sketchView: safeSketchView, figmaView,
    figmaPropertyLabels, figmaReview, guidesLocked, appearance: appearanceState, shortcutOverrides, sendCommand,
  })
  const menus = buildApplicationMenuTemplate({
    platform: menuPlatform, interfaceMode, interfaceLocale, figmaKeyboardLayout, shortcutProfile, sketchMenu, figmaMenu,
    sketchView: safeSketchView, figmaView, pendingFiles: [], editHistory, sketchLibrarySwap, sketchPrototypeMenu,
    sketchLibraryEdit, sketchFrameOrder, sketchSmartLayoutPause, sketchPathAction,
    sketchThumbnailChecked, sketchStackState, sketchSharedStyleState, shortcutOverrides, viewMenu, autoSave,
    localPlugins,
    launchDeclaredPlugin: (grant, pluginCommand) => {
      if (!validHandle(grant)) return
      const commandId = typeof pluginCommand === 'string' && pluginCommand && pluginCommand.length <= 80 && !/[\u0000-\u001f\u007f]/.test(pluginCommand)
        ? pluginCommand : null
      command = commandId ? `plugin-launch:${grant}|${encodeURIComponent(commandId)}` : `plugin-launch:${grant}`
    },
    automationMenu: { label: 'Automation', submenu: [{ label: 'MCP connection and permissions…', click: () => sendCommand('automation-settings') }] }, sendCommand,
    openFromFileMenu: async () => sendCommand('open'),
    reportWindowError,
    onCloseTab: () => sendCommand('close-tab'),
    onCloseWindow: () => sendCommand('close-window'),
  })
  if (sketchMenu && sketchCapabilities) {
    applySketchMenuCapabilities(menus, sketchCapabilities, {
      active: true,
      sketchLibraryEdit,
      sketchRenameFormat: Boolean(sketchView?.renameFormat),
    })
  }
  const shortcut = value => (value || '').replace(/CmdOrCtrl|CommandOrControl|Control/g, 'Ctrl')
    .replace(/Comma/g, ',').replace(/Period/g, '.')
  return menus.map(menu => {
    const rows = []
    function collect(items, group, parentEnabled) {
      for (const item of items) {
        if (item.visible === false) continue
        if (Array.isArray(item.submenu)) {
          collect(item.submenu, group ? group + ' › ' + item.label : item.label, parentEnabled && item.enabled !== false)
          continue
        }
        if (typeof item.click !== 'function') continue
        command = undefined
        item.click({ enabled: true })
        if (!command) continue
        const literal = item.label.match(/\s+(Ctrl\+[.,])$/)
        const editable = editorMenuCommands.includes(command)
        rows.push({
          command, group, label: item.label.replace(/\s+Ctrl\+[.,]$/, '').trimEnd(),
          shortcut: shortcut(item.accelerator || literal?.[1]),
          disabled: !parentEnabled || item.enabled === false || Boolean(editable && enabled && enabled[command] !== true),
          checked: item.type === 'checkbox' || item.type === 'radio' ? !!item.checked : undefined,
        })
      }
    }
    collect(menu.submenu, '', true)
    return rows
  })
}
