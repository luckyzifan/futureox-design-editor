import { createRequire } from 'node:module'
import { withGhentWindow } from './ghent-window.mjs'
import { ghentUIFixture, layerId as id } from './ghent-ui-fixture.mjs'

const { unzipSync, zipSync } = createRequire(new URL('../../design-client/package.json', import.meta.url))('fflate')

function text(i, name, size = 20, fixed = false) {
  const attributes = {
    MSAttributedStringFontAttribute: { _class: 'fontDescriptor', attributes: { name: 'Helvetica', size } },
    MSAttributedStringColorAttribute: { _class: 'color', red: 0, green: 0, blue: 0, alpha: 1 },
    paragraphStyle: { _class: 'paragraphStyle', alignment: 0 },
  }
  return {
    _class: 'text', do_objectID: id(i), name, nameIsFixed: fixed, isVisible: true,
    frame: { _class: 'rect', x: 16, y: 36, width: 180, height: 55 },
    style: { _class: 'style', textStyle: { _class: 'textStyle', encodedAttributes: attributes } },
    attributedString: { _class: 'attributedString', string: name, attributes: [
      { _class: 'stringAttribute', location: 0, length: name.length, attributes },
    ] },
  }
}

async function fixture() {
  const archive = unzipSync(await ghentUIFixture())
  const name = 'pages/' + id(1) + '.json'
  const page = JSON.parse(Buffer.from(archive[name]))
  const art = page.layers.find(layer => layer.do_objectID === id(2))
  const stack = page.layers.find(layer => layer.do_objectID === id(5))
  const nest = stack.layers.find(layer => layer.do_objectID === id(6))
  delete stack.groupLayout
  art.layers.push(text(21, 'First heading'))
  stack.layers.push(text(22, 'Second heading'), text(23, 'Manual label', 20, true),
    text(24, 'First heading', 24), text(26, 'Third heading'))
  nest.layers.push(text(25, 'Nested heading'))
  archive[name] = Buffer.from(JSON.stringify(page))
  return zipSync(archive)
}

await withGhentWindow(async ({ page, expect, row, tree, press }) => {
  const expectSelection = (...ids) => expect.poll(() => tree.locator('[aria-selected=true][data-layer-id]')
    .evaluateAll(elements => elements.map(element => element.getAttribute('data-layer-id')).sort()))
    .toEqual(ids.map(id).sort())
  async function revealText() {
    for (const i of [2, 5, 6])
      if (await row(i).getAttribute('aria-expanded') === 'false') await row(i).press('ArrowRight')
  }

  // Native Sketch matches the style of the automatic text name. It
  // includes multiple same-style siblings and fixed names at this level.
  await revealText()
  await row(21).click()
  await press('Meta+Shift+m')
  await expectSelection(21, 22, 23, 26)

  await row(24).click()
  await row(23).click()
  await press('Meta+Shift+m')
  await expectSelection(23)

  await press('Meta+Alt+Shift+f')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')
  await revealText()
  await row(21).click()
  await press('Meta+Alt+a')
  await expectSelection(21, 24)
  console.log('PASS Sketch automatic text matches style and hierarchy while fixed names and Figma keep name matching')
}, { fixture, filename: 'AutomaticTextMatching.sketch' })
