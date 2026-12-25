import { referenceHash } from '../../automation/context'

// Original Paddy 1.0.7 at 6d2d3371bef49fa3cbfccc90bb60c6711320b899.
// Its applySpacing accesses the local 'document' variable in layers.js,
// but unlike applyPadding it does not initialize it from the command context.
const PADDY_FILES: Readonly<Record<string, string>> = Object.freeze({
  'main.js': '24453f7add7b325b859d434bf5b073abc5010e1cee1448def1cfbd50dbcd0bc2',
  'utils.js': '15f88a533026abf6eccb29315a041122896d7985abc2f6e854f1aa0e42eb8843',
  'padding.js': 'a3076c177bb6bbeb55b2661c2281435f119f364a1d6d5a2c127c1491996310c7',
  'spacing.js': '1cd352dd1dd447ba5508a953d9217a2780ce43017b43c837c5e92d116e206e7c',
  'layers.js': '21a7f20a1d88d95f0d08f68dd343e180d69784aa2d4f223c2b3436fb1869ffc8',
  'symbols.js': '6dbb57bf2bb75291c8cf6de85fc6a1ed70a1367220bc94ef3355d91a55caa5a5',
  'async.js': '0cb2da17b976ab42b7f71fa57f1097a6645b5610cb14d06e50e2cb209fa3d14f',
  'autoLayoutLookup.js': 'd9370c7762eb44431ce9af46e7b3273d13bda4f76b811ee4a2ae2c34a78e3beb',
})
const SPACING_ENTRY = 'function applySpacing(context) {\n  var layers = context.selection'
/**
 * In-memory correction of the known original source only. It initializes
 * the same local facade the plugin's existing padding command already uses.
 * No implicit onSetUp dispatch, external capability, or user prompt changes.
 */
export function adaptOriginalPaddySpacing(
  manifestRaw: unknown, scriptFiles: ReadonlyMap<string, string>,
): Map<string, string> | null {
  if (!manifestRaw || typeof manifestRaw !== 'object' || Array.isArray(manifestRaw)) return null
  const manifest = manifestRaw as Record<string, unknown>
  if (manifest.identifier !== 'com.davidwilliames.sketch-plugin.paddy' || manifest.version !== '1.0.7' ||
      !Array.isArray(manifest.commands)) return null
  if (!manifest.commands.some(command => command && typeof command === 'object' &&
    command.identifier === 'applySpacing' && command.script === 'main.js' &&
    command.handler === 'applySpacing' && command.handlers === undefined)) return null
  for (const [path, digest] of Object.entries(PADDY_FILES)) {
    const source = scriptFiles.get(path)
    if (!source || source.length > 64 * 1024 || referenceHash(source) !== digest) return null
  }
  const source = scriptFiles.get('main.js')!
  if (!source.includes(SPACING_ENTRY)) return null
  const next = new Map(scriptFiles)
  next.set('main.js', source.replace(SPACING_ENTRY,
    'function applySpacing(context) {\n  document = context.document\n  var layers = context.selection'))
  return next
}
