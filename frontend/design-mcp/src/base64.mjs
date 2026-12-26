// Check canonical, non-empty padded Base64 and unused bits before allocating
// a decoded buffer. Return -1 for invalid input.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function base64ByteLength(value) {
  if (typeof value !== 'string' || !value.length || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return -1
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  if (padding && (alphabet.indexOf(value.at(-1 - padding)) & (padding === 2 ? 15 : 3))) return -1
  return value.length / 4 * 3 - padding
}
