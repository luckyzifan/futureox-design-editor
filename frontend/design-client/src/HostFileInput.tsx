import { forwardRef, useEffect, useImperativeHandle, useRef, type ChangeEvent, type InputHTMLAttributes, type MouseEvent } from 'react'
import { desktopBridge, type DesktopPickFilesRequest, type DesktopPickedFile, type DesktopPickFilter, type DesktopResult, type DesktopPickFilesResult } from './desktop'
import { pickedFilesToFiles } from './host-picked-files'

const MIME_EXTENSIONS: Record<string, string[]> = {
  'application/json': ['json'],
  'application/pdf': ['pdf'],
  'application/zip': ['zip'],
  'text/plain': ['txt'],
  'text/markdown': ['md', 'markdown'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/avif': ['avif'],
  'image/gif': ['gif'],
  'image/svg+xml': ['svg'],
  'image/tiff': ['tif', 'tiff'],
  'image/heic': ['heic'],
  'image/heif': ['heif'],
  'font/ttf': ['ttf'],
  'font/otf': ['otf'],
  'font/woff': ['woff'],
  'font/woff2': ['woff2'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/ogg': ['ogg'],
  'audio/flac': ['flac'],
  'audio/aac': ['aac'],
  'audio/mp4': ['m4a'],
  'video/mp4': ['mp4'],
  'video/webm': ['webm'],
  'video/quicktime': ['mov'],
}

const FILE_MIME_BY_EXTENSION: Record<string, string> = {
  json: 'application/json', zip: 'application/zip', txt: 'text/plain', md: 'text/markdown',
  pdf: 'application/pdf', fig: 'application/octet-stream', sketch: 'application/zip', fd: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif',
  svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', m4a: 'audio/mp4',
  ttf: 'font/ttf', otf: 'font/otf', ttc: 'font/collection', otc: 'font/collection', woff: 'font/woff', woff2: 'font/woff2',
}

/** Translate an HTML accept list into bounded host dialog filters. */
export function filtersForAccept(accept?: string): DesktopPickFilter[] {
  if (!accept) return []
  const extensions = new Set<string>()
  for (const raw of accept.split(',')) {
    const token = raw.trim().toLowerCase()
    if (!token) continue
    if (token === '*' || token === '*/*') continue
    if (token.startsWith('.')) {
      const extension = token.slice(1)
      if (/^[a-z0-9][a-z0-9.+_-]{0,31}$/.test(extension)) extensions.add(extension)
      continue
    }
    if (token.includes('/')) {
      if (token === 'image/*') { for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg', 'tif', 'tiff', 'heic', 'heif']) extensions.add(ext); continue }
      if (token === 'audio/*') { for (const ext of ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'mp4', 'm4b', 'oga']) extensions.add(ext); continue }
      if (token === 'video/*') { for (const ext of ['mp4', 'webm', 'mov', 'm4v']) extensions.add(ext); continue }
      for (const ext of MIME_EXTENSIONS[token] ?? []) extensions.add(ext)
      continue
    }
    if (/^[a-z0-9][a-z0-9.+_-]{0,31}$/.test(token)) extensions.add(token)
  }
  if (!extensions.size) return []
  return [{ name: 'Files', extensions: [...extensions].slice(0, 64) }]
}

function mimeForFileName(name: string): string | null {
  const extension = name.toLowerCase().split('.').pop() ?? ''
  return FILE_MIME_BY_EXTENSION[extension] ?? null
}

type HostFileInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'accept' | 'multiple' | 'onChange'> & {
  accept?: string
  multiple?: boolean
  directory?: boolean
  onFiles: (files: File[]) => void | Promise<void>
  onPickError?: (message: string) => void
}

/** Hidden file input backed by the desktop host's bounded `pickFiles` bridge
 * when available. In a browser (or an older preload without `pickFiles`) the
 * native input remains the controlled fallback, preserving web behavior. */
export const HostFileInput = forwardRef<HTMLInputElement, HostFileInputProps>(function HostFileInput(
  { accept, multiple, directory, onFiles, onPickError, disabled, onClick, ...rest },
  ref,
) {
  const input = useRef<HTMLInputElement>(null)
  const picking = useRef(false)
  const mounted = useRef(true)
  useImperativeHandle(ref, () => input.current as HTMLInputElement)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const element = input.current
    if (!element) return
    if (directory) {
      element.setAttribute('webkitdirectory', '')
      element.setAttribute('directory', '')
    } else {
      element.removeAttribute('webkitdirectory')
      element.removeAttribute('directory')
    }
  }, [directory])

  const reportError = (error: unknown) => {
    if (!mounted.current) return
    if (onPickError) onPickError(error instanceof Error ? error.message : String(error))
  }

  const acceptFiles = (files: File[], allowEmpty = false) => {
    if (!mounted.current) return
    if (!files.length && !allowEmpty) return
    try {
      const result = onFiles(files)
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(reportError)
      }
    } catch (error) {
      reportError(error)
    }
  }

  const handleClick = (event: MouseEvent<HTMLInputElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || disabled) return
    const bridge = desktopBridge()
    const filters = filtersForAccept(accept)
    const extensions = new Set(filters.flatMap(filter => filter.extensions))
    const imagesOnly = extensions.size > 0 && [...extensions].every(ext => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'tif', 'tiff', 'heic', 'heif'].includes(ext))
    const fontsOnly = extensions.size > 0 && [...extensions].every(ext => ['ttf', 'otf', 'ttc', 'otc', 'woff', 'woff2'].includes(ext))
    type HostPicker = (request: DesktopPickFilesRequest) => Promise<DesktopResult<DesktopPickFilesResult>>
    let pick: HostPicker | undefined
    if (typeof bridge?.pickFiles === 'function') {
      const pickFiles = bridge.pickFiles
      pick = request => pickFiles(request)
    } else if (!directory && imagesOnly && typeof bridge?.pickImageFiles === 'function') {
      const pickImages = bridge.pickImageFiles
      pick = () => pickImages()
    } else if (!directory && fontsOnly && typeof bridge?.pickFontFiles === 'function') {
      const pickFonts = bridge.pickFontFiles
      pick = () => pickFonts()
    }
    if (!pick) return
    event.preventDefault()
    if (picking.current) return
    picking.current = true
    const request = {
      ...(filters.length ? { filters } : {}),
      ...(multiple ? { multiple: true } : {}),
      ...(directory ? { directory: true } : {}),
    }
    void Promise.resolve()
      .then(() => pick(request))
      .then(result => {
        if (!mounted.current) return
        if (result.status === 'cancelled') return
        if (result.status !== 'ok') { reportError(result.message); return }
        const picked: readonly DesktopPickedFile[] = result.files
        if (!picked.length) return
        const files = pickedFilesToFiles(picked, mimeForFileName)
        for (let index = 0; index < files.length; index++) {
          const relativePath = picked[index].relativePath
          if (relativePath) {
            try { Object.defineProperty(files[index], 'webkitRelativePath', { value: relativePath, configurable: true }) } catch (error) { void error }
          }
          const revealToken = picked[index].revealToken
          if (revealToken) {
            try { Object.defineProperty(files[index], 'revealToken', { value: revealToken, configurable: true }) } catch (error) { void error }
          }
        }
        acceptFiles(files)
      })
      .catch(reportError)
      .finally(() => { picking.current = false })
  }

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.currentTarget.files ?? [])]
    event.currentTarget.value = ''
    acceptFiles(files, true)
  }

  return (
    <input
      {...rest}
      ref={input}
      type="file"
      accept={accept}
      multiple={multiple}
      disabled={disabled}
      onClick={handleClick}
      onChange={handleChange}
    />
  )
})
