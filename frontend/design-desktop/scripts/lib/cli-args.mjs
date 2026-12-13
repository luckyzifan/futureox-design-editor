export function parseKeyValueArgs(argv, { allowBooleanFlags = true } = {}) {
  const options = {}
  const pattern = allowBooleanFlags ? /^--([a-z-]+)(?:=(.*))?$/ : /^--([a-z-]+)=(.*)$/
  for (const arg of argv) {
    const match = pattern.exec(arg)
    if (match) options[match[1]] = match[2] ?? true
  }
  return options
}
