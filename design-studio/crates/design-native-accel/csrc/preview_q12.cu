// Deliberately integer-only. Ordinary display uses a different tie rule.
#include <cuda_runtime.h>
#include <cstdint>

static __device__ unsigned char straight(unsigned channel, unsigned alpha, unsigned scale) {
    // Same exact Q24 reciprocal bound as preview_q12/windows_avx2.rs.
    const unsigned n = min(channel, alpha) * 255u + (alpha >> 1);
    return static_cast<unsigned char>((n * scale) >> 24);
}

static __global__ void resolve_q12(uchar4 *pixels, unsigned count) {
    const unsigned i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i >= count) return;
    const uchar4 v = pixels[i];
    if (v.w == 255) return;
    const unsigned scale = v.w ? ((1u << 24) + v.w - 1u) / v.w : 0;
    pixels[i] = make_uchar4(straight(v.x, v.w, scale), straight(v.y, v.w, scale),
                            straight(v.z, v.w, scale), v.w);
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
