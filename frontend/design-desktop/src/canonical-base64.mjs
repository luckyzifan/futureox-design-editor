// Strict padded standard Base64 length validation without decoding or copying.
// Shared by host boundaries that only need to validate and bound payloads.
const SEXTET = new Uint8Array(256).fill(255)
for (let i = 0; i < 26; i++) {
  SEXTET[65 + i] = i
  SEXTET[97 + i] = 26 + i
}
for (let i = 0; i < 10; i++) SEXTET[48 + i] = 52 + i
SEXTET[43] = 62
SEXTET[47] = 63

export function canonicalBase64DecodedLength(data) {
  if (typeof data !== 'string') return -1
  const len = data.length
  if (len < 4 || len % 4 !== 0) return -1
  let pad = 0
  if (data.charCodeAt(len - 1) === 61) pad = data.charCodeAt(len - 2) === 61 ? 2 : 1
  const bodyEnd = len - pad
  for (let i = 0; i < bodyEnd; i++) {
    const code = data.charCodeAt(i)
    if (code >= 128 || SEXTET[code] > 63) return -1
  }
  if (pad === 1 && (SEXTET[data.charCodeAt(len - 2)] & 0b11) !== 0) return -1
  if (pad === 2 && (SEXTET[data.charCodeAt(len - 3)] & 0b1111) !== 0) return -1
  return (len / 4) * 3 - pad
}
