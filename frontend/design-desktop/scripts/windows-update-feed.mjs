// Auto-update scaffolding for the Windows build. This module only writes feed
// metadata next to a release artifact: enabling updates requires an explicit
// host flag and an HTTPS feed, and the emitted configuration is disabled by
// default so an installed app makes no outbound update request unless someone
// turned it on. The runtime consumer is a separate, host-owned concern.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const UPDATE_PRODUCT = 'futureox-design'
export const UPDATE_CHANNEL = 'stable'

function sha256File(file) {
  const hash = createHash('sha256')
  return new Promise((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export function updateFeedRecord({ version, archive, baseUrl, enabled, channel = UPDATE_CHANNEL, sha256, size }) {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('A release version such as 0.1.0 is required')
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(channel)) throw new Error('Unsupported update channel')
  if (!existsSync(archive) || !statSync(archive).isFile()) throw new Error('The release ZIP to describe is missing')
  let url = null
  if (baseUrl !== undefined) {
    let parsed
    try {
      parsed = new URL(baseUrl)
    } catch {
      throw new Error('The update feed base URL is not a URL')
    }
    if (enabled && parsed.protocol !== 'https:') throw new Error('An enabled update feed requires HTTPS')
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('The update feed base URL must be http(s)')
    url = `${baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(path.basename(archive))}`
  }
  if (enabled && !url) throw new Error('Enabling updates requires an explicit feed base URL')
  return {
    schema: 1,
    product: UPDATE_PRODUCT,
    channel,
    enabled: enabled === true,
    feedUrl: enabled === true ? url : null,
    releases: [{
      version,
      file: path.basename(archive),
      size: size ?? statSync(archive).size,
      sha256,
      url,
    }],
  }
}

/** Write update-feed.json and the disabled runtime configuration beside it. */
export async function writeUpdateFeed({ archive, version, outDir, baseUrl, enabled = false, channel = UPDATE_CHANNEL }) {
  if (!existsSync(archive)) throw new Error('The release ZIP to describe is missing')
  const feed = updateFeedRecord({
    version,
    archive,
    baseUrl,
    enabled,
    channel,
    sha256: await sha256File(archive),
    size: statSync(archive).size,
  })
  await mkdir(outDir, { recursive: true })
  const feedPath = path.join(outDir, 'update-feed.json')
  await writeFile(feedPath, `${JSON.stringify(feed, null, 2)}\n`)
  // The packaged runtime reads this file; `enabled: false` is the shipped value.
  const configPath = path.join(outDir, 'update-config.json')
  await writeFile(configPath, `${JSON.stringify({
    schema: 1,
    enabled: false,
    feedUrl: null,
    channel,
    reason: 'updates ship disabled until a host operator opts in',
  }, null, 2)}\n`)
  return { feedPath, configPath, feed }
}

export function parseUpdateArgs(argv) {
  const options = {}
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match) options[match[1]] = match[2] ?? true
  }
  return options
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const args = parseUpdateArgs(process.argv.slice(2))
  try {
    const result = await writeUpdateFeed({
      archive: args.zip,
      version: args.version,
      outDir: args['out-dir'],
      enabled: args.enable === true,
      ...(args['base-url'] ? { baseUrl: args['base-url'] } : {}),
      ...(args.channel ? { channel: args.channel } : {}),
    })
    console.log(JSON.stringify({ feed: result.feedPath, enabled: result.feed.enabled, sha256: result.feed.releases[0].sha256 }, null, 2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}