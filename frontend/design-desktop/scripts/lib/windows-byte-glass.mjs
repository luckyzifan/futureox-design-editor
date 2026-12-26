// Analytic materials never exercise the four-plane byte resolve. Keep
// the fractional origin, partially covered corners and three color stops.
export const byteGlass = {
  schemaVersion: 38, id: 'byte-glass', name: 'Byte glass',
  pages: [{ id: 'p', name: 'p', children: ['bg', 'lens'], background: '#ffffff' }],
  nodes: {
    bg: { id: 'bg', kind: 'rectangle', width: 48, height: 48,
      fills: [{ kind: 'linear', color: '#ffffff', angle: 27, stops: [
        { offset: 0, color: '#e63946' }, { offset: 0.5, color: '#457b9d' }, { offset: 1, color: '#f4a261' },
      ] }] },
    lens: { id: 'lens', kind: 'rectangle', width: 36, height: 30,
      transform: [1, 0, 0, 1, 6.25, 8.5], radii: [8, 3, 11, 5],
      effects: [{ kind: 'glass', color: '#000000', radius: 0, glass: {
        depth: 8, bevelSize: 3, refraction: 0.85, dispersion: 0.8,
        lightAngle: 37, lightIntensity: 0.7, splay: 0.25,
      } }] },
  },
}
