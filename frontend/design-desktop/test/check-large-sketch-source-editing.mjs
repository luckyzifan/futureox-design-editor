// Desktop acceptance for an existing large Sketch archive. The source is
// picked through the normal editor, and the export goes to private scratch.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const input = process.argv[2] ?? process.env.FUTUREOX_LARGE_SKETCH_FIXTURE
assert.ok(input, 'Supply the path of an existing Sketch archive over 1 GiB')
const source = await realpath(path.resolve(input))
const file = await stat(source)
assert.ok(file.isFile() && source.toLowerCase().endsWith('.sketch') && file.size > 1024 ** 3,
  'The desktop acceptance requires a .sketch file over 1 GiB')
const desktop = electronAppDirectory(import.meta.url)
const core = path.resolve(desktop, '../..')
await assertCurrentDesktopBuild(desktop)
const { _electron, expect } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const probe = (program, ...args) => JSON.parse(execFileSync(process.execPath,
  [path.join(core, 'scripts/run-python.mjs'), '-c', program, ...args],
  { encoding: 'utf8', timeout: 60000, maxBuffer: 4096 }))

// Inspect ZIP metadata and one bounded page at a time. The original project
// and asset names stay in this process, and never appear in the receipt.
const target = probe(`
import json, re, sys, zipfile

uuid = re.compile(r"[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")
def children(node):
    return [child for child in node.get("layers", [])
            if uuid.fullmatch(child.get("do_objectID", "")) and child.get("isVisible", True)
            and not child.get("isLocked", False)]

def descendants(node, path=()):
    current = path + (node["do_objectID"],)
    yield node, current
    for child in children(node):
        yield from descendants(child, current)

with zipfile.ZipFile(sys.argv[1]) as archive:
    def read_json(name):
        if archive.getinfo(name).file_size > 64 * 1024 ** 2:
            return None
        with archive.open(name) as data:
            return json.load(data)

    names = set(archive.namelist())
    doc = read_json("document.json")
    for page in (doc or {}).get("pages", []):
        name = page["_ref"].removesuffix(".json") + ".json"
        if name not in names:
            continue
        for root in children(read_json(name) or {}):
            if root.get("_class") not in ("group", "artboard", "frame", "canvasFrame"):
                continue
            pair = bitmap = None
            for node, trail in descendants(root):
                kids = children(node)
                rectangles = [
                    child for child in kids if child.get("_class") == "rectangle"
                    and not child.get("hasClippingMask", False)
                    and child.get("frame", {}).get("width", 0) > 0
                ]
                if pair is None and len(rectangles) > 1:
                    pair = trail, rectangles[0], rectangles[1]
                ref = node.get("image", {}).get("_ref", "")
                if bitmap is None and len(trail) > 1 and node.get("_class") == "bitmap" and ref in names:
                    if archive.getinfo(ref).file_size <= 64 * 1024 ** 2:
                        with archive.open(ref) as asset:
                            if asset.read(8) == bytes.fromhex("89504e470d0a1a0a"):
                                bitmap = trail, ref
            if pair is not None and bitmap is not None:
                trail, shape, sibling = pair
                print(json.dumps(dict(page=name, root=root["do_objectID"], groupTrail=trail,
                    shape=shape["do_objectID"], sibling=sibling["do_objectID"], bitmapTrail=bitmap[0],
                    bitmapMember=bitmap[1], x=shape["frame"]["x"], width=shape["frame"]["width"])))
                sys.exit(0)
print("null")
`, source)
assert.ok(target, 'The source needs an editable material containing two sibling rectangles and a PNG bitmap')

const scratch = await createTestScratch('large-sketch-editing-')
const operations = []
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
let app
let priorError
let action = 'desktop readiness'
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath, cwd: desktop,
    args: electronLaunchArgs(desktop, ['--desktop-acceptance-profile=' + profile, '--core-cpu-only']),
    env: scratch.environment(),
    chromiumSandbox: true, timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 45000 })
  action = 'open source archive'
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(source)
  const status = () => page.evaluate(() => window.coreDesktop.largeDocument.status())
  await expect.poll(async () => status().then(current => current.expandedBytes ?? 0, () => 0),
    { timeout: 90000 }).toBeGreaterThan(1024 ** 3)
  const opened = await status()
  const row = id => page.locator(`[data-layer-id="${id}"]`)
  const material = page.locator(`[data-source-material-id="${target.root}"]`)
  action = 'list source material'
  await expect(material).toBeVisible({ timeout: 60000 })
  action = 'prepare editable source material'
  await material.dblclick()
  const expand = async ids => {
    for (const id of ids) {
      const layer = row(id)
      await expect(layer).toBeVisible({ timeout: 45000 })
      if (await layer.getAttribute('aria-expanded') === 'false') await layer.press('ArrowRight')
    }
  }
  await expand(target.groupTrail)
  const layer = row(target.shape)
  const canvas = page.getByTestId('canvas')
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 45000 })
  await expect(layer).toBeVisible()
  let revision = opened.revision
  const edit = async (operation, work) => {
    action = operation
    await work()
    await expect.poll(async () => status().then(current => current.revision, () => undefined),
      { timeout: 30000 }).toBe(revision + 1)
    operations.push({ operation, revision: ++revision })
  }
  const shortcut = async key => {
    await canvas.focus()
    await page.keyboard.press(key)
  }
  const title = 'Large archive GUI acceptance'
  await edit('rename', async () => {
    await layer.click()
    await expect(layer).toHaveAttribute('aria-selected', 'true')
    await layer.press('F2')
    const name = layer.locator('.layer-rename input')
    await expect(name).toBeVisible()
    await name.fill(title)
    await name.press('Enter')
  })
  await edit('nudge', () => shortcut('ArrowRight'))
  await edit('undo', () => shortcut(modifier + '+z'))
  await edit('redo', () => shortcut(modifier + '+Shift+z'))
  const width = target.width + 12
  await edit('resize', async () => {
    await layer.click()
    const input = page.getByRole('spinbutton', { name: 'W', exact: true })
    await input.fill(String(width))
    await input.press('Enter')
  })
  for (const [property, operations] of [['visible', ['hide', 'show']], ['lock', ['lock', 'unlock']]]) {
    for (const operation of operations) {
      await edit(operation, async () => {
        await layer.hover()
        await layer.locator(`[data-layer-toggle="${property}"]`).click()
      })
    }
  }
  await edit('duplicate layer', async () => {
    await layer.click()
    await shortcut(modifier + '+d')
  })
  await edit('delete duplicate', () => shortcut('Backspace'))
  await edit('group', async () => {
    await layer.click()
    await row(target.sibling).click({ modifiers: [modifier] })
    await expect(page.locator('[role=treeitem][aria-selected=true]')).toHaveCount(2)
    await shortcut(modifier + '+g')
  })
  await edit('ungroup', () => shortcut(modifier + '+Shift+g'))
  await expand(target.bitmapTrail.slice(0, -1))
  await edit('duplicate file-backed bitmap', async () => {
    await row(target.bitmapTrail.at(-1)).click()
    await shortcut(modifier + '+d')
  })
  const bitmapCopy = await page.locator('[role=treeitem][aria-selected=true]').getAttribute('data-layer-id')
  assert.ok(bitmapCopy && bitmapCopy !== target.bitmapTrail.at(-1))

  action = 'export'
  const exported = path.join(scratch.root, 'working-copy.sketch')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, exported)
  await shortcut(modifier + '+Shift+s')
  await expect.poll(async () => stat(exported).then(info => info.size, () => 0), { timeout: 120000 })
    .toBeGreaterThan(0)

  const proof = probe(`
import hashlib, json, sys, zipfile
def find(node, key):
    if node.get("do_objectID") == key:
        return node
    return next((value for child in node.get("layers", []) if (value := find(child, key)) is not None), None)
def digest(archive, name):
    result = hashlib.sha256()
    with archive.open(name) as data:
        for chunk in iter(lambda: data.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()
def presets(layer):
    options = layer.get("exportOptions", {})
    return bool(options.get("shouldTrim", False)), [
            (item.get("fileFormat", "png"), item.get("scale", 1), item.get("name", ""),
             item.get("visibleScaleType", 0), item.get("absoluteSize", 0))
            for item in options.get("exportFormats", [])]
def untouched_members(archive, edited_page):
    return {entry.filename: (entry.file_size, entry.CRC) for entry in archive.infolist()
            if not entry.is_dir() and entry.filename != edited_page}
with zipfile.ZipFile(sys.argv[1]) as original, zipfile.ZipFile(sys.argv[2]) as exported:
    page = json.loads(exported.read(sys.argv[3]))
    shape = find(page, sys.argv[4])
    bitmap = find(page, sys.argv[5])
    member = sys.argv[6]
    original_bitmap = find(json.loads(original.read(sys.argv[3])), sys.argv[7])
    references = [bitmap.get("image", {}).get("_ref")]
    references.extend(fill.get("image", {}).get("_ref") for fill in bitmap.get("style", {}).get("fills", []))
    print(json.dumps(dict(name=shape["name"], width=shape["frame"]["width"], x=shape["frame"]["x"],
        untouchedMembersPreserved=untouched_members(original, sys.argv[3]) == untouched_members(exported, sys.argv[3]),
        copyRefersToOriginal=set(ref for ref in references if ref is not None) == {member},
        copyPresetsPreserved=presets(bitmap) == presets(original_bitmap),
        sourceAssetHashUnchanged=digest(original, member) == digest(exported, member))))
`, source, exported, target.page, target.shape, bitmapCopy, target.bitmapMember, target.bitmapTrail.at(-1))
  assert.deepEqual(proof, { name: title, width, x: target.x + 1,
    untouchedMembersPreserved: true, copyRefersToOriginal: true,
    copyPresetsPreserved: true, sourceAssetHashUnchanged: true })
  await expect.poll(async () => status().then(current => current.dirty, () => undefined)).toBe(false)
  const original = await stat(source)
  assert.equal(original.size, file.size)
  assert.equal(original.mtimeMs, file.mtimeMs)
  console.log(JSON.stringify({ archiveBytes: file.size, expandedBytes: opened.expandedBytes,
    indexedObjects: opened.indexedObjects, operations, suppliedBitmapReused: true,
    untouchedMembersPreserved: true, copyPresetsPreserved: true, sourceAssetHashUnchanged: true }))
} catch (error) {
  const outcome = error?.name === 'TimeoutError' ? 'timeout' : 'failed'
  priorError = new Error(`Large source editing acceptance ${outcome} during ${action}`)
  console.error(JSON.stringify({ archiveBytes: file.size, completedOperations: operations, failedOperation: action }))
} finally {
  await closeTestElectron(scratch, app, undefined, { priorError })
}
