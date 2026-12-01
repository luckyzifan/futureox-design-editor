// Deterministic unmanaged scene for the analytic tile surface-budget regression.
// Run with 2 for the reduced case, or with 3000 / 20000 for the matrix.
const count = Number(process.argv[2])
if (!Number.isSafeInteger(count) || count < 2 || count > 20000)
  throw Error('Expected a node count from 2 to 20000')

const solid = (color, opacity) => ({ kind: 'solid', color, opacity })
const blur = (kind, radius) => ({ kind, radius, color: '#000000' })
const shadow = (radius, x, y, color, opacity) => ({ kind: 'shadow', radius, x, y, color, opacity })
const compound = [
  shadow(4, 1.25, 2.125, '#741934', 0.72),
  blur('background-blur', 16),
  blur('blur', 8),
]
const children = ['pattern', 'frost']
const nodes = {
  pattern: {
    id: 'pattern', kind: 'rectangle', width: 72, height: 66, transform: [1, 0, 0, 1, -10, -9],
    fills: [{ kind: 'linear', color: '#ffffff', stops: [
      { offset: 0, color: '#2461b9' }, { offset: 0.45, color: '#f3ae31' }, { offset: 1, color: '#a21393' },
    ] }],
  },
  frost: {
    id: 'frost', kind: 'ellipse', width: 36, height: 28, opacity: 0.84, transform: [1, 0, 0, 1, 0.375, -0.125],
    fills: [solid('#48b372', 0.38)], effects: compound,
  },
}
const styles = [
  { fills: [solid('#2582a6', 0.47)], effects: compound },
  { fills: [{ kind: 'linear', color: '#ffffff', stops: [
    { offset: 0, color: '#bd152e' }, { offset: 1, color: '#4320cb' },
  ] }], effects: [blur('blur', 2.125)] },
  { fills: [solid('#2a5ef0', 0.47)], effects: [blur('background-blur', 3)] },
  { fills: [solid('#c59756')], effects: [shadow(4, -1.125, 1.5, '#491f3c')] },
]
for (let i = 2; i < count; i++) {
  const id = 'cell' + i, cell = i - 1
  children.push(id)
  nodes[id] = {
    id, kind: i % 2 ? 'ellipse' : 'rectangle', width: 36 + i % 5, height: 28 + i % 7,
    transform: [1, 0, 0, 1, cell % 100 * 72 + 0.375, Math.floor(cell / 100) * 68 - 0.125],
    ...styles[i % styles.length],
  }
}
const document = {
  schemaVersion: 20, id: 'd', name: 'Mixed effects ' + count,
  pages: [{ id: 'p', name: 'p', background: '#231b39', children }], nodes,
}
process.stdout.write(JSON.stringify(document))
