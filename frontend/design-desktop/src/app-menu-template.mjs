// Top-level application menu template assembly (pure platform-parameterized builder).
import { buildFigmaSecondaryMenus, buildSketchMenus, buildSketchSelectSubmenu, buildTrailingMenus } from './application-menu.mjs'
import { crossPlatformAccelerator, nativeSettingsAccelerator } from './keyboard-shortcuts.mjs'
import { pendingNativeFileMenuLabel } from './linux-mime.mjs'
import { localizeNativeMenu } from './native-locale.mjs'

export function buildApplicationMenuTemplate({
  platform,
  interfaceMode,
  interfaceLocale,
  figmaKeyboardLayout,
  sketchMenu,
  figmaMenu,
  sketchView,
  pendingFiles,
  editHistory,
  sketchLibrarySwap,
  sketchPrototypeMenu,
  sketchLibraryEdit,
  sketchFrameOrder,
  sketchSmartLayoutPause,
  sketchPathAction,
  viewMenu,
  localPlugins,
  launchDeclaredPlugin,
  automationMenu,
  sendCommand,
  openFromFileMenu,
  reportWindowError,
  onCloseWindow,
}) {
  return localizeNativeMenu([
    ...(platform === 'darwin' ? [{
      role: 'appMenu',
      submenu: [
        { label: 'About Futureox Design', role: 'about' },
        { type: 'separator' },
        { label: 'Settings… / 设置', accelerator: nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout), registerAccelerator: false, click: () => sendCommand('settings') },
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
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => sendCommand('new') },
        // Profile-specific page chords belong to the renderer, not a global accelerator.
        { label: 'New Page', click: () => sendCommand('new-page') },
        ...(sketchMenu ? [
          { label: 'Open Workspace Document…', accelerator: 'Command+O', click: () => sendCommand('sketch-open-workspace') },
          { label: 'Document Settings…', accelerator: 'Shift+Command+,', click: () => sendCommand('sketch-document-settings') },
          { id: 'sketch-convert-groups-to-frames', label: 'Convert Groups to Frames…', click: () => sendCommand('convert-groups-to-frames') },
        ] : []),
        { label: 'Open…', accelerator: sketchMenu ? 'Shift+Command+O' : 'CmdOrCtrl+O', click: () => { void openFromFileMenu().catch(reportWindowError) } },
        ...(pendingFiles.length > 0 ? [{ label: pendingNativeFileMenuLabel(platform), click: () => sendCommand('openPending') }] : []),
        ...(platform === 'darwin' ? [{ role: 'recentDocuments', submenu: [
          { label: 'Clear Recent', role: 'clearRecentDocuments' },
        ] }] : []),
        { type: 'separator' },
        { label: 'Edits are saved automatically', enabled: false },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendCommand('save') },
        { label: 'Duplicate document', accelerator: interfaceMode === 'sketch' ? 'CmdOrCtrl+Shift+S' : undefined,
          click: () => sendCommand('duplicate-document') },
        { label: 'Revert to Saved', click: () => sendCommand('revert') },
        { label: 'Export design copy (.fd)…', accelerator: interfaceMode === 'sketch' ? 'CmdOrCtrl+Alt+Shift+S' : 'CmdOrCtrl+Shift+S', click: () => sendCommand('saveAs') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+Shift+E', registerAccelerator: false, click: () => sendCommand('export-all-assets') },
        { label: 'Export Frames to PDF…', click: () => sendCommand('export-frames-pdf') },
        { label: 'Export PNG @2x', click: () => sendCommand('export-png') },
        ...(interfaceMode === 'sketch' ? [
          { label: 'Command Bar', registerAccelerator: false,
            accelerator: sketchView.commandBar.replace('Mod+', 'CmdOrCtrl+'), click: () => sendCommand('command-search') },
          ...(sketchMenu ? [
            { label: 'Show or Hide Agents', accelerator: 'Control+J', registerAccelerator: false, click: () => sendCommand('sketch-toggle-agents') },
            { label: 'Start or Resume Session', accelerator: 'Command+J', registerAccelerator: false, click: () => sendCommand('sketch-start-agent-session') },
          ] : []),
        ] : []),
        { label: 'Recover unsaved design…', click: () => sendCommand('recover') },
        { type: 'separator' },
        (figmaMenu || sketchMenu) ? { label: sketchMenu ? 'Close Document' : 'Close Window', accelerator: 'CmdOrCtrl+W', click: (_item, focusedWindow) => {
          onCloseWindow(focusedWindow)
        } } : { role: 'close' },
      ],
    },
    { label: 'Edit', submenu: [
      ...(platform !== 'darwin' ? [
        { label: 'Settings… / 设置', accelerator: nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout), registerAccelerator: false, click: () => sendCommand('settings') },
        { type: 'separator' },
      ] : []),
      { id: 'editor-undo', label: editHistory.undoLabel
          ? `${interfaceLocale === 'en' ? 'Undo' : '撤销'} ${editHistory.undoLabel}` : 'Undo',
        enabled: editHistory.canUndo, accelerator: 'CmdOrCtrl+Z', click: () => sendCommand('undo') },
      { id: 'editor-redo', label: editHistory.redoLabel
          ? `${interfaceLocale === 'en' ? 'Redo' : '重做'} ${editHistory.redoLabel}` : 'Redo',
        enabled: editHistory.canRedo, accelerator: 'CmdOrCtrl+Shift+Z', click: () => sendCommand('redo') },
      { type: 'separator' },
      { id: 'editor-cut', label: 'Cut', accelerator: 'CmdOrCtrl+X', click: () => sendCommand('cut') },
      { id: 'editor-copy', label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => sendCommand('copy') },
      { id: 'editor-copy-as-png', label: 'Copy as PNG', accelerator: interfaceMode === 'figma' ? 'CmdOrCtrl+Shift+C' : undefined,
        registerAccelerator: false, click: () => sendCommand('copy-as-png') },
      { id: 'editor-copy-properties', label: sketchMenu ? 'Copy Style' : 'Copy Properties', accelerator: 'CmdOrCtrl+Alt+C', click: () => sendCommand('copy-properties') },
      { label: sketchMenu ? 'Paste Style' : 'Paste Properties', accelerator: 'CmdOrCtrl+Alt+V', click: () => sendCommand('paste-properties') },
      ...(sketchMenu ? [
        { id: 'sketch-copy-css', label: 'Copy CSS Attributes', click: () => sendCommand('sketch-copy-css') },
      ] : []),
      { id: 'editor-copy-as-svg', label: 'Copy as SVG', click: () => sendCommand('copy-as-svg') },
      ...(figmaMenu ? [
        { id: 'editor-copy-as-css', label: 'Copy as CSS', click: () => sendCommand('copy-as-css') },
      ] : []),
      { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: () => sendCommand('paste') },
      ...(!sketchMenu ? [
        { label: 'Paste to Replace', accelerator: 'CmdOrCtrl+Shift+R', click: () => sendCommand('paste-to-replace') },
      ] : []),
      { label: 'Paste Over Selection', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendCommand('paste-over-selection') },
      { label: 'Paste in Place', click: () => sendCommand('paste-in-place') },
      { label: 'Duplicate', accelerator: 'CmdOrCtrl+D', click: () => sendCommand('duplicate') },
      ...(!sketchMenu ? [
        { id: 'editor-delete', label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
      ] : []),
      ...(sketchMenu ? [
        { id: 'sketch-find-color', label: 'Find and Replace Color…', click: () => sendCommand('sketch-find-color') },
        { id: 'sketch-replace-selected-library', label: 'Replace Library for Selected Items…',
          enabled: sketchLibrarySwap === 'selection', click: () => sendCommand('sketch-replace-selected-library') },
        { id: 'sketch-replace-library', label: 'Replace Library…',
          enabled: sketchLibrarySwap !== 'none', click: () => sendCommand('sketch-replace-library') },
        { label: 'Duplicate Behind', accelerator: 'CmdOrCtrl+Shift+D', click: () => sendCommand('duplicate-behind') },
        // Display ⌫ in the macOS Edit menu without hijacking Backspace from focused inputs or canvas handlers.
        { id: 'editor-delete', label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
      ] : []),
      { type: 'separator' },
      ...(!sketchMenu ? [
        { label: 'Select Matching', accelerator: figmaMenu ? 'CmdOrCtrl+Alt+A' : undefined,
          registerAccelerator: platform !== 'darwin', click: () => sendCommand('select-matching') },
        { label: 'Select Inverse', accelerator: 'CmdOrCtrl+Shift+A',
          registerAccelerator: platform !== 'darwin', click: () => sendCommand('select-inverse') },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => sendCommand('select-all') },
        { label: 'Select All with', submenu: [
          { id: 'select-same-properties', label: 'Same Properties', click: () => sendCommand('select-properties') },
          { id: 'select-same-fill', label: 'Same Fill', click: () => sendCommand('select-fill') },
          { id: 'select-same-stroke', label: 'Same Stroke', click: () => sendCommand('select-stroke') },
          { id: 'select-same-effect', label: 'Same Effect', click: () => sendCommand('select-effect') },
          { id: 'select-same-text', label: 'Same Text Properties', click: () => sendCommand('select-text') },
          { id: 'select-same-font', label: 'Same Font', click: () => sendCommand('select-font') },
          { id: 'select-same-instance', label: 'Same Instance', click: () => sendCommand('select-instance') },
        ] },
        { label: 'Select Children', accelerator: 'Enter', registerAccelerator: false, click: () => sendCommand('select-children') },
        { label: 'Select Parent', accelerator: 'Shift+Enter', registerAccelerator: false, click: () => sendCommand('select-parent') },
      ] : buildSketchSelectSubmenu(sendCommand, sketchView.renameFormat)),
    ] },
    ...(figmaMenu ? [viewMenu] : []),
    ...(sketchMenu ? buildSketchMenus({
      interfaceLocale,
      sketchPrototypeMenu,
      sketchLibraryEdit,
      sketchFrameOrder,
      sketchSmartLayoutPause,
      sketchPathAction,
      sendCommand,
    }) : figmaMenu ? [{
      label: 'Object',
      submenu: [
        { label: 'Frame Selection', accelerator: 'CmdOrCtrl+Alt+G', registerAccelerator: false, click: () => sendCommand('frame-selection') },
        { id: 'editor-group', label: 'Group', accelerator: 'CmdOrCtrl+G', registerAccelerator: false, click: () => sendCommand('group') },
        { id: 'editor-ungroup', label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', registerAccelerator: false, click: () => sendCommand('ungroup') },
        { type: 'separator' },
        { label: 'Create Component', accelerator: 'CmdOrCtrl+Alt+K', registerAccelerator: false, click: () => sendCommand('create-component') },
        { id: 'editor-detach-instance', label: 'Detach Instance', accelerator: 'CmdOrCtrl+Alt+B', registerAccelerator: false, click: () => sendCommand('detach-instance') },
        { label: 'Use as Mask', accelerator: crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', platform), registerAccelerator: false, click: () => sendCommand('mask-selection') },
        { type: 'separator' },
        { label: 'Show/Hide Selection', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, click: () => sendCommand('toggle-visibility') },
        { label: 'Lock/Unlock Selection', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => sendCommand('toggle-lock') },
        { type: 'separator' },
        { label: 'Flip Horizontal', accelerator: 'Shift+H', registerAccelerator: false, click: () => sendCommand('flip-horizontal') },
        { label: 'Flip Vertical', accelerator: 'Shift+V', registerAccelerator: false, click: () => sendCommand('flip-vertical') },
        { label: 'Outline Stroke', accelerator: crossPlatformAccelerator('Alt+Command+O', 'CmdOrCtrl+Shift+O', platform), registerAccelerator: false, click: () => sendCommand('outline-stroke') },
        {
          label: 'Boolean Groups',
          submenu: [
            { label: 'Union Selection', click: () => sendCommand('boolean-union') },
            { label: 'Subtract Selection', click: () => sendCommand('boolean-subtract') },
            { label: 'Intersect Selection', click: () => sendCommand('boolean-intersect') },
            { label: 'Exclude Selection', click: () => sendCommand('boolean-exclude') },
          ],
        },
      ],
    }, ...buildFigmaSecondaryMenus(sendCommand, platform)] : [{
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
      sendCommand,
    }),
  ], interfaceLocale)
}
