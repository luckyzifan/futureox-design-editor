import test from 'node:test'
import assert from 'node:assert/strict'
import {
  hasHostPathOrOsError,
  isSafeSubresourceDataUrl,
  normalizeSafeExternalUrl,
  resultError,
} from '../src/security.mjs'

test('#8077 isSafeSubresourceDataUrl enforces strict image/font resourceType allowlist', () => {
  const svgXss = 'data:image/svg+xml,<svg onload=alert(1)>'
  for (const type of ['script', 'object', undefined, 'mainFrame', 'subFrame', 'font', 'xhr', 'stylesheet']) {
    assert.equal(isSafeSubresourceDataUrl(svgXss, type), false, `expected reject for ${String(type)}`)
  }
  assert.equal(isSafeSubresourceDataUrl(svgXss, 'image'), true)
  assert.equal(isSafeSubresourceDataUrl('data:image/png;base64,AAAA', 'image'), true)
  assert.equal(isSafeSubresourceDataUrl('data:image/png;base64,AAAA', 'script'), false)
  assert.equal(isSafeSubresourceDataUrl('data:image/png;base64,AAAA', undefined), false)

  assert.equal(isSafeSubresourceDataUrl('data:font/woff2;base64,AAAA', 'font'), true)
  assert.equal(isSafeSubresourceDataUrl('data:font/woff2;base64,AAAA', 'image'), false)
  assert.equal(isSafeSubresourceDataUrl('data:font/woff2;base64,AAAA', 'script'), false)
  assert.equal(isSafeSubresourceDataUrl('data:font/woff2;base64,AAAA', undefined), false)
  assert.equal(isSafeSubresourceDataUrl('data:text/html,<script>alert(1)</script>', 'image'), false)
})

test('#8077 normalizeSafeExternalUrl rejects lone UTF-16 surrogates and percent-encoded control/BiDi chars', () => {
  for (const bad of [
    'https://example.com/\uD800',
    'https://example.com/\uDC00',
    'mailto:user@example.com?subject=\uD800',
    'https://example.com/a%00b',
    'https://example.com/a%0db',
    'https://example.com/a%0ab',
    'https://example.com/a%1fb',
    'https://example.com/a%7fb',
    'https://example.com/%e2%80%ae',
    'https://example.com/%ed%a0%80',
  ]) {
    assert.equal(normalizeSafeExternalUrl(bad), undefined, bad)
  }
  assert.equal(normalizeSafeExternalUrl('https://example.com/a%20b/%E8%AE%BE%E8%AE%A1'), 'https://example.com/a%20b/%E8%AE%BE%E8%AE%A1')
  assert.equal(normalizeSafeExternalUrl('https://example.com/🎨'), 'https://example.com/🎨')
})

test('#8077 hasHostPathOrOsError redacts ~/ home paths and resultError handles regional English locales', () => {
  assert.equal(hasHostPathOrOsError('Failed to open ~/Documents/secret.fd'), true)
  assert.equal(hasHostPathOrOsError('~/secret.fd'), true)
  assert.equal(hasHostPathOrOsError('Error [~\\private\\doc.fd]'), true)
  assert.equal(hasHostPathOrOsError('~100px width'), false)

  assert.equal(
    resultError({ code: 'LARGE_DOCUMENT_ERROR', message: 'Cannot read ~/private/design.fd' }, 'en-US').message,
    'Large document operation failed. The original file was not changed.',
  )
  assert.equal(
    resultError({ code: 'NOT_FOUND' }, 'en-US').message,
    'The selected file could not be found. The current canvas has been preserved.',
  )
  assert.equal(
    resultError({ code: 'NOT_FOUND' }, 'en_GB').message,
    'The selected file could not be found. The current canvas has been preserved.',
  )
  assert.equal(
    resultError({ code: 'NOT_FOUND' }, 'zh-CN').message,
    '找不到所选文件，当前画布已保留。',
  )
})
