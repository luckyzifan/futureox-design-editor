type Job = { module: WebAssembly.Module; memory: WebAssembly.Memory; end: number }

// Memory and module come only from the rendering worker, never from a
// document or a caller-supplied frame. The cursor lives inside WASM.
self.onmessage = ({ data }: MessageEvent<Job>) => {
  const { module, memory, end } = data
  const instance = new WebAssembly.Instance(module, { env: { memory } })
  const resolve = instance.exports.resolve as (end: number) => number
  self.postMessage(resolve(end))
}
