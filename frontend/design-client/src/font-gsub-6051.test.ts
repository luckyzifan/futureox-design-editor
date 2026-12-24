import { expect, test } from 'vitest'
import { parseGsubBytes } from './font-gsub'
import { openTypeGroupsForFont } from './typography-advanced'

function buildSyntheticGsubFont(features: Array<{ tag: string; name?: string }>) {
  const nameEntries: Array<{ id: number; text: string }> = []
  features.forEach((feature, index) => {
    if (feature.name) nameEntries.push({ id: 256 + index, text: feature.name })
  })
  const nameStringBytes: number[] = []
  for (const entry of nameEntries) {
    for (const char of entry.text) {
      const code = char.charCodeAt(0)
      nameStringBytes.push(code >> 8, code & 0xff)
    }
  }
  const nameRecordBytes: number[] = []
  let stringOffset = 0
  for (const entry of nameEntries) {
    const encodedLength = entry.text.length * 2
    for (const value of [3, 1, 0x0409, entry.id, encodedLength, stringOffset]) {
      nameRecordBytes.push(value >> 8, value & 0xff)
    }
    stringOffset += encodedLength
  }
  const nameLength = 6 + nameRecordBytes.length + nameStringBytes.length
  const nameTable = new Uint8Array(nameLength)
  const nameView = new DataView(nameTable.buffer)
  nameView.setUint16(0, 0)
  nameView.setUint16(2, nameEntries.length)
  nameView.setUint16(4, 6 + nameRecordBytes.length)
  nameRecordBytes.forEach((byte, index) => { nameTable[6 + index] = byte })
  nameStringBytes.forEach((byte, index) => { nameTable[6 + nameRecordBytes.length + index] = byte })

  const featureCount = features.length
  const featureListSize = 2 + featureCount * 6 + features.reduce((sum, feature) => sum + 4 + (feature.name ? 4 : 0), 0)
  const gsub = new Uint8Array(12 + featureListSize)
  const view = new DataView(gsub.buffer)
  view.setUint16(0, 1)
  view.setUint16(2, 0)
  view.setUint16(4, 10)
  view.setUint16(6, 12)
  view.setUint16(8, 12 + featureListSize)
  view.setUint16(10, 0)
  view.setUint16(12, featureCount)
  let featureCursor = 14 + featureCount * 6
  features.forEach((feature, index) => {
    const record = 14 + index * 6
    for (let i = 0; i < 4; i++) gsub[record + i] = feature.tag.charCodeAt(i)
    view.setUint16(record + 4, featureCursor - 12)
    view.setUint16(featureCursor, feature.name ? 4 : 0)
    view.setUint16(featureCursor + 2, 0)
    if (feature.name) {
      view.setUint16(featureCursor + 4, 0)
      view.setUint16(featureCursor + 6, 256 + index)
      featureCursor += 8
    } else {
      featureCursor += 4
    }
  })

  const sfntHeader = 12 + 2 * 16
  const nameOffset = sfntHeader
  const gsubOffset = nameOffset + nameTable.length
  const out = new Uint8Array(gsubOffset + gsub.length)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, 0x00010000)
  outView.setUint16(4, 2)
  const writeRecord = (recordOffset: number, tag: string, offset: number, length: number) => {
    for (let i = 0; i < 4; i++) out[recordOffset + i] = tag.charCodeAt(i)
    outView.setUint32(recordOffset + 8, offset)
    outView.setUint32(recordOffset + 12, length)
  }
  writeRecord(12, 'GSUB', gsubOffset, gsub.length)
  writeRecord(28, 'name', nameOffset, nameTable.length)
  out.set(nameTable, nameOffset)
  out.set(gsub, gsubOffset)
  return out
}

test('#6051 GSUB parser enumerates real font features, friendly SS/CV names, and dynamic groups', () => {
  const font = buildSyntheticGsubFont([
    { tag: 'zero' },
    { tag: 'ss04', name: 'Open four' },
    { tag: 'ss05', name: 'Alternate g' },
    { tag: 'ss19' },
    { tag: 'cv02', name: 'Single-storey a' },
    { tag: 'calt' },
    { tag: 'ordn' },
    { tag: 'hlig' },
    { tag: 'salt' },
    { tag: 'titl' },
  ])
  const table = parseGsubBytes(font)
  expect(table.features.map(feature => feature.tag).sort()).toEqual(['calt', 'cv02', 'hlig', 'ordn', 'salt', 'ss04', 'ss05', 'ss19', 'titl', 'zero'])
  expect(table.features.find(feature => feature.tag === 'ss05')?.uiName).toBe('Alternate g')
  expect(table.features.find(feature => feature.tag === 'cv02')?.uiName).toBe('Single-storey a')
  const groups = openTypeGroupsForFont(table.features, 'en')
  const tags = groups.flatMap(group => group.items.map(item => item.tag))
  expect(tags).toEqual(expect.arrayContaining(['zero', 'ss04', 'ss05', 'cv02', 'calt', 'ordn', 'hlig', 'salt', 'titl']))
  expect(tags).not.toContain('liga')
  expect(groups.flatMap(group => group.items).find(item => item.tag === 'ss05')?.en).toBe('Alternate g')
  expect(groups.flatMap(group => group.items).find(item => item.tag === 'ss19')?.en).toBe('Set 19')
})
