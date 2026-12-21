import { PluginApiError } from './errors'
import { finite, record, shortText } from './value-guards'

const maxDate = 8_640_000_000_000_000
const fields = {
  year: ['numeric', '2-digit'],
  month: ['numeric', '2-digit', 'long', 'short', 'narrow'],
  day: ['numeric', '2-digit'],
  hour: ['numeric', '2-digit'],
  minute: ['numeric', '2-digit'],
  second: ['numeric', '2-digit'],
} as const

/** Local, bounded formatting for legacy Sketch date suppliers. No ambient host time zone is read. */
export function createSketchDateFormat(defaultLocale: string) {
  const formats = new Map<string, Intl.DateTimeFormat>()
  let calls = 0
  return (body: Record<string, unknown>) => {
    if (++calls > 8192) throw new PluginApiError('plugin_limit', 'Sketch date formatting limit reached')
    const kind = body.kind
    if (kind !== 'date' && kind !== 'time') throw new PluginApiError('invalid_value', 'Unknown Sketch date format')
    const offset = finite(body.offset, 'date offset minutes', -1440, 1440)
    const epoch = finite(body.epoch, 'epoch milliseconds', -maxDate, maxDate) - offset * 60000
    finite(epoch, 'local epoch milliseconds', -maxDate, maxDate)
    const locale = shortText(body.locale ?? defaultLocale, 'date locale', 64)
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale))
      throw new PluginApiError('invalid_value', 'Invalid Sketch date locale')
    const supplied = record(body.options, 'date format options')
    const format: Intl.DateTimeFormatOptions = { timeZone: 'UTC' }
    for (const key of Object.keys(supplied).sort()) {
      const value = supplied[key]
      if (key === 'hour12' && kind === 'time' && typeof value === 'boolean') {
        format.hour12 = value
      } else if (Object.hasOwn(fields, key)) {
        const field = key as keyof typeof fields
        if ((kind === 'date') !== ['year', 'month', 'day'].includes(field)
            || typeof value !== 'string' || !(fields[field] as readonly string[]).includes(value))
          throw new PluginApiError('invalid_value', 'Invalid Sketch date format field')
        Object.assign(format, { [field]: value })
      } else {
        throw new PluginApiError('invalid_value', 'Unsupported Sketch date format field')
      }
    }
    if (kind === 'date' && !format.year && !format.month && !format.day)
      Object.assign(format, { year: 'numeric', month: 'numeric', day: 'numeric' })
    if (kind === 'time' && !format.hour && !format.minute && !format.second)
      Object.assign(format, { hour: 'numeric', minute: 'numeric', second: 'numeric' })
    const key = JSON.stringify([locale, format])
    let formatter = formats.get(key)
    if (!formatter) {
      if (formats.size >= 32) throw new PluginApiError('plugin_limit', 'Sketch date format cache limit reached')
      try { formatter = new Intl.DateTimeFormat(locale, format) }
      catch { throw new PluginApiError('invalid_value', 'Invalid Sketch date format') }
      formats.set(key, formatter)
    }
    return formatter.format(epoch)
  }
}
