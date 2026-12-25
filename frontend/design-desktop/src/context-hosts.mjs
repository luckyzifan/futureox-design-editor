// Registers the local-only Make Kits, local-codebase editor authority, and
// offline attachment transcription hosts without growing main.mjs past budget.
import path from 'node:path'
import { createMakeKitsHost } from './make-kits-host.mjs'
import { createLocalCodebaseHost } from './local-codebase-host.mjs'
import { createAttachmentMediaHost, resolveLocalWhisperConfig } from './attachment-media-host.mjs'

export function registerContextHosts({
  registerMethods,
  showOpenDialog,
  getWindow,
  chooseFolderTitle,
  userDataPath,
  resourcesRoot,
  env,
  platform,
}) {
  const makeKits = createMakeKitsHost({ storePath: () => path.join(userDataPath(), 'design-make-kits.json') })
  registerMethods('make-kits', makeKits, [['list', 'list', true], 'save', 'remove'])
  const localCodebase = createLocalCodebaseHost({
    pickDirectory: () => showOpenDialog(getWindow(), { title: chooseFolderTitle(), properties: ['openDirectory'] }),
  })
  registerMethods('local-codebase', localCodebase, ['open', 'write', 'close'])
  const designAttachments = createAttachmentMediaHost({
    resolveConfig: () => resolveLocalWhisperConfig({ resourcesRoot: resourcesRoot(), env, platform }),
  })
  registerMethods('design-attachments', designAttachments, [['status', 'status', true], ['transcribe-audio', 'transcribeAudio']])
}
