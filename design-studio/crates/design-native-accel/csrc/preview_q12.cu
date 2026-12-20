// Deliberately integer-only. Ordinary display uses a different tie rule.
#include <cuda_runtime.h>
#include <cstdint>

static __device__ unsigned char straight(unsigned channel, unsigned alpha) {
    if (alpha == 0) return 0;
    const unsigned v = (channel * 510u + alpha) / (alpha * 2u);
    return static_cast<unsigned char>(v > 255u ? 255u : v);
}

static __global__ void resolve_q12(uchar4 *pixels, unsigned count) {
    const unsigned i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i >= count) return;
    const uchar4 v = pixels[i];
    pixels[i] = make_uchar4(straight(v.x, v.w), straight(v.y, v.w), straight(v.z, v.w), v.w);
}

extern "C" int futureox_cuda_preview_q12(const uint8_t *src, uint8_t *dst, unsigned count) {
    if (!src || !dst || !count || count > 4194304u) return 1;
    const size_t bytes = sizeof(uchar4) * count;
    uchar4 *pixels = nullptr;
    cudaStream_t stream;
    if (cudaStreamCreateWithFlags(&stream, cudaStreamNonBlocking) != cudaSuccess) return 2;
    cudaError_t status = cudaMalloc(reinterpret_cast<void **>(&pixels), bytes);
    if (status == cudaSuccess)
        status = cudaMemcpyAsync(pixels, src, bytes, cudaMemcpyHostToDevice, stream);
    if (status == cudaSuccess) {
        resolve_q12<<<(count + 255u) / 256u, 256, 0, stream>>>(pixels, count);
        status = cudaGetLastError();
    }
    if (status == cudaSuccess)
        status = cudaMemcpyAsync(dst, pixels, bytes, cudaMemcpyDeviceToHost, stream);
    const auto completed = cudaStreamSynchronize(stream);
    const auto released = pixels ? cudaFree(pixels) : cudaSuccess;
    const auto closed = cudaStreamDestroy(stream);
    return status == cudaSuccess && completed == cudaSuccess &&
           released == cudaSuccess && closed == cudaSuccess ? 0 : 3;
}
