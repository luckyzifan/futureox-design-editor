export function ownedMkdtemp(prefixPath: string): Promise<string>
export function createDisposableOutput(
  prefix: string,
  explicitOutput?: string,
): Promise<{ path: string; retained: boolean; remove: () => Promise<void> }>
export function disposableOutputPath(
  prefix: string,
  explicitOutput?: string,
): Promise<string>
