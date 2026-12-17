import { unzipSync } from 'fflate'
import { expect, test, vi } from 'vitest'
import { allAssetsZip, sha256Hex, type AllAssetRun } from './all-assets-run'

test('All Assets ZIP uses the same legal DOS timestamp and payload bytes in west, UTC and east zones', async () => {
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
  const sha256 = await sha256Hex(bytes)
  const id = { documentId: 'fixed-doc', revision: 3, pageId: 'fixed-page' }
  const run: AllAssetRun = {
    ...id, scope: 'page', complete: true,
    counts: { selected: 1, delivered: 1, failed: 0, cancelled: 0, conflict: 0, blocked: 0 },
    items: [{
      task: { ...id, pageName: 'Page', id: 'fixed-task', nodeId: 'fixed-node', nodeName: 'Shape',
        settingId: 'fixed-setting', format: 'svg', scale: 1, suffix: '', path: 'Shape.svg',
        hidden: false, executable: true, pixelCount: 1 },
      status: 'delivered', bytes, sha256, width: 1, height: 1,
    }],
  }
  let previous: Uint8Array | undefined
  try {
    for (const [zone, offset] of [['UTC', 0], ['America/Phoenix', 420], ['Asia/Shanghai', -480]] as const) {
      vi.stubEnv('TZ', zone)
      // Assert the TZ control actually changed what fflate's local Date sees.
      expect(new Date('1980-01-01T00:00:00Z').getTimezoneOffset()).toBe(offset)
      const zip = allAssetsZip(run)
      if (previous) expect(zip).toEqual(previous)
      previous = zip
      const entries = unzipSync(zip)
      expect(Object.keys(entries).sort()).toEqual(['Shape.svg', 'manifest.json'])
      expect(entries['Shape.svg']).toEqual(bytes)
      expect(JSON.parse(new TextDecoder().decode(entries['manifest.json'])).items[0].sha256).toBe(sha256)

      const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
      const eocd = zip.length - 22
      expect(view.getUint32(eocd, true)).toBe(0x06054b50)
      expect(view.getUint16(eocd + 10, true)).toBe(2)
      let central = view.getUint32(eocd + 16, true)
      for (const unused of Object.keys(entries)) {
        expect(view.getUint32(central, true)).toBe(0x02014b50)
        const local = view.getUint32(central + 42, true)
        expect(view.getUint32(local, true)).toBe(0x04034b50)
        // Packed DOS 1980-01-01 00:00:00 (date high 16 bits, time low 16).
        expect(view.getUint32(central + 12, true)).toBe(0x00210000)
        expect(view.getUint32(local + 10, true)).toBe(0x00210000)
        central += 46 + view.getUint16(central + 28, true) +
          view.getUint16(central + 30, true) + view.getUint16(central + 32, true)
      }
    }
  } finally { vi.unstubAllEnvs() }
})
