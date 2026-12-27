import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { applyProfileMenuAccelerators } from '../src/menu-shortcut-profiles.mjs'
import {
  applySketchMenuCapabilities,
  attachSketchMenuCapabilities,
  sketchCapabilityForId,
} from '../src/sketch-menu-gating.mjs'
import {
  hasHostPathOrOsError,
  normalizeSafeExternalUrl,
  record,
  resourcePath,
  resultError,
} from '../src/security.mjs'

test('#8183 menu-shortcut-profiles: follow-layout is a no-op, bare single-key decoupled accelerators disable registerAccelerator, and unbound DECOUPLED_COMBOS items bind cleanly', () => {
  // 1. 'follow-layout' leaves menus byte-for-byte unchanged.
  const original = [
    {
      label: 'View',
      submenu: [
        { label: 'Rulers', accelerator: 'Shift+R' },
        { label: 'Pixel Grid', accelerator: "Shift+'" },
      ],
    },
    {
      label: 'Object',
      submenu: [
        { label: 'Create Component', accelerator: 'CmdOrCtrl+Alt+K' },
      ],
    },
  ]
  const snapshot = structuredClone(original)
  applyProfileMenuAccelerators(original, {
    interfaceMode: 'figma',
    shortcutProfile: 'follow-layout',
    platform: 'darwin',
  })
  assert.deepEqual(original, snapshot)

  // 2. Single-letter decoupled accelerators ('P', 'I', etc.) set registerAccelerator: false.
  const sketchTools = [
    {
      label: 'Insert',
      submenu: [
        { label: 'Pen', accelerator: 'V' },
      ],
    },
    {
      label: 'Layer',
      submenu: [
        { label: 'Style', submenu: [{ label: 'Pick Color', accelerator: 'Ctrl+C' }] },
      ],
    },
  ]
  applyProfileMenuAccelerators(sketchTools, {
    interfaceMode: 'sketch',
    shortcutProfile: 'figma-like',
    platform: 'darwin',
  })
  assert.equal(sketchTools[0].submenu[0].accelerator, 'P')
  assert.equal(sketchTools[0].submenu[0].registerAccelerator, false)
  assert.equal(sketchTools[1].submenu[0].submenu[0].accelerator, 'I')
  assert.equal(sketchTools[1].submenu[0].submenu[0].registerAccelerator, false)

  // 3. Unbound items with an explicit DECOUPLED_COMBOS entry receive their profile chord.
  const unbound = [
    {
      label: 'Object',
      submenu: [{ label: 'Remove Auto Layout' }],
    },
  ]
  applyProfileMenuAccelerators(unbound, {
    interfaceMode: 'figma',
    shortcutProfile: 'sketch-like',
    platform: 'darwin',
  })
  assert.equal(unbound[0].submenu[0].accelerator, 'CmdOrCtrl+Alt+L')
  assert.equal(unbound[0].submenu[0].registerAccelerator, false)
})

test('#8183 sketch-menu-gating: clears stale custom IDs, rejects unknown/prototype capability names, and strictly coerces item.enabled to boolean', () => {
  // 1. Unknown and Object.prototype capability names are rejected.
  for (const badId of [
    'sketch-cap:__proto__:1',
    'sketch-cap:toString:1',
    'sketch-cap:constructor:1',
    'sketch-cap:notARealCap:1',
    'sketch-cap::1',
  ]) {
    assert.equal(sketchCapabilityForId(badId), undefined, badId)
  }
  assert.equal(sketchCapabilityForId('sketch-cap:canInsert:1'), 'canInsert')

  // 2. Reusing a custom ID without a Sketch capability clears stale customIdCapabilities entry.
  const reusedId = 'custom-reused-id-8183'
  const firstMenu = [{ label: 'Insert', submenu: [{ id: reusedId, label: 'Rectangle' }] }]
  attachSketchMenuCapabilities(firstMenu)
  const secondMenu = [{ label: 'Help', submenu: [{ id: reusedId, label: 'About Futureox' }] }]
  attachSketchMenuCapabilities(secondMenu)
  // Simulate a cloned Electron MenuItem (new object identity with same custom ID).
  const clonedSecond = [{ label: 'Help', submenu: [{ id: reusedId, label: 'About Futureox', enabled: true }] }]
  applySketchMenuCapabilities(clonedSecond, { canInsert: false }, { active: true })
  assert.equal(clonedSecond[0].submenu[0].enabled, true)

  // 3. Non-boolean falsy active (0, null, '') coerces item.enabled strictly to boolean false.
  for (const falsyActive of [0, null, '']) {
    const menu = [{ label: 'Insert', submenu: [{ id: 'sketch-cap:canInsert:1', label: 'Shape', enabled: true }] }]
    applySketchMenuCapabilities(menu, { canInsert: true }, { active: falsyActive })
    assert.strictEqual(menu[0].submenu[0].enabled, false)
    assert.equal(typeof menu[0].submenu[0].enabled, 'boolean')
  }
})

test('#8183 security: redacts backtick/relative paths, restricts error.code, accepts null-proto records, catches URIError, and canonicalizes URL ports', async t => {
  // 1. Backtick-delimited and relative traversal paths are detected & redacted.
  for (const leaky of [
    'Failed reading `/Users/alice/Documents/secret.fd`',
    'Failed reading `C:\\Users\\alice\\secret.fd`',
    'Cannot open ../../Users/alice/secret.fd',
    'Cannot open ..\\secret.fd',
    'Cannot open ./private/design.fd',
  ]) {
    assert.equal(hasHostPathOrOsError(leaky), true, leaky)
    const err = resultError({ code: 'LARGE_DOCUMENT_ERROR', message: leaky }, 'en')
    assert.equal(err.message.includes('secret.fd'), false, leaky)
    assert.equal(err.message.includes('design.fd'), false, leaky)
  }

  // 2. Arbitrary / path-leaking error.code is sanitized instead of echoed verbatim.
  for (const badCode of [
    'RAW_LEAK_/Users/alice/secret.fd',
    'lower_case_code',
    'has spaces',
    'TOO_LONG_' + 'A'.repeat(70),
    '__proto__',
  ]) {
    const err = resultError({ code: badCode }, 'en')
    assert.equal(err.code, 'INVALID_REQUEST', badCode)
  }
  assert.equal(resultError({ code: 'LARGE_DOCUMENT_ERROR' }, 'en').code, 'LARGE_DOCUMENT_ERROR')

  // 3. record() accepts null-prototype dictionaries.
  const dict = Object.create(null)
  dict.handle = 'doc-1'
  assert.equal(record(dict, ['handle']).handle, 'doc-1')

  // 4. resourcePath throws structured Error (not raw URIError) on malformed percent-encoding.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fx-sec-8183-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(
    () => resourcePath(dir, 'design-app://app/%E0%A4%A'),
    error => !(error instanceof URIError) && /Invalid resource path/.test(error.message),
  )

  // 5. normalizeSafeExternalUrl canonicalizes numeric ports (stripping leading zeros and default 80/443).
  assert.equal(normalizeSafeExternalUrl('https://example.com:00443/docs'), 'https://example.com/docs')
  assert.equal(normalizeSafeExternalUrl('http://example.com:00080/docs'), 'http://example.com/docs')
  assert.equal(normalizeSafeExternalUrl('https://example.com:08080/docs'), 'https://example.com:8080/docs')
  assert.equal(normalizeSafeExternalUrl('https://example.com:0/docs'), undefined)
  assert.equal(normalizeSafeExternalUrl('https://example.com:00000/docs'), undefined)
  assert.equal(normalizeSafeExternalUrl('https://example.com:65536/docs'), undefined)
  assert.equal(normalizeSafeExternalUrl('https://example.com:00443/🎨'), 'https://example.com/🎨')
})
