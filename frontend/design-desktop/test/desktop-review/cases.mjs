import { fdReopen } from './fd-reopen.mjs'
import { childEdits } from './child-edits.mjs'
import { cold111, deep117 } from './gestures.mjs'
import { nativeFigAssets, nativeFrameRecovery } from './native.mjs'
import { openingTransition, workspaceOpening } from './opening.mjs'
import { siblings } from './siblings.mjs'
import { imagePressure, openAndNavigate, topology } from './views.mjs'

export const fixtureFiles = {
  sketch117: '117.sketch',
  sketch111: '111.sketch',
  fig: 'Figma-817-native-original.fig',
  images: 'test.sketch',
  topology: 'topology-verified-20261027.sketch',
  nativeFig: 'native-assets.fig',
  glass: 'ios26 liquid glass attempt (Community).fig',
  printIcon: '01有料素材.fig',
}

const script = (id, file, options = {}) => ({
  id, boundary: 'electron-product', script: `test/${file}.mjs`, timeoutMs: 45_000,
  prerequisites: ['../design-client/public/kernel/design_kernel_bg.wasm', '../design-client/src/generated/design-kernel/design_kernel.js'],
  ...options,
})

export const reviewCases = [
  { id: 'siblings-figma', timeoutMs: 35_000, run: window => siblings(window, 'Figma') },
  { id: 'siblings-sketch', timeoutMs: 35_000, run: window => siblings(window, 'Sketch') },
  ...[['sketch117', 'Sketch'], ['fig', 'Figma'], ['glass', 'Figma']].map(([fixture, mode]) => ({
    id: 'fd-reopen-' + fixture.toLowerCase(), fixture, explicitOnly: true, timeoutMs: 360_000,
    run: (window, input) => fdReopen(window, input, mode),
  })),
  ...[['sketch117', 'Sketch', 1], ['fig', 'Figma', 0], ['glass', 'Figma', 0]].map(([fixture, mode, resizeIndex]) => ({
    id: 'child-resize-' + fixture.toLowerCase(), fixture, explicitOnly: true, timeoutMs: 300_000,
    run: (window, input) => childEdits(window, input, fixture, mode, { resizeIndex }),
  })),
  { id: 'drag-117', fixture: 'sketch117', benchmark: true, timeoutMs: 50_000, run: deep117 },
  { id: 'quick-undo-117', fixture: 'sketch117', benchmark: true, timeoutMs: 45_000,
    run: (window, fixture, repeats) => deep117(window, fixture, repeats, true) },
  ...['sketch117', 'fig'].flatMap(kind => ['Sketch', 'Figma'].map(mode => ({
    id: 'child-edits-' + (kind === 'fig' ? 'fig' : '117') + '-' + mode.toLowerCase(),
    fixture: kind, timeoutMs: 240_000, run: (window, fixture) => childEdits(window, fixture, kind, mode),
  }))),
  ...['Sketch', 'Figma'].map(mode => ({
    id: 'child-edits-print-' + mode.toLowerCase(), explicitOnly: true,
    fixture: 'printIcon', timeoutMs: 240_000, run: (window, fixture) => childEdits(window, fixture, 'printIcon', mode),
  })),
  ...['Sketch', 'Figma'].map(mode => ({
    id: 'child-edits-turnover-' + mode.toLowerCase(), explicitOnly: true,
    fixture: 'sketch117', timeoutMs: 240_000, run: (window, fixture) => childEdits(window, fixture, 'turnover', mode),
  })),
  { id: 'child-edits-fig-glass', fixture: 'glass', explicitOnly: true, timeoutMs: 360_000,
    run: (window, fixture) => childEdits(window, fixture, 'glass', 'Figma') },
  { id: 'cold-111-forward', fixture: 'sketch111', closeUnsavedDraft: true, benchmark: true, timeoutMs: 75_000,
    run: (window, fixture) => cold111(window, fixture, false) },
  { id: 'cold-111-reverse', fixture: 'sketch111', closeUnsavedDraft: true, benchmark: true, timeoutMs: 75_000,
    run: (window, fixture) => cold111(window, fixture, true) },
  { id: 'cold-sketch', fixture: 'sketch117', benchmark: true, timeoutMs: 45_000,
    run: (window, fixture) => openAndNavigate(window, fixture, '117.sketch') },
  { id: 'cold-fig', fixture: 'fig', benchmark: true, timeoutMs: 45_000,
    run: (window, fixture) => openAndNavigate(window, fixture, 'review.fig') },
  { id: 'navigate-sketch', fixture: 'sketch117', benchmark: true, timeoutMs: 65_000,
    run: (window, fixture) => openAndNavigate(window, fixture, '117.sketch', true) },
  { id: 'navigate-fig', fixture: 'fig', benchmark: true, timeoutMs: 65_000,
    run: (window, fixture) => openAndNavigate(window, fixture, 'review.fig', true) },
  { id: 'image-window', fixture: 'images', benchmark: true, timeoutMs: 125_000,
    run: (window, fixture) => imagePressure(window, fixture, false) },
  { id: 'image-pressure-256', fixture: 'images', budgetMiB: 256, benchmark: true, timeoutMs: 115_000,
    run: (window, fixture) => imagePressure(window, fixture, true) },
  { id: 'dense-topology', fixture: 'topology', benchmark: true, timeoutMs: 170_000, run: topology },
  { id: 'document-opening', fixture: 'fig', timeoutMs: 65_000,
    run: (window, fixture) => openingTransition(window, fixture) },
  { id: 'source-opening', fixture: 'images', timeoutMs: 95_000,
    run: (window, fixture) => openingTransition(window, fixture, 'source') },
  { id: 'source-menu-opening', fixture: 'images', closeUnsavedDraft: true, timeoutMs: 125_000,
    run: (window, fixture) => openingTransition(window, fixture, 'source-menu') },
  { id: 'workspace-opening-figma', timeoutMs: 45_000, run: (window, _fixture, repeats) => workspaceOpening(window, 'Figma', repeats) },
  { id: 'workspace-opening-sketch', timeoutMs: 45_000, run: (window, _fixture, repeats) => workspaceOpening(window, 'Sketch', repeats) },
  script('layout-shortcuts', 'check-desktop-selection-component-parity'),
  script('layout-isolation', 'check-sketch-figma-isolation'),
  script('compact-chrome', 'check-sketch-compact-window'),
  script('selection-colors', 'check-parity-find-color', { sketch: true, timeoutMs: 65_000 }),
  script('library-operations', 'check-parity-libraries', { sketch: true, timeoutMs: 75_000 }),
  script('resource-actions', 'check-sketch-resource-actions', { sketch: true }),
  script('font-roundtrip', 'check-fonts-ui-e2e', { sketch: true, timeoutMs: 75_000, prerequisites: [] }),
  script('native-formats', 'check-parity-formats', { sketch: true, timeoutMs: 65_000 }),
  script('native-sketch-export', 'check-sketch26-export', { sketch: true, timeoutMs: 65_000 }),
  script('wide-gamut-effects', 'check-parity-effects', { args: ['--p3'], sketch: true, timeoutMs: 90_000 }),
  script('metal-shader-exactness', 'check-parity-shaders'),
  { id: 'native-frame-recovery', boundary: 'native-metal-process', native: nativeFrameRecovery, timeoutMs: 18_000 },
  { id: 'native-fig-assets', fixture: 'nativeFig', boundary: 'operator-resaved-fig-electron-readback',
    explicitOnly: true, timeoutMs: 45_000, run: nativeFigAssets },
]

export const reviewTiers = {
  smoke: ['siblings-figma', 'siblings-sketch', 'layout-shortcuts'],
  quick: ['drag-117', 'siblings-figma', 'siblings-sketch'],
  full: reviewCases.filter(test => !test.explicitOnly).map(test => test.id),
}
