import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDesignAiHost,
  MAX_GENERATE_VARIANTS,
  MAX_IMAGE_BYTES,
  MAX_TOTAL_IMAGE_BYTES,
  normalizeSeedreamResult,
} from '../src/design-ai.mjs'

function fakePngBase64(width, height, extraBytes = 0) {
  const buf = Buffer.alloc(33 + extraBytes)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf.toString('base64')
}

test('normalizeSeedreamResult supports 1..=4 variants in generate mode and preserves single-image compatibility', () => {
  assert.equal(MAX_GENERATE_VARIANTS, 4)
  const b1 = fakePngBase64(120, 80)
  const b2 = fakePngBase64(160, 90)
  const b3 = fakePngBase64(100, 100)

  const single = normalizeSeedreamResult({ data: [{ size: '120x80', b64_json: b1 }] }, false, 1)
  assert.equal(single.width, 120)
  assert.equal(single.height, 80)
  assert.equal(single.layers.length, 1)
  assert.equal(single.layers[0].name, '底图')
  assert.equal(single.variants.length, 1)

  const multi = normalizeSeedreamResult(
    {
      data: [
        { size: '120x80', b64_json: b1 },
        { size: '160x90', b64_json: b2, name: '海报变体 B' },
        { size: '100x100', b64_json: b3 },
      ],
    },
    false,
    4,
  )
  assert.equal(multi.variants.length, 3)
  assert.equal(multi.width, 120)
  assert.equal(multi.layers[0].name, '方案 1')
  assert.equal(multi.variants[1].width, 160)
  assert.equal(multi.variants[1].layers[0].name, '海报变体 B')
  assert.equal(multi.variants[2].height, 100)
  assert.equal(multi.variants[2].layers[0].name, '方案 3')
})

test('normalizeSeedreamResult fails closed on invalid count, excess variants, and cumulative byte budget overflow', () => {
  const png = fakePngBase64(64, 64)
  assert.throws(() => normalizeSeedreamResult({ data: [{ size: '64x64', b64_json: png }] }, false, 0), { code: 'DESIGN_AI_INVALID' })
  assert.throws(() => normalizeSeedreamResult({ data: [{ size: '64x64', b64_json: png }] }, false, 5), { code: 'DESIGN_AI_INVALID' })
  assert.throws(() => normalizeSeedreamResult({ data: [{ size: '64x64', b64_json: png }] }, false, 1.5), { code: 'DESIGN_AI_INVALID' })
  assert.throws(() => normalizeSeedreamResult({ data: [{ size: '64x64', b64_json: png }] }, true, 2), { code: 'DESIGN_AI_INVALID' })

  // Provider returning more images than requested fails closed.
  assert.throws(
    () => normalizeSeedreamResult({ data: [{ size: '64x64', b64_json: png }, { size: '64x64', b64_json: png }] }, false, 1),
    { code: 'DESIGN_AI_INVALID' },
  )

  // Three 24 MiB PNGs each satisfy the 30 MiB per-image limit, but together exceed 64 MiB total budget.
  const large = fakePngBase64(64, 64, 24 * 1024 * 1024)
  assert.ok(Buffer.from(large, 'base64').length < MAX_IMAGE_BYTES)
  assert.ok(Buffer.from(large, 'base64').length * 3 > MAX_TOTAL_IMAGE_BYTES)
  assert.throws(
    () =>
      normalizeSeedreamResult(
        {
          data: [
            { size: '64x64', b64_json: large },
            { size: '64x64', b64_json: large },
            { size: '64x64', b64_json: large },
          ],
        },
        false,
        3,
      ),
    { code: 'DESIGN_AI_INVALID' },
  )
})

test('createDesignAiHost sends sequential multi-image request only for count 2..=4 and rejects invalid counts without network call', async () => {
  const requests = []
  const host = createDesignAiHost({
    env: { ARK_API_KEY: 'test-ark-key' },
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(init.body)
      requests.push(parsed)
      const count = parsed.sequential_image_generation_options?.max_images ?? 1
      const data = Array.from({ length: count }, () => ({ size: '80x60', b64_json: fakePngBase64(80, 60) }))
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })
  assert.equal(host.status().maxVariants, 4)

  // Invalid counts fail closed with zero network calls.
  for (const badCount of [0, -1, 5, 1.5, '2']) {
    const res = await host.run({
      requestId: 'req-bad-count',
      mode: 'generate',
      model: 'pro',
      prompt: 'coffee poster',
      size: '2K',
      count: badCount,
    })
    assert.equal(res.status, 'error')
    assert.equal(res.code, 'DESIGN_AI_INVALID')
  }
  const badDecomposeCount = await host.run({
    requestId: 'req-bad-decomp',
    mode: 'decompose',
    model: 'pro',
    prompt: '',
    size: '2K',
    count: 2,
    image: `data:image/png;base64,${fakePngBase64(40, 40)}`,
  })
  assert.equal(badDecomposeCount.status, 'error')
  assert.equal(badDecomposeCount.code, 'DESIGN_AI_INVALID')
  assert.equal(requests.length, 0)

  // Count = 1 omits sequential_image_generation options.
  const single = await host.run({
    requestId: 'req-single',
    mode: 'generate',
    model: 'pro',
    prompt: 'coffee poster',
    size: '2K',
  })
  assert.equal(single.status, 'ok')
  assert.equal(single.result.variants.length, 1)
  assert.equal(requests[0].sequential_image_generation, undefined)

  // Count = 4 forwards sequential_image_generation_options.max_images = 4 and returns 4 validated variants.
  const batch = await host.run({
    requestId: 'req-batch-4',
    mode: 'generate',
    model: 'flash',
    prompt: 'coffee poster set',
    size: '1.5K',
    count: 4,
  })
  assert.equal(batch.status, 'ok')
  assert.equal(batch.result.variants.length, 4)
  assert.equal(requests[1].sequential_image_generation, 'auto')
  assert.deepEqual(requests[1].sequential_image_generation_options, { max_images: 4 })
})

test('createDesignAiHost fails closed with structured unsupported_feature diagnostics for video reference and object-select inpaint', async () => {
  let fetched = 0
  const host = createDesignAiHost({
    env: {},
    fetchImpl: async () => {
      fetched += 1
      throw new Error('must not call network')
    },
  })

  const videoPayload = await host.run({
    requestId: 'req-video',
    mode: 'generate',
    model: 'pro',
    prompt: 'match video motion',
    size: '2K',
    image: 'data:video/mp4;base64,AAAA',
  })
  assert.deepEqual(
    { status: videoPayload.status, code: videoPayload.code, feature: videoPayload.feature },
    { status: 'error', code: 'unsupported_feature', feature: 'ai_video_reference' },
  )

  const inpaintMode = await host.run({
    requestId: 'req-inpaint',
    mode: 'object_edit',
    model: 'pro',
    prompt: 'replace mug',
    size: '2K',
  })
  assert.deepEqual(
    { status: inpaintMode.status, code: inpaintMode.code, feature: inpaintMode.feature },
    { status: 'error', code: 'unsupported_feature', feature: 'ai_object_select_inpaint' },
  )

  const maskPayload = await host.run({
    requestId: 'req-mask',
    mode: 'generate',
    model: 'pro',
    prompt: 'replace mug',
    size: '2K',
    mask: 'data:image/png;base64,AAAA',
  })
  assert.deepEqual(
    { status: maskPayload.status, code: maskPayload.code, feature: maskPayload.feature },
    { status: 'error', code: 'unsupported_feature', feature: 'ai_object_select_inpaint' },
  )

  // Unknown caller-supplied override keys fail closed (host owns budgets/endpoints).
  const unknownField = await host.run({
    requestId: 'req-override',
    mode: 'generate',
    model: 'pro',
    prompt: 'poster',
    size: '2K',
    maxVariants: 99,
  })
  assert.equal(unknownField.status, 'error')
  assert.equal(unknownField.code, 'DESIGN_AI_INVALID')
  assert.equal(fetched, 0)
})
