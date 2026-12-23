import mainSource from '../../plugins/labeled-rectangles/code.js?raw'
import uiHtml from '../../plugins/labeled-rectangles/ui.html?raw'
import manifestText from '../../plugins/labeled-rectangles/manifest.json?raw'
import layoutKitMainSource from '../../plugins/layout-kit/code.js?raw'
import layoutKitUiHtml from '../../plugins/layout-kit/ui.html?raw'
import layoutKitManifestText from '../../plugins/layout-kit/manifest.json?raw'
import type { PluginManifest } from './rich-host/manifest'

export const samplePlugin = { mainSource, uiHtml, manifestText }
export const layoutKitSamplePlugin = {
  mainSource: layoutKitMainSource,
  uiHtml: layoutKitUiHtml,
  manifestText: layoutKitManifestText,
}

const LEGACY_LAYOUT_KIT_ID = 'futureox.sample.layout-kit'

const LEGACY_LAYOUT_KIT_CODE = [
  '// Local fixture for the Electron plugin host. It is not a marketplace plugin.',
  '// Load the folder, or zip this directory, from Plugins. The sandbox runs this',
  '// as a script, so the awaits stay inside one async function.',
  ';(async function () {',
  "const runs = await figma.clientStorage.getAsync('runs')",
  "const nextRun = typeof runs === 'number' && Number.isFinite(runs) ? runs + 1 : 1",
  "await figma.clientStorage.setAsync('runs', nextRun)",
  '',
  'const board = figma.createFrame()',
  "board.name = 'Board'",
  'board.resize(220, 140)',
  "board.layoutMode = 'VERTICAL'",
  "board.primaryAxisSizingMode = 'FIXED'",
  "board.counterAxisSizingMode = 'AUTO'",
  'board.itemSpacing = 8',
  'board.paddingTop = 12',
  'board.paddingRight = 12',
  'board.paddingBottom = 12',
  'board.paddingLeft = 12',
  '',
  "await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })",
  'const title = figma.createText()',
  "title.characters = 'Layout kit'",
  'title.fontSize = 16',
  'board.appendChild(title)',
  '',
  'const component = figma.createComponent()',
  "component.name = 'Chip'",
  'component.resize(72, 28)',
  'const label = figma.createText()',
  "label.characters = 'Chip'",
  'component.appendChild(label)',
  'const instance = component.createInstance()',
  "instance.name = 'Chip instance'",
  'board.appendChild(instance)',
  '',
  'const left = figma.createRectangle()',
  'const right = figma.createEllipse()',
  'right.x = 48',
  'const pair = figma.group([left, right], figma.currentPage)',
  "pair.name = 'Pair'",
  'const released = figma.ungroup(pair)',
  "if (released.length !== 2) throw new Error('ungroup did not return both children')",
  '',
  "// 1×1 gray PNG. The previous fixture's IDAT CRC did not match its bytes",
  '// (expected 0xef9ad787, file had 0xefa2a75b), so the renderer rejected it.',
  "const png = figma.base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mPo6OgAAAM0AZn/URMdAAAAAElFTkSuQmCC')",
  'const image = figma.createImage(png)',
  'const swatch = figma.createRectangle()',
  "swatch.name = 'Swatch'",
  'swatch.resize(24, 24)',
  "swatch.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }]",
  'board.appendChild(swatch)',
  '',
  'figma.currentPage.selection = [board]',
  "figma.notify('Layout kit ' + nextRun)",
  "figma.closePlugin('layout-kit')",
  '})()',
].join('\n')

const LEGACY_LAYOUT_KIT_UI = [
  '<!doctype html>',
  '<meta charset="utf-8">',
  '<title>Layout kit</title>',
  '<p>Creates a local auto-layout board, a component instance, and a swatch. Nothing here calls the network.</p>',
  '<script>',
  "  parent.postMessage({ pluginMessage: { type: 'ready' } }, '*')",
  '</script>',
].join('\n')

function normalizeFixtureSource(value: string | undefined): string {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trimEnd() : ''
}

/**
 * Upgrade unedited legacy on-disk copies of the bundled `futureox.sample.layout-kit`
 * fixture whose `manifest.json` declared `ui.html` while `code.js` immediately
 * closed without calling `figma.showUI` (#5352). User-edited plugins never match.
 */
export function upgradeLegacyBundledSampleFiles(
  manifest: PluginManifest,
  files: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  if (manifest.id !== LEGACY_LAYOUT_KIT_ID || manifest.main !== 'code.js' || manifest.ui !== 'ui.html') {
    return files
  }
  if (
    normalizeFixtureSource(files.get('code.js')) !== LEGACY_LAYOUT_KIT_CODE ||
    normalizeFixtureSource(files.get('ui.html')) !== LEGACY_LAYOUT_KIT_UI
  ) {
    return files
  }
  const upgraded = new Map(files)
  upgraded.set('code.js', layoutKitSamplePlugin.mainSource)
  upgraded.set('ui.html', layoutKitSamplePlugin.uiHtml)
  return upgraded
}
