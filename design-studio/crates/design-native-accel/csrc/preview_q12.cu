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

static int dispatch(const uint8_t *src, uint8_t *dst, unsigned count,
                    uchar4 *pixels, cudaStream_t stream) {
    const size_t bytes = sizeof(uchar4) * count;
    cudaError_t status = cudaMemcpyAsync(pixels, src, bytes, cudaMemcpyHostToDevice, stream);
    if (status == cudaSuccess) {
        resolve_q12<<<(count + 255u) / 256u, 256, 0, stream>>>(pixels, count);
        status = cudaGetLastError();
    }
    if (status == cudaSuccess)
        status = cudaMemcpyAsync(dst, pixels, bytes, cudaMemcpyDeviceToHost, stream);
    const auto completed = cudaStreamSynchronize(stream);
    return status == cudaSuccess && completed == cudaSuccess ? 0 : 3;
}

extern "C" int futureox_cuda_preview_q12(const uint8_t *src, uint8_t *dst, unsigned count) {
    if (!src || !dst || !count || count > 4194304u) return 1;
    uchar4 *pixels = nullptr;
    cudaStream_t stream;
    if (cudaStreamCreateWithFlags(&stream, cudaStreamNonBlocking) != cudaSuccess) return 2;
    const int result = cudaMalloc(reinterpret_cast<void **>(&pixels), sizeof(uchar4) * count)
        == cudaSuccess ? dispatch(src, dst, count, pixels, stream) : 3;
    const auto released = pixels ? cudaFree(pixels) : cudaSuccess;
    const auto closed = cudaStreamDestroy(stream);
    return !result && released == cudaSuccess && closed == cudaSuccess ? 0 : 3;
}

#if defined(_WIN32)
#include <new>
// Owned by a single Windows renderer. No process-wide CUDA state, default
// stream synchronization or change to the calling thread's selected device.
struct Preview {
    int device;
    unsigned capacity;
    cudaStream_t stream;
    uchar4 *pixels;
};

extern "C" Preview *futureox_preview_open(unsigned count) {
    if (!count || count > 4194304u) return nullptr;
    Preview *p = new (std::nothrow) Preview{};
    if (!p) return nullptr;
    if (cudaGetDevice(&p->device) != cudaSuccess ||
        cudaStreamCreateWithFlags(&p->stream, cudaStreamNonBlocking) != cudaSuccess) {
        delete p;
        return nullptr;
    }
    if (cudaMalloc(reinterpret_cast<void **>(&p->pixels), sizeof(uchar4) * count) != cudaSuccess) {
        cudaStreamDestroy(p->stream);
        delete p;
        return nullptr;
    }
    p->capacity = count;
    return p;
}

extern "C" void futureox_preview_close(Preview *p) {
    if (!p) return;
    cudaFree(p->pixels);
    cudaStreamDestroy(p->stream);
    delete p;
}

extern "C" int futureox_preview_run(Preview *p, uint8_t *bytes, unsigned count) {
    int current;
    if (!p || !bytes || !count || count > p->capacity ||
        cudaGetDevice(&current) != cudaSuccess || current != p->device) return 1;
    // Upload and download use the same owned host allocation. Their stream
    // order and the final sync exclude any overlapping reads and writes.
    return dispatch(bytes, bytes, count, p->pixels, p->stream);
}
#endif
