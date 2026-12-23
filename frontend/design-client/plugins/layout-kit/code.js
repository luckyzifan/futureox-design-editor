// Local fixture for the Electron plugin host. It is not a marketplace plugin.
// Load the folder, or zip this directory, from Plugins. The sandbox runs this
// as a script, so the awaits stay inside one async function.
;(async function () {
let createdInSession = 0
let lastRuns = 0
let lastTitle = 'Layout kit'

async function createLayoutKit(titleText, chipText) {
  const runs = await figma.clientStorage.getAsync('runs')
  const nextRun = typeof runs === 'number' && Number.isFinite(runs) ? runs + 1 : 1
  await figma.clientStorage.setAsync('runs', nextRun)

  const board = figma.createFrame()
  board.name = createdInSession === 0 ? 'Board' : 'Board ' + (createdInSession + 1)
  board.x = createdInSession * 240
  board.y = 0
  board.resize(220, 140)
  board.layoutMode = 'VERTICAL'
  board.primaryAxisSizingMode = 'FIXED'
  board.counterAxisSizingMode = 'AUTO'
  board.itemSpacing = 8
  board.paddingTop = 12
  board.paddingRight = 12
  board.paddingBottom = 12
  board.paddingLeft = 12

  await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Regular' })
  const title = figma.createText()
  title.characters = String(titleText || 'Layout kit')
  title.fontSize = 16
  board.appendChild(title)

  const component = figma.createComponent()
  component.name = createdInSession === 0 ? 'Chip' : 'Chip ' + (createdInSession + 1)
  component.resize(72, 28)
  const label = figma.createText()
  label.characters = String(chipText || 'Chip')
  component.appendChild(label)
  const instance = component.createInstance()
  instance.name = createdInSession === 0 ? 'Chip instance' : 'Chip instance ' + (createdInSession + 1)
  board.appendChild(instance)

  const left = figma.createRectangle()
  const right = figma.createEllipse()
  right.x = 48
  const pair = figma.group([left, right], figma.currentPage)
  pair.name = 'Pair'
  const released = figma.ungroup(pair)
  if (released.length !== 2) throw new Error('ungroup did not return both children')

  // 1×1 gray PNG. The previous fixture's IDAT CRC did not match its bytes
  // (expected 0xef9ad787, file had 0xefa2a75b), so the renderer rejected it.
  const png = figma.base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mPo6OgAAAM0AZn/URMdAAAAAElFTkSuQmCC')
  const image = figma.createImage(png)
  const swatch = figma.createRectangle()
  swatch.name = createdInSession === 0 ? 'Swatch' : 'Swatch ' + (createdInSession + 1)
  swatch.resize(24, 24)
  swatch.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }]
  board.appendChild(swatch)

  createdInSession += 1
  lastRuns = nextRun
  lastTitle = title.characters
  figma.currentPage.selection = [board]
  figma.notify('Layout kit ' + nextRun)
  figma.ui.postMessage({ type: 'created', runs: nextRun, title: title.characters })
  return board
}

figma.showUI(__html__, { width: 320, height: 240, title: 'Layout kit' })

figma.ui.onmessage = async (message) => {
  if (!message || typeof message !== 'object') return
  if (message.type === 'close' || message.type === 'cancel') {
    figma.closePlugin('layout-kit')
    return
  }
  if (message.type === 'ready') {
    figma.ui.postMessage({ type: 'state', runs: lastRuns, title: lastTitle })
    return
  }
  if (message.type === 'create') {
    await createLayoutKit(message.title, message.chip)
  }
}

await createLayoutKit('Layout kit', 'Chip')
})()
