import { handleDisplayEncodeRequest } from './display-encode'

/** Dedicated HDR display-encode realm, strictly opt-in via
 * `VITE_DESIGN_HDR_WORKER_ENCODE === '1'` (registered in
 * EXPERIMENTAL_OPT_IN_FLAGS; every other value keeps the synchronous
 * main-thread encode). WebGPU textures cannot cross realms, so the worker
 * returns the encoded half-float buffer for the main thread's `writeTexture`;
 * the linear input arrives as a transferred private copy the worker owns. The
 * encode itself is the one shared pure `encodeDisplayHalfFloat` sequence, so
 * bytes are bit-identical to the synchronous path. */
self.onmessage = (event: MessageEvent) => {
  void handleDisplayEncodeRequest(event.data).then((reply) => {
    const transfer = reply.half ? [reply.half.buffer as ArrayBuffer] : []
    self.postMessage(reply, { transfer })
  })
}
