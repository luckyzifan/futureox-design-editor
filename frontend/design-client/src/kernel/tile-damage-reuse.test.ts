import { describe, expect, test } from 'vitest'
import { blank, effect as makeEffect, node as makeNode, paint as makePaint, stroke as makeStroke, type DesignDocument, type DesignNode, type Matrix } from '../model'
import { freezeOwnedDocument } from '../immutable-document'
import { planTiles } from './tile-cache'
import { computeLocalizedDocumentDamage, MAX_LOCALIZED_DAMAGE_NODES, tileOutsideDamage } from './tile-damage-reuse'

function makeSceneWithGrid(count = 16): { doc: DesignDocument; pageId: string; ids: string[] } {
  const doc = blank('Localized Tile Damage Test')
  const pageId = doc.pages[0].id
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const col = i % 4
    const row = Math.floor(i / 4)
    const rect = makeNode('rectangle', col * 800 + 80, row * 800 + 80, 120, 90)
    doc.nodes[rect.id] = rect
    ids.push(rect.id)
  }
  doc.pages[0].children = ids
  freezeOwnedDocument(doc)
  return { doc, pageId, ids }
}

function updateNode(doc: DesignDocument, id: string, patch: Partial<DesignNode>): DesignDocument {
  const next: DesignDocument = {
    ...doc,
    nodes: {
      ...doc.nodes,
      [id]: {
        ...doc.nodes[id],
        ...patch,
      },
    },
  }
  freezeOwnedDocument(next)
  return next
}

describe('computeLocalizedDocumentDamage', () => {
  test('computes tight conservative world damage for single-node move, resize, rotate, and color edit', () => {
    const { doc, pageId, ids } = makeSceneWithGrid(16)
    const targetId = ids[0] // at (80, 80, 120, 90)

    // 1. Move: (80, 80) -> (140, 110)
    const moved = updateNode(doc, targetId, {
      transform: [1, 0, 0, 1, 140, 110],
    })
    const moveDamage = computeLocalizedDocumentDamage(doc, moved, pageId)
    expect(moveDamage).not.toBeNull()
    expect(moveDamage!.x).toBeLessThanOrEqual(80 - 16)
    expect(moveDamage!.y).toBeLessThanOrEqual(80 - 16)
    expect(moveDamage!.x + moveDamage!.width).toBeGreaterThanOrEqual(140 + 120 + 16)
    expect(moveDamage!.y + moveDamage!.height).toBeGreaterThanOrEqual(110 + 90 + 16)
    // Must stay localized near tile (0,0), nowhere near col=1 (x=880)
    expect(moveDamage!.x + moveDamage!.width).toBeLessThan(400)
    expect(moveDamage!.y + moveDamage!.height).toBeLessThan(350)

    // 2. Resize: width 120 -> 220, height 90 -> 150
    const resized = updateNode(moved, targetId, { width: 220, height: 150 })
    const resizeDamage = computeLocalizedDocumentDamage(moved, resized, pageId)
    expect(resizeDamage).not.toBeNull()
    expect(resizeDamage!.x).toBeLessThanOrEqual(140 - 16)
    expect(resizeDamage!.x + resizeDamage!.width).toBeGreaterThanOrEqual(140 + 220 + 16)
    expect(resizeDamage!.y + resizeDamage!.height).toBeGreaterThanOrEqual(110 + 150 + 16)
    expect(resizeDamage!.x + resizeDamage!.width).toBeLessThan(450)

    // 3. Rotate: 30 deg rotation around origin
    const angle = Math.PI / 6
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const rotated = updateNode(resized, targetId, {
      transform: [cos, sin, -sin, cos, 140, 110] as Matrix,
    })
    const rotateDamage = computeLocalizedDocumentDamage(resized, rotated, pageId)
    expect(rotateDamage).not.toBeNull()
    // Rotated bottom-left corner shifts left by height * sin(30deg) = 75 -> x = 65
    expect(rotateDamage!.x).toBeLessThanOrEqual(65 - 16 + 1e-9)
    expect(rotateDamage!.x + rotateDamage!.width).toBeLessThan(500)

    // 4. Property / color edit: solid fill change
    const recolored = updateNode(rotated, targetId, {
      fills: [{ ...makePaint('solid'), color: '#1288ff' }],
    })
    const colorDamage = computeLocalizedDocumentDamage(rotated, recolored, pageId)
    expect(colorDamage).not.toBeNull()
    expect(colorDamage!.x + colorDamage!.width).toBeLessThan(500)
  })

  test('expands damage bounds by shadow, blur, stroke halo, world scale, and pageBackdropPadding', () => {
    const { doc, pageId, ids } = makeSceneWithGrid(4)
    const targetId = ids[0] // (80, 80, 120, 90)
    const shadow = makeEffect('shadow')
    shadow.radius = 20
    shadow.x = 12
    shadow.y = -8
    shadow.spread = 6

    const stroke = makeStroke()
    stroke.width = 10
    stroke.visible = true

    // Scale node by 2x in world matrix
    const withEffects = updateNode(doc, targetId, {
      transform: [2, 0, 0, 2, 80, 80],
      effects: [shadow],
      strokes: [stroke],
    })
    const damage = computeLocalizedDocumentDamage(doc, withEffects, pageId)
    expect(damage).not.toBeNull()

    // Expected local halo on `withEffects`:
    // radius*3 + |x| + |y| + |spread| + strokeWidth*2 + 16 = 60 + 12 + 8 + 6 + 20 + 16 = 122
    // Scaled by 2x = 244 world units around [80..320, 80..260]
    const expectedPad = (20 * 3 + 12 + 8 + 6 + 10 * 2 + 16) * 2
    expect(damage!.x).toBeLessThanOrEqual(80 - expectedPad + 1e-6)
    expect(damage!.y).toBeLessThanOrEqual(80 - expectedPad + 1e-6)
    expect(damage!.x + damage!.width).toBeGreaterThanOrEqual(80 + 120 * 2 + expectedPad - 1e-6)
    expect(damage!.y + damage!.height).toBeGreaterThanOrEqual(80 + 90 * 2 + expectedPad - 1e-6)

    // Add a distant non-overlapping root background-blur reader -> expands by pageBackdropPadding
    const distantBlur = makeNode('rectangle', 2400, 2400, 100, 100)
    const bgBlur = makeEffect('background-blur')
    bgBlur.radius = 15
    distantBlur.effects = [bgBlur]
    const baseWithBackdrop: DesignDocument = {
      ...doc,
      nodes: { ...doc.nodes, [distantBlur.id]: distantBlur },
      pages: [{ ...doc.pages[0], children: [...doc.pages[0].children, distantBlur.id] }],
    }
    freezeOwnedDocument(baseWithBackdrop)
    const editedWithBackdrop = updateNode(baseWithBackdrop, targetId, {
      fills: [{ ...makePaint('solid'), color: '#ff3366' }],
    })
    const paddedDamage = computeLocalizedDocumentDamage(baseWithBackdrop, editedWithBackdrop, pageId)
    expect(paddedDamage).not.toBeNull()
    // Base pad 16 + pageBackdropPadding (15 * 3 = 45) = 61
    expect(paddedDamage!.x).toBeLessThanOrEqual(80 - (16 + 45) + 1e-6)
  })

  test('falls back to null for mask, booleanOperation, and backdrop-blur / glass hazards', () => {
    const { doc, pageId, ids } = makeSceneWithGrid(4)
    const targetId = ids[0]

    // 1. Changed node is a mask
    const maskedBase = updateNode(doc, targetId, { mask: true })
    const maskedMoved = updateNode(maskedBase, targetId, { transform: [1, 0, 0, 1, 100, 80] })
    expect(computeLocalizedDocumentDamage(maskedBase, maskedMoved, pageId)).toBeNull()

    // 2. Changed node has booleanOperation
    const boolBase = updateNode(doc, targetId, { booleanOperation: 'subtract' })
    const boolMoved = updateNode(boolBase, targetId, { transform: [1, 0, 0, 1, 100, 80] })
    expect(computeLocalizedDocumentDamage(boolBase, boolMoved, pageId)).toBeNull()

    // 3. Changed node has visible background-blur
    const bgBlur = makeEffect('background-blur')
    bgBlur.radius = 12
    const blurBase = updateNode(doc, targetId, { effects: [bgBlur] })
    const blurMoved = updateNode(blurBase, targetId, { transform: [1, 0, 0, 1, 100, 80] })
    expect(computeLocalizedDocumentDamage(blurBase, blurMoved, pageId)).toBeNull()

    // 4. Changed pass-through group has a background-blur descendant (not isolated)
    const group = makeNode('group', 50, 50, 200, 200)
    group.blend = 'pass-through'
    const childBlur = makeNode('rectangle', 10, 10, 80, 80)
    childBlur.effects = [bgBlur]
    group.children = [childBlur.id]
    const unisolatedDoc: DesignDocument = {
      ...doc,
      nodes: { ...doc.nodes, [group.id]: group, [childBlur.id]: childBlur },
      pages: [{ ...doc.pages[0], children: [...doc.pages[0].children, group.id] }],
    }
    freezeOwnedDocument(unisolatedDoc)
    const unisolatedMoved = updateNode(unisolatedDoc, group.id, { transform: [1, 0, 0, 1, 70, 50] })
    expect(computeLocalizedDocumentDamage(unisolatedDoc, unisolatedMoved, pageId)).toBeNull()

    // 5. Unchanged foreground background-blur reader overlaps candidate damage rect
    const overlayBlur = makeNode('rectangle', 90, 90, 140, 140)
    overlayBlur.effects = [bgBlur]
    const overlapDoc: DesignDocument = {
      ...doc,
      nodes: { ...doc.nodes, [overlayBlur.id]: overlayBlur },
      pages: [{ ...doc.pages[0], children: [...doc.pages[0].children, overlayBlur.id] }],
    }
    freezeOwnedDocument(overlapDoc)
    const overlapMoved = updateNode(overlapDoc, targetId, { transform: [1, 0, 0, 1, 95, 85] })
    expect(computeLocalizedDocumentDamage(overlapDoc, overlapMoved, pageId)).toBeNull()
  })

  test('falls back to null on page background, schema/color/font/id change, node add/delete, or >64 changed nodes', () => {
    const { doc, pageId, ids } = makeSceneWithGrid(70)
    const targetId = ids[0]

    // Same snapshot reference -> null
    expect(computeLocalizedDocumentDamage(doc, doc, pageId)).toBeNull()

    // Document id mismatch -> null
    const diffId: DesignDocument = { ...updateNode(doc, targetId, { width: 150 }), id: 'other-doc' }
    freezeOwnedDocument(diffId)
    expect(computeLocalizedDocumentDamage(doc, diffId, pageId)).toBeNull()

    // Page background changed -> null
    const bgChanged: DesignDocument = {
      ...doc,
      nodes: { ...doc.nodes, [targetId]: { ...doc.nodes[targetId], width: 140 } },
      pages: doc.pages.map(p => (p.id === pageId ? { ...p, background: '#112233' } : p)),
    }
    freezeOwnedDocument(bgChanged)
    expect(computeLocalizedDocumentDamage(doc, bgChanged, pageId)).toBeNull()

    // Missing pageId -> null
    const moved = updateNode(doc, targetId, { width: 140 })
    expect(computeLocalizedDocumentDamage(doc, moved, 'missing-page')).toBeNull()

    // colorManagement changed -> null
    const colorChanged: DesignDocument = {
      ...moved,
      colorManagement: { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 },
    }
    freezeOwnedDocument(colorChanged)
    expect(computeLocalizedDocumentDamage(doc, colorChanged, pageId)).toBeNull()

    // fonts changed -> null
    const fontsChanged: DesignDocument = {
      ...moved,
      fonts: { Inter: { family: 'Inter', data: 'AAAA' } },
    }
    freezeOwnedDocument(fontsChanged)
    expect(computeLocalizedDocumentDamage(doc, fontsChanged, pageId)).toBeNull()

    // Node added -> null
    const extra = makeNode('rectangle', 0, 0, 50, 50)
    const addedDoc: DesignDocument = {
      ...doc,
      nodes: { ...doc.nodes, [extra.id]: extra },
      pages: [{ ...doc.pages[0], children: [...doc.pages[0].children, extra.id] }],
    }
    freezeOwnedDocument(addedDoc)
    expect(computeLocalizedDocumentDamage(doc, addedDoc, pageId)).toBeNull()

    // > 64 nodes changed -> null
    const nextNodes = { ...doc.nodes }
    for (let i = 0; i < MAX_LOCALIZED_DAMAGE_NODES + 1; i++) {
      const id = ids[i]
      nextNodes[id] = { ...nextNodes[id], opacity: 0.75 }
    }
    const bulkDoc: DesignDocument = { ...doc, nodes: nextNodes }
    freezeOwnedDocument(bulkDoc)
    expect(computeLocalizedDocumentDamage(doc, bulkDoc, pageId)).toBeNull()
  })

  test('maintains exact undo/redo symmetry across forward and reverse transitions', () => {
    const { doc, pageId, ids } = makeSceneWithGrid(8)
    const targetId = ids[2]
    const shadow = makeEffect('shadow')
    shadow.radius = 14
    shadow.x = 6
    shadow.y = 10
    const edited = updateNode(doc, targetId, {
      transform: [0.8660254, 0.5, -0.5, 0.8660254, 1720, 140],
      width: 180,
      height: 130,
      effects: [shadow],
    })

    const forward = computeLocalizedDocumentDamage(doc, edited, pageId)
    const undo = computeLocalizedDocumentDamage(edited, doc, pageId)
    expect(forward).not.toBeNull()
    expect(undo).toEqual(forward)
  })

  test('prunes 9,400+ unchanged siblings quickly and allows isolated background-blur descendants', () => {
    const doc = blank('9400-node E-Commerce Board')
    const pageId = doc.pages[0].id
    const rootChildren: string[] = []
    let targetCardId = ''
    for (let b = 0; b < 40; b++) {
      const board = makeNode('frame', (b % 8) * 1400, Math.floor(b / 8) * 1400, 1200, 1200)
      board.blend = 'normal' // isolated frame
      const children: string[] = []
      for (let c = 0; c < 235; c++) {
        const item = makeNode('rectangle', (c % 15) * 75 + 10, Math.floor(c / 15) * 70 + 10, 60, 50)
        if (b === 0 && c === 0) {
          targetCardId = item.id
        }
        doc.nodes[item.id] = item
        children.push(item.id)
      }
      board.children = children
      doc.nodes[board.id] = board
      rootChildren.push(board.id)
    }
    // Total nodes = 40 + 40*235 = 9,440 nodes
    doc.pages[0].children = rootChildren
    freezeOwnedDocument(doc)

    const moved = updateNode(doc, targetCardId, { transform: [1, 0, 0, 1, 24, 18] })
    const damage = computeLocalizedDocumentDamage(doc, moved, pageId)
    expect(damage).not.toBeNull()
    expect(damage!.x + damage!.width).toBeLessThan(200)
    expect(damage!.y + damage!.height).toBeLessThan(200)

    // Isolated frame moving with a background-blur child inside it IS localized (isolated ancestor blend !== 'pass-through')
    const isolatedCard = makeNode('frame', 200, 200, 160, 120)
    isolatedCard.blend = 'normal'
    const innerBlur = makeNode('rectangle', 10, 10, 80, 60)
    const bgBlur = makeEffect('background-blur')
    bgBlur.radius = 8
    innerBlur.effects = [bgBlur]
    isolatedCard.children = [innerBlur.id]
    const withIsolatedBlur: DesignDocument = {
      ...doc,
      nodes: { ...doc.nodes, [isolatedCard.id]: isolatedCard, [innerBlur.id]: innerBlur },
      pages: [{ ...doc.pages[0], children: [...doc.pages[0].children, isolatedCard.id] }],
    }
    freezeOwnedDocument(withIsolatedBlur)
    const movedIsolated = updateNode(withIsolatedBlur, isolatedCard.id, { transform: [1, 0, 0, 1, 220, 210] })
    expect(computeLocalizedDocumentDamage(withIsolatedBlur, movedIsolated, pageId)).not.toBeNull()
  })

  test('LIS child permutation localizes reorder damage to only the moved layer, and stationary sibling masks do not wipe artboards', () => {
    const { doc, pageId, ids } = makeSceneWithGrid(16)
    // Reorder ids[0] (at 80,80) to the front across 15 distant siblings:
    // LIS keeps ids[1..15] stationary, so only ids[0]'s footprint is damaged!
    const rootReordered: DesignDocument = {
      ...doc,
      pages: [{ ...doc.pages[0], children: [...ids.slice(1), ids[0]] }],
    }
    freezeOwnedDocument(rootReordered)
    const rootReorderDamage = computeLocalizedDocumentDamage(doc, rootReordered, pageId)
    expect(rootReorderDamage).not.toBeNull()
    expect(rootReorderDamage!.x + rootReorderDamage!.width).toBeLessThan(300)
    expect(rootReorderDamage!.y + rootReorderDamage!.height).toBeLessThan(300)

    // Artboard containing a stationary mask + distant non-mask siblings (like 117.sketch):
    const artboard = makeNode('frame', 0, 0, 1920, 1080)
    const maskChild = makeNode('rectangle', 10, 10, 100, 100)
    maskChild.mask = true
    maskChild.maskChain = 'start'
    const maskedSibling = makeNode('rectangle', 20, 20, 50, 50)
    const distantLeaf = makeNode('rectangle', 1600, 900, 40, 30)
    distantLeaf.maskChain = undefined
    const distantLeaf2 = makeNode('rectangle', 1660, 900, 40, 30)
    artboard.children = [maskChild.id, maskedSibling.id, distantLeaf.id, distantLeaf2.id]
    const maskDoc = blank('Stationary Mask Sibling Test')
    maskDoc.pages[0].children = [artboard.id]
    maskDoc.nodes = {
      [artboard.id]: artboard,
      [maskChild.id]: maskChild,
      [maskedSibling.id]: maskedSibling,
      [distantLeaf.id]: distantLeaf,
      [distantLeaf2.id]: distantLeaf2,
    }
    freezeOwnedDocument(maskDoc)

    // Moving distantLeaf must NOT invalidate the whole 1920x1080 artboard!
    const movedLeaf = updateNode(maskDoc, distantLeaf.id, { transform: [1, 0, 0, 1, 1610, 905] })
    const leafDamage = computeLocalizedDocumentDamage(maskDoc, movedLeaf, maskDoc.pages[0].id)
    expect(leafDamage).not.toBeNull()
    expect(leafDamage!.x).toBeGreaterThan(1500)
    expect(leafDamage!.y).toBeGreaterThan(800)

    // Reordering distantLeaf vs distantLeaf2 inside artboard stays localized to moved child!
    const childReordered = updateNode(maskDoc, artboard.id, {
      children: [maskChild.id, maskedSibling.id, distantLeaf2.id, distantLeaf.id],
    })
    const childReorderDamage = computeLocalizedDocumentDamage(maskDoc, childReordered, maskDoc.pages[0].id)
    expect(childReorderDamage).not.toBeNull()
    expect(childReorderDamage!.x).toBeGreaterThan(1500)
    expect(childReorderDamage!.width).toBeLessThan(200)

    // Moving the mask itself MUST conservatively reject (return null)
    const movedMask = updateNode(maskDoc, maskChild.id, { transform: [1, 0, 0, 1, 15, 15] })
    expect(computeLocalizedDocumentDamage(maskDoc, movedMask, maskDoc.pages[0].id)).toBeNull()

    // Moving a sibling overlapping a stationary full-artboard mask (e.g. 111.sketch)
    // still localizes damage to only the moved sibling's bounds (masks are pointwise).
    const fullMask = makeNode('rectangle', 0, 0, 1920, 1080)
    fullMask.mask = true
    fullMask.maskType = 'shape'
    const card = makeNode('rectangle', 200, 300, 300, 180)
    const fullBoard = makeNode('frame', 0, 0, 1920, 1080)
    fullBoard.clip = true
    fullBoard.children = [fullMask.id, card.id]
    const fullMaskDoc = blank('Full Artboard Mask Test')
    fullMaskDoc.pages[0].children = [fullBoard.id]
    fullMaskDoc.nodes = { [fullBoard.id]: fullBoard, [fullMask.id]: fullMask, [card.id]: card }
    freezeOwnedDocument(fullMaskDoc)
    const movedCard = updateNode(fullMaskDoc, card.id, { transform: [1, 0, 0, 1, 280, 340] })
    const cardDamage = computeLocalizedDocumentDamage(fullMaskDoc, movedCard, fullMaskDoc.pages[0].id)
    expect(cardDamage).not.toBeNull()
    expect(cardDamage!.width).toBeLessThan(500)
    expect(cardDamage!.height).toBeLessThan(350)
    const movedFullMask = updateNode(fullMaskDoc, fullMask.id, { transform: [1, 0, 0, 1, 10, 0] })
    expect(computeLocalizedDocumentDamage(fullMaskDoc, movedFullMask, fullMaskDoc.pages[0].id)).toBeNull()

    // Moving a group that contains an unchanged descendant booleanOperation localizes
    // damage tightly to the group's footprint, while mutating the boolean or its operand returns null.
    const boolOp = makeNode('group', 10, 10, 80, 60)
    boolOp.booleanOperation = 'union'
    const opA = makeNode('rectangle', 0, 0, 50, 50)
    const opB = makeNode('rectangle', 30, 10, 50, 50)
    boolOp.children = [opA.id, opB.id]
    const carrier = makeNode('group', 400, 200, 120, 100)
    carrier.children = [boolOp.id]
    const boolCarrierDoc = blank('Unchanged Descendant Boolean Test')
    boolCarrierDoc.pages[0].children = [carrier.id]
    boolCarrierDoc.nodes = { [carrier.id]: carrier, [boolOp.id]: boolOp, [opA.id]: opA, [opB.id]: opB }
    freezeOwnedDocument(boolCarrierDoc)
    const movedCarrier = updateNode(boolCarrierDoc, carrier.id, { transform: [1, 0, 0, 1, 460, 230] })
    const carrierDamage = computeLocalizedDocumentDamage(boolCarrierDoc, movedCarrier, boolCarrierDoc.pages[0].id)
    expect(carrierDamage).not.toBeNull()
    expect(carrierDamage!.width).toBeLessThan(260)
    const movedOperand = updateNode(boolCarrierDoc, opA.id, { transform: [1, 0, 0, 1, 5, 0] })
    expect(computeLocalizedDocumentDamage(boolCarrierDoc, movedOperand, boolCarrierDoc.pages[0].id)).toBeNull()
  })

  test('covers radial Zoom Blur reach and same-artboard Sketch Liquid Glass refraction', () => {
    const doc = blank('Backdrop Halo Test')
    const pageId = doc.pages[0].id
    const moving = makeNode('rectangle', 100, 100, 400, 400)
    const zoom = makeEffect('zoom-blur')
    zoom.zoomBlur = { amount: 40, center: [0.25, 0.75] }
    moving.effects = [zoom]
    doc.nodes[moving.id] = moving
    doc.pages[0].children = [moving.id]
    freezeOwnedDocument(doc)
    const moved = updateNode(doc, moving.id, { transform: [1, 0, 0, 1, 110, 100] })
    const damage = computeLocalizedDocumentDamage(doc, moved, pageId)
    expect(damage).not.toBeNull()
    expect(damage!.x + damage!.width).toBeGreaterThan(1030)

    const glassDoc = blank('Same Artboard Glass Refraction')
    const glassPage = glassDoc.pages[0].id
    const board = makeNode('frame', 0, 0, 900, 700)
    board.blend = 'normal'
    board.clip = true
    const sibling = makeNode('rectangle', 100, 100, 80, 80)
    const lens = makeNode('rectangle', 250, 100, 100, 100)
    const glass = makeEffect('glass')
    glass.sketchBackdrop = true
    glass.radius = 0
    glass.glass = { depth: 8, refraction: 1, dispersion: 1, lightAngle: 45, lightIntensity: 0.5 }
    lens.effects = [glass]
    board.children = [sibling.id, lens.id]
    glassDoc.nodes = { [board.id]: board, [sibling.id]: sibling, [lens.id]: lens }
    glassDoc.pages[0].children = [board.id]
    freezeOwnedDocument(glassDoc)
    const movedSibling = updateNode(glassDoc, sibling.id, { transform: [1, 0, 0, 1, 110, 100] })
    expect(computeLocalizedDocumentDamage(glassDoc, movedSibling, glassPage)).toBeNull()
  })
})

describe('tileOutsideDamage', () => {
  test('classifies 512x512 tiles across zoom, fractional phase, and filter gutter margins', () => {
    const tiles = planTiles({ x: 0, y: 0, width: 2048, height: 1536 }, 1, 64, { x: 0, y: 0 })
    // 4x3 = 12 tiles (each x = col*512 - 1, width = 514, gutter = 1)
    expect(tiles).toHaveLength(12)

    const damageTopLeft = { x: 40, y: 40, width: 160, height: 120 }
    const inside = tiles.filter(t => !tileOutsideDamage(t, damageTopLeft))
    const outside = tiles.filter(t => tileOutsideDamage(t, damageTopLeft))
    expect(inside.map(t => t.key)).toEqual(['1:0:0:0:0'])
    expect(outside).toHaveLength(11)

    // Boundary gutter math: tile at x=512, width=512, zoom=2, phaseX=0.5, gutterPx=4
    // Expanded world X span = [(512 - 0.5 - 4)/2, (512 - 0.5 + 512 + 4)/2] = [253.75, 513.75]
    const fractionalTile = {
      key: '2:0.5:0:1:0',
      x: 512,
      y: 0,
      width: 512,
      height: 512,
      zoom: 2,
      phaseX: 0.5,
      phaseY: 0,
      gutter: 1,
    }
    expect(tileOutsideDamage(fractionalTile, { x: 0, y: 10, width: 253.7, height: 50 }, 4)).toBe(true)
    // Touching exact boundary 253.75 is NOT strictly disjoint -> must return false (conservative)
    expect(tileOutsideDamage(fractionalTile, { x: 0, y: 10, width: 253.75, height: 50 }, 4)).toBe(false)
    expect(tileOutsideDamage(fractionalTile, { x: 513.76, y: 10, width: 40, height: 50 }, 4)).toBe(true)

    // Non-finite or invalid tile/damage fails closed (returns false)
    expect(tileOutsideDamage({ ...fractionalTile, zoom: 0 }, damageTopLeft, 2)).toBe(false)
    expect(tileOutsideDamage(fractionalTile, { x: NaN, y: 0, width: 10, height: 10 }, 2)).toBe(false)
  })
})

describe('#7617 cross-tile paint dependencies', () => {
  test.each(['fill','stroke'] as const)('remote %s pattern invalidates its source in both directions', kind => {
    const {doc, pageId, ids} = makeSceneWithGrid()
    const paint = {...makePaint('#224466'), kind:'pattern' as const, sourceNodeId:ids[0]}
    const source = updateNode(doc,ids[15],kind === 'fill' ? {fills:[paint]} : {strokes:[{...makeStroke(),paint}]})
    const next = updateNode(source,ids[0],{fills:[makePaint('#ff0000')]})
    expect(computeLocalizedDocumentDamage(source,next,pageId)).toBeNull()
    expect(computeLocalizedDocumentDamage(next,source,pageId)).toBeNull()
    const other = updateNode(source,ids[1],{opacity:.7})
    expect(computeLocalizedDocumentDamage(source,other,pageId)).not.toBeNull()
  })

  test('a simultaneous node move does not hide a page variable mode change', () => {
    const {doc, pageId, ids} = makeSceneWithGrid()
    const moved = updateNode(doc,ids[0],{transform:[1,0,0,1,81,80]})
    expect(computeLocalizedDocumentDamage(doc,moved,pageId)).not.toBeNull()
    const next = {...moved,pages:[{...doc.pages[0],variableModes:{theme:'Dark'}}]}
    expect(computeLocalizedDocumentDamage(doc,next,pageId)).toBeNull()
    expect(computeLocalizedDocumentDamage(next,doc,pageId)).toBeNull()
  })

  test.each(['shadow','strokes','background-blur','glass'] as const)('shared %s cannot be clipped to local paint bounds', async kind => {
    const {emptySystem} = await import('../design-system')
    const {doc, pageId, ids} = makeSceneWithGrid()
    const designSystem = emptySystem()
    const stroke = kind === 'strokes'
    designSystem.styles.shared = stroke
      ? {name:'Stroke',kind:'paint',value:[makePaint('#123456')]}
      : {name:'Effect',kind:'effect',value:[{...makeEffect(kind),visible:true,radius:60,x:40,y:40}]}
    const source = updateNode({...doc, designSystem},ids[0],{styleRefs:{[stroke ? 'strokes':'effects']:'shared'}})
    const changed = updateNode(source,ids[0],{opacity:.3})
    expect(computeLocalizedDocumentDamage(source,changed,pageId)).toBeNull()
    const sibling = updateNode(source,ids[3],{opacity:.4})
    const result = computeLocalizedDocumentDamage(source,sibling,pageId)
    if (kind === 'glass' || kind === 'background-blur') expect(result).toBeNull()
    else expect(result).not.toBeNull()
  })
})

test.each(['radius', 'spread', 'x', 'y'] as const)('invalid blur %s cannot certify reuse outside an underestimated damage region', field => {
  const { doc, pageId, ids } = makeSceneWithGrid()
  const next = updateNode(doc, ids[0], { effects: [{ ...makeEffect('blur'), [field]: NaN }] })
  expect(computeLocalizedDocumentDamage(doc, next, pageId)).toBeNull()
})
