// --parallel-cargo uses independent Cargo jobservers. Treat a Windows
// host's explicit job count as a total budget across both compilations.
export function windowsCargoJobs(configured, parallelism, freeBytes) {
  const cores = Math.max(1, Math.floor(parallelism))
  const auto = !configured || configured === 'default'
  // Pass unrecognized Cargo settings through to Cargo's own diagnostics.
  if (!auto && (!/^-?[1-9]\d*$/.test(configured) || !Number.isSafeInteger(Number(configured)))) return
  const jobs = Number(configured)
  // Leave room for the linker, Vite and the running desktop. Only cap
  // automatic scheduling. A host with an explicit job budget owns it.
  const total = auto ? Math.min(cores, Math.floor(freeBytes / (2 * 1024 ** 3))) :
    jobs < 0 ? cores + jobs : jobs
  if (total < 2) return { parallel: false, native: '1', wasm: '1' }
  const wasm = Math.floor(total / 2)
  return { parallel: true, native: String(total - wasm), wasm: String(wasm) }
}

// When the WASM stamp or verified cache hits, its half of the jobserver
// budget would otherwise remain idle for the entire native build. Race a
// bounded grace period only for explicit parallel Windows dev builds. A
// running kernel build never lends tokens. Cargo retains its own jobserver.
export async function windowsNativeJobs(jobs, kernel, delay = 400) {
  if (!jobs?.parallel) return jobs?.native
  let timer
  try {
    return await Promise.race([
      kernel.then(() => String(Number(jobs.native) + Number(jobs.wasm))),
      new Promise(resolve => { timer = setTimeout(() => resolve(jobs.native), delay) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
