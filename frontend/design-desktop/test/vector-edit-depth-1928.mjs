// Desktop vector editing proof for issue #1928. Pass --webgpu for GPU presentation.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { closeScratchDesign } from './close-scratch-design.mjs'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { certifiedPixels } from './desktop-review/window.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requireClient = createRequire(path.join(desktopDir, '../design-client/package.json'))
const requireDesktop = createRequire(path.join(desktopDir, 'package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const electronBinary = requireDesktop('electron')
const webgpu = process.argv.includes('--webgpu')
const primaryKey = process.platform === 'darwin' ? 'Meta' : 'Control'
const artifactDirectory = process.env.FUTUREOX_VECTOR_TEST_ARTIFACT_DIR?.trim()

await assertCurrentDesktopBuild(desktopDir)
if (artifactDirectory) await mkdir(artifactDirectory, { recursive: true })
const scratch = await createTestScratch('vector-edit-1928-')
const pageErrors = []
let app
let failed

try {
  const env = Object.fromEntries(Object.entries(scratch.environment()).filter(([key]) =>
    !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [desktopDir, '--desktop-gui-test', ...(webgpu ? [] : ['--core-cpu-only']), ...(process.platform === 'linux' ? ['--force-device-scale-factor=1'] : [])],
    cwd: desktopDir,
    env: { ...env, ELECTRON_ENABLE_SECURITY_WARNINGS: 'true' },
    chromiumSandbox: true,
    timeout: 60_000,
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  page.setDefaultTimeout(20_000)
  page.on('pageerror', error => pageErrors.push(String(error)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 940))
  const host = await app.evaluate(({ app: electronApp }) => ({
    argv: process.argv,
    versions: { electron: process.versions.electron },
  }))
  assert.ok(host.argv.includes('--desktop-gui-test'))
  assert.equal(host.argv.includes('--core-cpu-only'), !webgpu)
  assert.equal(host.versions.electron, '44.7.0')
  console.log(`[PASS] ${webgpu ? 'WebGPU' : 'CPU'} Electron ${host.versions.electron}`)

  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90_000 })
  await page.getByTestId('home-new-design').click()
  const shell = page.locator('.editor-shell, .app-shell').first()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90_000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90_000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', webgpu ? 'gpu' : 'cpu', { timeout: 90_000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90_000 })
  if (webgpu) {
    const hardware = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter()
      return !!adapter && (adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter) === false
    })
    assert.ok(hardware, 'A hardware WebGPU adapter is required')
  }
  assert.deepEqual(pageErrors, [])

  const state = () => page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const doc = editor.state.doc
    return {
      tool: editor.state.tool,
      selection: editor.state.selection.slice(),
      pageChildren: doc.pages.find(item => item.id === editor.state.page).children.slice(),
      nodes: Object.values(doc.nodes).map(node => ({
        id: node.id,
        name: node.name,
        kind: node.kind,
        booleanOperation: node.booleanOperation || null,
        children: node.children.slice(),
        x: node.transform[4],
        y: node.transform[5],
        edgeCount: node.network?.edges.length ?? null,
        vertexCount: node.network?.vertices.length ?? null,
        filledFaces: node.network?.filledFaces?.length ?? null,
        curveModes: node.network?.curveModes || null,
        radii: node.radii,
        vectorGeometry: node.vectorGeometry ?? null,
      })),
    }
  })
  const box = async () => {
    const bounds = await canvas.boundingBox()
    assert.ok(bounds, 'canvas has no box')
    return bounds
  }
  const drag = async (from, to) => {
    const bounds = await box()
    await page.mouse.move(bounds.x + from[0], bounds.y + from[1])
    await page.mouse.down()
    await page.mouse.move(bounds.x + to[0], bounds.y + to[1], { steps: 8 })
    await page.mouse.up()
  }
  const drawRect = async (from, to) => {
    await canvas.focus()
    await page.keyboard.press('r')
    await expect.poll(async () => (await state()).tool).toBe('rectangle')
    await drag(from, to)
    if ((await shell.getAttribute('data-ui-mode')) !== 'sketch') await page.keyboard.press('v')
    await expect.poll(async () => (await state()).tool).toBe('select')
  }
  const clickMenu = async labels => {
    await expect.poll(async () => app.evaluate(({ Menu, BrowserWindow }, pathLabels) => {
      const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('design-app:'))
      if (!win) return 'no-window'
      let items = Menu.getApplicationMenu()?.items ?? []
      let found = null
      for (const label of pathLabels) {
        found = items.find(item => item.label === label) ?? null
        if (!found) return `missing ${label}; have ${items.map(item => item.label).filter(Boolean).join('|')}`
        items = found.submenu?.items ?? []
      }
      if (!found?.enabled) return 'disabled'
      found.click(found, win, win.webContents)
      return 'ok'
    }, labels), { timeout: 15_000 }).toBe('ok')
  }
  const undo = async () => {
    await canvas.focus()
    await page.keyboard.press(`${primaryKey}+z`)
  }

  await drawRect([220, 180], [420, 300])
  let current = await state()
  assert.equal(current.nodes.length, 1, 'rectangle was not created')
  const shapeId = current.nodes[0].id
  await canvas.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('vector-edit-toolbar')).toBeVisible()
  await expect(page.getByTestId('vector-anchor')).toHaveCount(4)
  await expect(shell).toHaveAttribute('data-ui-mode', 'figma')
  await page.getByTestId('vector-anchor').first().click()
  const points = page.getByTestId('vector-point-controls')
  await expect(points).toBeVisible()
  await points.getByTestId('vector-point-mode-mirrored').click()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.curveModes).toEqual(expect.anything())
  current = await state()
  const modes = current.nodes.find(node => node.id === shapeId)?.curveModes
  assert.ok(modes && Object.values(modes).includes('mirrored'), JSON.stringify(modes))
  console.log('[PASS] vector edit toolbar and anchor panel commit a mirrored point')

  await page.locator('[data-testid="vector-edit-toolbar"] [data-tool="branch"]').click()
  await expect(page.getByTestId('vector-branch-hint')).toBeVisible()
  const anchorBox = await page.getByTestId('vector-anchor').first().boundingBox()
  assert.ok(anchorBox)
  await page.mouse.click(anchorBox.x + 80, anchorBox.y + 56)
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.edgeCount).toBe(5)
  await expect(page.getByTestId('vector-hub-ring')).toHaveCount(1)
  await expect(page.getByTestId('vector-anchor')).toHaveCount(5)
  await undo()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.edgeCount).toBe(4)
  await undo()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.curveModes ?? null).toBe(null)
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.edgeCount ?? null).toBe(null)
  console.log('[PASS] branch adds a fifth edge and both edits undo')

  await canvas.focus()
  if (!await page.getByTestId('vector-edit-toolbar').isVisible()) await page.keyboard.press('Enter')
  await expect(page.getByTestId('vector-anchor')).toHaveCount(4)
  const centers = await page.getByTestId('vector-anchor').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }))
  const sorted = [...centers].sort((a, b) => a.y - b.y || a.x - b.x)
  const edgeMid = { x: (sorted[0].x + sorted[1].x) / 2, y: (sorted[0].y + sorted[1].y) / 2 }
  await page.locator('[data-testid="vector-edit-toolbar"] [data-tool="cut"]').click()
  await expect(canvas).toHaveClass(/canvas-cut/)
  await page.mouse.move(edgeMid.x, edgeMid.y)
  await expect(page.getByTestId('scissors-hover-edge')).toBeVisible()
  await expect(page.getByTestId('scissors-cut-marker')).toBeVisible()
  await page.mouse.click(edgeMid.x, edgeMid.y)
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.vertexCount).toBe(6)
  assert.equal((await state()).nodes.find(node => node.id === shapeId)?.edgeCount, 5)
  await page.locator('[data-testid="vector-edit-toolbar"] [data-tool="vector"]').click()
  await expect(page.getByTestId('vector-anchor')).toHaveCount(6)
  await undo()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.vertexCount ?? null).toBe(null)
  console.log('[PASS] scissors hover-cut splits one edge and undoes')

  await canvas.focus()
  if (!await page.getByTestId('vector-edit-toolbar').isVisible()) await page.keyboard.press('Enter')
  await expect(page.getByTestId('vector-anchor')).toHaveCount(4)
  const body = await page.getByTestId('vector-anchor').evaluateAll(nodes => {
    const points = nodes.map(node => {
      const rect = node.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    return {
      x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
      y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
    }
  })
  await page.locator('[data-testid="vector-edit-toolbar"] [data-tool="paint-bucket"]').click()
  await expect(canvas).toHaveClass(/canvas-paint-bucket/)
  await page.mouse.move(body.x, body.y)
  await expect(page.getByTestId('paint-bucket-hover')).toBeVisible()
  await page.mouse.click(body.x, body.y)
  // A filled rectangle toggles that closed face off, so the explicit face list is empty.
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.filledFaces ?? null).toBe(0)
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.kind).toBe('vector')
  await page.locator('[data-testid="vector-edit-toolbar"] [data-tool="done"]').click()
  await undo()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.filledFaces ?? null).toBe(null)
  await expect.poll(async () => (await state()).nodes.find(node => node.id === shapeId)?.kind).toBe('rectangle')
  console.log('[PASS] paint bucket highlights the closed face and toggles it')

  await drawRect([300, 220], [460, 360])
  await canvas.focus()
  await page.keyboard.press(`${primaryKey}+a`)
  await expect.poll(async () => (await state()).selection.length).toBe(2)
  await clickMenu(['对象', '布尔组合', '联集所选图层'])
  await expect.poll(async () => (await state()).nodes.some(node => node.booleanOperation === 'union')).toBe(true)
  const booleanSection = page.getByTestId('boolean-inspector-section')
  await expect(booleanSection).toBeVisible()
  await booleanSection.locator('[data-boolean-op="subtract"]').click()
  await expect.poll(async () => (await state()).nodes.find(node => node.booleanOperation)?.booleanOperation).toBe('subtract')
  const booleanId = (await state()).nodes.find(node => node.booleanOperation === 'subtract').id
  const childId = (await state()).nodes.find(node => node.id === booleanId).children[0]
  const childBefore = (await state()).nodes.find(node => node.id === childId).x
  await page.getByTestId('boolean-child').first().click()
  await expect(page.getByTestId('boolean-parent-banner')).toBeVisible()
  await expect.poll(async () => (await state()).selection).toEqual([childId])
  await canvas.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await state()).nodes.find(node => node.id === childId).x).toBeGreaterThan(childBefore)
  assert.equal((await state()).nodes.find(node => node.id === booleanId).booleanOperation, 'subtract')
  assert.ok((await state()).nodes.find(node => node.id === booleanId).children.includes(childId))
  await undo()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === childId).x).toBeCloseTo(childBefore, 3)
  await page.getByTestId('boolean-parent-banner').getByRole('button', { name: '返回布尔组' }).click()
  await expect.poll(async () => (await state()).selection).toEqual([booleanId])
  await undo()
  await expect.poll(async () => (await state()).nodes.find(node => node.id === booleanId)?.booleanOperation).toBe('union')
  console.log('[PASS] boolean subtract and child nudge stay reversible')

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(shell).toHaveAttribute('data-ui-mode', 'sketch')
  await drawRect([520, 180], [600, 320])
  const beforeIds = (await state()).pageChildren
  await canvas.focus()
  await page.keyboard.press(`${primaryKey}+k`)
  await page.locator('.command-search-dialog input').first().fill('旋转副本')
  const rotateCommand = page.locator('.command-search-dialog [data-command="rotate-copies"]')
  await expect(rotateCommand).toBeVisible()
  await rotateCommand.click()
  const dialog = page.getByRole('dialog', { name: '旋转副本' })
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('rotate-copies-ghost')).toHaveCount(6)
  await expect(page.getByTestId('rotate-copies-pivot')).toBeVisible()
  const ghostPoints = () => page.getByTestId('rotate-copies-ghost').first().locator('polygon').first().getAttribute('points')
  const originalPoints = await ghostPoints()
  const centerX = Number(await dialog.getByLabel('旋转中心 X').inputValue())
  await dialog.getByLabel('旋转中心 X').fill(String(centerX + 140))
  await expect.poll(ghostPoints).not.toBe(originalPoints)
  await dialog.getByLabel('副本数量').fill('2')
  await expect(page.getByTestId('rotate-copies-ghost')).toHaveCount(2)
  await dialog.getByRole('button', { name: '旋转', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await state()).pageChildren.length).toBe(beforeIds.length + 2)
  const created = (await state()).pageChildren.filter(id => !beforeIds.includes(id))
  assert.equal(created.length, 2)
  await undo()
  await expect.poll(async () => (await state()).pageChildren.length).toBe(beforeIds.length)
  console.log('[PASS] rotate copies preview follows the center and commits one undo step')

  await drawRect([475, 405], [604, 497])
  const cornerShape = (await state()).selection[0]
  const currentShape = async () => (await state()).nodes.find(node => node.id === cornerShape)
  await canvas.focus()
  await page.keyboard.press('Enter')
  const anchors = page.getByTestId('vector-anchor')
  await expect(anchors).toHaveCount(4)
  await anchors.first().click()
  await expect(page.getByTestId('sketch-point-controls')).toBeVisible()
  await expect(page.getByTestId('vector-network-summary')).toContainText('顶点')
  const radius = page.getByLabel('顶点圆角', { exact: true })
  await expect(radius).toHaveValue('0')
  const originalPixels = webgpu ? (await certifiedPixels(canvas, page)).hash : undefined
  async function setRadius(value) {
    await radius.fill(String(value))
    await radius.press('Enter')
  }
  await setRadius(14)
  await expect.poll(async () => (await currentShape()).radii.filter(value => value > 0)).toEqual([14])
  assert.equal((await currentShape()).kind, 'rectangle')
  assert.equal((await currentShape()).vectorGeometry, null)
  if (originalPixels) await expect.poll(async () => (await certifiedPixels(canvas, page)).hash).not.toBe(originalPixels)
  await undo()
  await expect.poll(async () => (await currentShape()).radii).toEqual([0, 0, 0, 0])

  await anchors.first().click()
  await canvas.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await currentShape()).kind).toBe('vector')
  await anchors.first().click()
  await setRadius(18)
  await expect.poll(async () => (await currentShape()).vectorGeometry?.cornerSource.radii.filter(value => value > 0)).toEqual([18])
  await expect(anchors).toHaveCount(4)
  await anchors.nth(1).click()
  await setRadius(7)
  await expect.poll(async () => (await currentShape()).vectorGeometry?.cornerSource.radii.filter(value => value > 0).sort((a, b) => a - b)).toEqual([7, 18])
  await undo()
  await expect.poll(async () => (await currentShape()).vectorGeometry?.cornerSource.radii.filter(value => value > 0)).toEqual([18])
  const beforeMove = (await currentShape()).vectorGeometry
  assert.ok(beforeMove.fill.some(curve => 'cubic' in Object(curve)))
  await anchors.first().click()
  await canvas.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await currentShape()).vectorGeometry.fill).not.toEqual(beforeMove.fill)
  assert.deepEqual((await currentShape()).vectorGeometry.cornerSource.radii, beforeMove.cornerSource.radii)
  await undo()
  await expect.poll(async () => (await currentShape()).vectorGeometry).toEqual(beforeMove)
  const handle = await anchors.first().boundingBox()
  assert.ok(handle)
  const handleX = handle.x + handle.width / 2, handleY = handle.y + handle.height / 2
  await page.mouse.move(handleX, handleY)
  await page.mouse.down()
  await page.mouse.move(handleX + 10, handleY - 8, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await currentShape()).vectorGeometry.fill).not.toEqual(beforeMove.fill)
  assert.deepEqual((await currentShape()).vectorGeometry.cornerSource.radii, beforeMove.cornerSource.radii)
  await undo()
  await expect.poll(async () => (await currentShape()).vectorGeometry).toEqual(beforeMove)
  console.log('[PASS] individual corners render on rectangles and new contours, preserve radii on nudge, and undo')

  const rightEdge = await anchors.evaluateAll(elements => {
    const points = elements.map(anchor => {
      const box = anchor.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }).sort((a, b) => b.x - a.x)
    return { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 }
  })
  await canvas.focus()
  // The first Escape clears the selected anchor. The next exits point editing.
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await state()).tool).toBe('vector')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await state()).tool).toBe('select')
  await page.keyboard.press('x')
  await expect.poll(async () => (await state()).tool).toBe('marquee')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await state()).tool).toBe('select')
  await clickMenu(['图层', '路径', '剪刀'])
  await expect(canvas).toHaveClass(/canvas-cut/)
  await page.mouse.move(rightEdge.x - 1, rightEdge.y)
  await expect(page.getByTestId('scissors-hover-edge')).toBeVisible()
  await page.mouse.click(rightEdge.x - 1, rightEdge.y)
  await expect.poll(async () => (await currentShape()).vectorGeometry).toBe(null)
  // Sketch removes the hit segment. Figma splits the edge (checked above).
  const openPath = await currentShape()
  assert.equal(openPath.vertexCount, 4)
  assert.equal(openPath.edgeCount, 3)
  await undo()
  await expect.poll(async () => (await currentShape()).vectorGeometry).toEqual(beforeMove)
  console.log('[PASS] Sketch Path menu activates scissors from selection and the cut can be undone')
  assert.deepEqual(pageErrors, [])
  if (artifactDirectory) await page.screenshot({ path: path.join(artifactDirectory, 'vector-edit-depth-1928.png') })
} catch (error) {
  failed = error
  try {
    const shot = artifactDirectory && app && await app.firstWindow()
    if (shot) await shot.screenshot({ path: path.join(artifactDirectory, 'vector-edit-depth-1928-failed.png') })
  } catch { /* The window may already be gone. */ }
  throw error
} finally {
  await closeScratchDesign(scratch, app, failed)
}
