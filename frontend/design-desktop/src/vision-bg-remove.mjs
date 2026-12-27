// Pure-local, host-owned on-device macOS Vision background removal
// (VNGenerateForegroundInstanceMaskRequest on macOS 14+ / Darwin 23+).
// Zero cloud calls; binary path and budgets are owned strictly by the host.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { canonicalBase64DecodedLength } from './canonical-base64.mjs'

export const TRUSTED_SWIFT_PATH = '/usr/bin/swift'
export const MIN_DARWIN_MAJOR_MACOS_14 = 23
export const MAX_VISION_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_VISION_IMAGE_PIXELS = 36_000_000
export const MAX_VISION_SIDE = 8192
export const DEFAULT_VISION_TIMEOUT_MS = 30_000
export const MIN_VISION_TIMEOUT_MS = 1_000
export const MAX_VISION_TIMEOUT_MS = 60_000

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const JPEG_SIGNATURE = Buffer.from([255, 216, 255])

const fail = (code, message) => Object.assign(new Error(message), { code })

const SWIFT_VISION_SCRIPT = String.raw`
import Foundation
import Vision
import CoreImage
import CoreVideo
import ImageIO
import UniformTypeIdentifiers

guard CommandLine.arguments.count == 4 else {
    exit(2)
}
let inUrl = URL(fileURLWithPath: CommandLine.arguments[1])
let outUrl = URL(fileURLWithPath: CommandLine.arguments[2])
let mode = CommandLine.arguments[3]
guard mode == "people" || mode == "object" else {
    exit(11)
}

guard let ciInput = CIImage(contentsOf: inUrl, options: [.applyOrientationProperty: true]) else {
    exit(3)
}
let extent = ciInput.extent
let width = Int(extent.width.rounded())
let height = Int(extent.height.rounded())
guard width > 0, height > 0, width <= 8192, height <= 8192, width * height <= 36_000_000 else {
    exit(4)
}

func writePng(_ output: CIImage) -> Never {
    let colorSpace = ciInput.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!
    let context = CIContext(options: [.workingColorSpace: colorSpace, .outputColorSpace: colorSpace])
    guard let cgImage = context.createCGImage(
        output,
        from: extent,
        format: .RGBA8,
        colorSpace: colorSpace
    ) else {
        exit(6)
    }
    guard let dest = CGImageDestinationCreateWithURL(
        outUrl as CFURL,
        UTType.png.identifier as CFString,
        1,
        nil
    ) else {
        exit(7)
    }
    CGImageDestinationAddImage(dest, cgImage, nil)
    guard CGImageDestinationFinalize(dest) else {
        exit(8)
    }
    exit(0)
}

if #available(macOS 14.0, *) {
    let handler = VNImageRequestHandler(ciImage: ciInput, options: [:])
    do {
        if mode == "people" {
            let request = VNGeneratePersonSegmentationRequest()
            request.qualityLevel = .accurate
            request.outputPixelFormat = kCVPixelFormatType_OneComponent8
            try handler.perform([request])
            guard let observation = request.results?.first else {
                exit(5)
            }
            let rawMask = CIImage(cvPixelBuffer: observation.pixelBuffer)
            let maskExtent = rawMask.extent
            guard maskExtent.width > 0, maskExtent.height > 0 else {
                exit(9)
            }
            let scaleX = extent.width / maskExtent.width
            let scaleY = extent.height / maskExtent.height
            let maskImage = rawMask
                .transformed(by: CGAffineTransform(translationX: -maskExtent.origin.x, y: -maskExtent.origin.y))
                .transformed(by: CGAffineTransform(scaleX: scaleX, y: scaleY))
                .transformed(by: CGAffineTransform(translationX: extent.origin.x, y: extent.origin.y))
                .cropped(to: extent)
            let background = CIImage(color: .clear).cropped(to: extent)
            guard let filter = CIFilter(name: "CIBlendWithMask") else {
                exit(9)
            }
            filter.setValue(ciInput, forKey: kCIInputImageKey)
            filter.setValue(background, forKey: kCIInputBackgroundImageKey)
            filter.setValue(maskImage, forKey: kCIInputMaskImageKey)
            guard let output = filter.outputImage else {
                exit(9)
            }
            writePng(output.cropped(to: extent))
        } else {
            let request = VNGenerateForegroundInstanceMaskRequest()
            try handler.perform([request])
            guard let observation = request.results?.first, !observation.allInstances.isEmpty else {
                exit(5)
            }
            let maskedBuffer = try observation.generateMaskedImage(
                ofInstances: observation.allInstances,
                from: handler,
                croppedToInstancesExtent: false
            )
            writePng(CIImage(cvPixelBuffer: maskedBuffer))
        }
    } catch {
        exit(9)
    }
} else {
    exit(10)
}
`

export function parseDarwinMajor(release) {
  if (typeof release !== 'string') return 0
  const match = /^(\d+)\./.exec(release.trim())
  return match ? Number(match[1]) : 0
}

export function probeLocalVisionAvailability({
  platform = process.platform,
  release = os.release(),
  swiftPath = TRUSTED_SWIFT_PATH,
  existsSyncImpl = existsSync,
} = {}) {
  if (platform !== 'darwin') {
    return {
      available: false,
      code: 'LOCAL_VISION_UNAVAILABLE',
      reason: '本机离线抠图仅支持 macOS 14 及以上系统。',
    }
  }
  const darwinMajor = parseDarwinMajor(release)
  if (darwinMajor < MIN_DARWIN_MAJOR_MACOS_14) {
    return {
      available: false,
      code: 'LOCAL_VISION_UNAVAILABLE',
      reason: '本机离线抠图需要 macOS 14 (Sonoma) 或更高版本。',
    }
  }
  if (typeof swiftPath !== 'string' || !swiftPath || !existsSyncImpl(swiftPath)) {
    return {
      available: false,
      code: 'LOCAL_VISION_UNAVAILABLE',
      reason: '当前 macOS 缺少本机 Vision 运行时组件。',
    }
  }
  return { available: true, engine: 'macos-vision' }
}

function parsePngHeader(bytes) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw fail('DESIGN_AI_INVALID', 'PNG 图片内容无效。')
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  const colorType = bytes[25]
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_VISION_SIDE ||
    height > MAX_VISION_SIDE ||
    width * height > MAX_VISION_IMAGE_PIXELS
  ) {
    throw fail('DESIGN_AI_INVALID', '图片尺寸超出本机离线抠图限制（最大 8192px 且不超过 36MP）。')
  }
  return { width, height, colorType }
}

function parseJpegHeader(bytes) {
  if (bytes.length < 4 || !bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) {
    throw fail('DESIGN_AI_INVALID', 'JPEG 图片内容无效。')
  }
  let offset = 2
  while (offset + 4 <= bytes.length) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) break
    const marker = bytes[offset++]
    if (marker === 0xd9 || marker === 0xda) break
    if (marker >= 0xd0 && marker <= 0xd8) continue
    if (offset + 2 > bytes.length) break
    const segmentLen = bytes.readUInt16BE(offset)
    if (segmentLen < 2 || offset + segmentLen > bytes.length) break
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof && segmentLen >= 7) {
      const height = bytes.readUInt16BE(offset + 3)
      const width = bytes.readUInt16BE(offset + 5)
      if (
        width < 1 ||
        height < 1 ||
        width > MAX_VISION_SIDE ||
        height > MAX_VISION_SIDE ||
        width * height > MAX_VISION_IMAGE_PIXELS
      ) {
        throw fail('DESIGN_AI_INVALID', '图片尺寸超出本机离线抠图限制（最大 8192px 且不超过 36MP）。')
      }
      return { width, height }
    }
    offset += segmentLen
  }
  throw fail('DESIGN_AI_INVALID', 'JPEG 图片内容无效或缺少帧头。')
}

function parseWebpHeader(bytes) {
  if (
    bytes.length < 30 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw fail('DESIGN_AI_INVALID', 'WebP 图片内容无效。')
  }
  const chunk = bytes.toString('ascii', 12, 16)
  let width = null
  let height = null
  if (chunk === 'VP8X') {
    width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16)
    height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16)
  } else if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24]
    width = 1 + (((b1 & 0x3f) << 8) | b0)
    height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
  } else if (
    chunk === 'VP8 ' &&
    bytes.length >= 30 &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  ) {
    width = bytes.readUInt16LE(26) & 0x3fff
    height = bytes.readUInt16LE(28) & 0x3fff
  }
  if (width === null || height === null) {
    throw fail('DESIGN_AI_INVALID', 'WebP 图片内容无效。')
  }
  if (width < 1 || height < 1 || width > MAX_VISION_SIDE || height > MAX_VISION_SIDE || width * height > MAX_VISION_IMAGE_PIXELS) {
    throw fail('DESIGN_AI_INVALID', '图片尺寸超出本机离线抠图限制（最大 8192px 且不超过 36MP）。')
  }
  return { width, height }
}

function parseHeicHeader(bytes) {
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw fail('DESIGN_AI_INVALID', 'HEIC 图片内容无效。')
  }
  const brand = bytes.toString('ascii', 8, 12)
  const known = new Set(['heic', 'heix', 'hevc', 'hevx', 'heif', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'])
  if (!known.has(brand)) {
    throw fail('DESIGN_AI_INVALID', 'HEIC 图片内容无效。')
  }
  return { width: null, height: null }
}

export function validateVisionInputImage(dataUrl) {
  if (typeof dataUrl !== 'string') {
    throw fail('DESIGN_AI_INVALID', '请选择已嵌入文档的 PNG、JPEG、WebP 或 HEIC 原图。')
  }
  const match = /^data:image\/(png|jpeg|webp|heic|heif);base64,(.*)$/.exec(dataUrl)
  if (!match) {
    throw fail('DESIGN_AI_INVALID', '请选择已嵌入文档的 PNG、JPEG、WebP 或 HEIC 原图。')
  }
  const format = match[1] === 'heif' ? 'heic' : match[1]
  const encoded = match[2]
  const decodedLength = encoded.length > Math.ceil(MAX_VISION_IMAGE_BYTES / 3) * 4 || !encoded.length
    ? -1 : canonicalBase64DecodedLength(encoded)
  if (decodedLength < 0 || decodedLength > MAX_VISION_IMAGE_BYTES) {
    throw fail('DESIGN_AI_INVALID', '图片编码无效或超过 20 MiB 上限。')
  }
  const bytes = Buffer.from(encoded, 'base64')
  const header = format === 'png'
    ? parsePngHeader(bytes)
    : format === 'jpeg'
      ? parseJpegHeader(bytes)
      : format === 'webp'
        ? parseWebpHeader(bytes)
        : parseHeicHeader(bytes)
  return { format, bytes, width: header.width, height: header.height }
}

function clampTimeout(timeoutMs) {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) return DEFAULT_VISION_TIMEOUT_MS
  return Math.max(MIN_VISION_TIMEOUT_MS, Math.min(MAX_VISION_TIMEOUT_MS, Math.floor(timeoutMs)))
}

function mapExitCode(code) {
  switch (code) {
    case 3:
    case 4:
      return fail('DESIGN_AI_INVALID', '图片无法在本机解码或尺寸超出限制。')
    case 5:
      return fail('LOCAL_VISION_NO_FOREGROUND', '未在图片中识别出可分离的前景主体。')
    case 10:
      return fail('LOCAL_VISION_UNAVAILABLE', '本机离线抠图需要 macOS 14 (Sonoma) 或更高版本。')
    case 11:
      return fail('DESIGN_AI_INVALID', '不支持的背景移除模式。')
    default:
      return fail('LOCAL_VISION_FAILED', '本机 Vision 抠图执行失败，原图未改动。')
  }
}

export async function removeBackgroundWithLocalVision(
  dataUrl,
  {
    signal,
    mode = 'object',
    timeoutMs = DEFAULT_VISION_TIMEOUT_MS,
    platform = process.platform,
    release = os.release(),
    swiftPath = TRUSTED_SWIFT_PATH,
    existsSyncImpl = existsSync,
    spawnImpl = spawn,
    tmpRoot = os.tmpdir(),
  } = {},
) {
  const probe = probeLocalVisionAvailability({ platform, release, swiftPath, existsSyncImpl })
  if (!probe.available) {
    throw fail('LOCAL_VISION_UNAVAILABLE', probe.reason)
  }
  if (mode !== 'people' && mode !== 'object') {
    throw fail('DESIGN_AI_INVALID', '不支持的背景移除模式。')
  }
  const input = validateVisionInputImage(dataUrl)
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  const effectiveTimeoutMs = clampTimeout(timeoutMs)
  const tmpDir = await mkdtemp(path.join(tmpRoot, 'fo-vision-bg-'))
  try {
    const ext = input.format === 'png' ? 'png' : input.format === 'jpeg' ? 'jpg' : input.format === 'webp' ? 'webp' : 'heic'
    const inPath = path.join(tmpDir, `input.${ext}`)
    const outPath = path.join(tmpDir, 'output.png')
    const scriptPath = path.join(tmpDir, 'mask.swift')
    await Promise.all([
      writeFile(inPath, input.bytes, { mode: 0o600 }),
      writeFile(scriptPath, SWIFT_VISION_SCRIPT, { encoding: 'utf8', mode: 0o600 }),
    ])

    await new Promise((resolve, reject) => {
      let settled = false
      let timedOut = false
      let aborted = false
      let killTimer = null

      const finish = fn => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        if (killTimer) clearTimeout(killTimer)
        if (signal) signal.removeEventListener('abort', onAbort)
        fn()
      }

      const child = spawnImpl(swiftPath, ['-suppress-warnings', scriptPath, inPath, outPath, mode], {
        stdio: ['ignore', 'ignore', 'ignore'],
        env: {
          PATH: '/usr/bin:/bin',
          HOME: process.env.HOME || tmpDir,
          TMPDIR: tmpDir,
        },
      })

      const terminateChild = () => {
        try { child.kill('SIGTERM') } catch {}
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
        }, 1_500)
        killTimer.unref?.()
      }

      const onAbort = () => {
        aborted = true
        terminateChild()
      }
      if (signal) {
        if (signal.aborted) {
          onAbort()
        } else {
          signal.addEventListener('abort', onAbort, { once: true })
        }
      }

      const timeoutTimer = setTimeout(() => {
        timedOut = true
        terminateChild()
      }, effectiveTimeoutMs)
      timeoutTimer.unref?.()

      child.on('error', () => {
        finish(() => reject(fail('LOCAL_VISION_UNAVAILABLE', '无法启动本机 macOS Vision 运行时。')))
      })

      child.on('close', code => {
        if (aborted) {
          finish(() => reject(new DOMException('Aborted', 'AbortError')))
          return
        }
        if (timedOut) {
          finish(() => reject(fail('LOCAL_VISION_TIMEOUT', '本机离线抠图超时，请缩小图片分辨率后重试。')))
          return
        }
        if (code !== 0) {
          finish(() => reject(mapExitCode(code)))
          return
        }
        finish(resolve)
      })
    })

    const outBytes = await readFile(outPath).catch(() => null)
    if (!outBytes || outBytes.length === 0 || outBytes.length > MAX_VISION_IMAGE_BYTES) {
      throw fail('LOCAL_VISION_FAILED', '本机 Vision 未输出有效的 PNG 结果。')
    }
    const outHeader = parsePngHeader(outBytes)
    if (outHeader.colorType !== 6 && outHeader.colorType !== 4) {
      throw fail('LOCAL_VISION_FAILED', '本机 Vision 输出的 PNG 缺少透明通道。')
    }
    if (
      input.width &&
      input.height &&
      (outHeader.width !== input.width || outHeader.height !== input.height)
    ) {
      throw fail('LOCAL_VISION_FAILED', '本机 Vision 输出尺寸与原图不一致。')
    }
    return {
      width: outHeader.width,
      height: outHeader.height,
      uri: `data:image/png;base64,${outBytes.toString('base64')}`,
      engine: 'macos-vision',
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}
