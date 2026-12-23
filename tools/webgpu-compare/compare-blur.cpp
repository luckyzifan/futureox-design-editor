// Standalone Dawn verifier. Only generated RGBA8 data crosses the GPU boundary.
#include <webgpu/webgpu_cpp.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace {
namespace fs = std::filesystem;
using namespace wgpu;
using Clock = std::chrono::steady_clock;
using Bytes = std::vector<uint8_t>;
constexpr uint32_t width = 509, height = 387;
constexpr uint32_t pitch = (width * 4 + 255) / 256 * 256;
constexpr size_t size = pitch * height;
constexpr Extent3D extent{width, height, 1};
constexpr int kTiledMaxRadius = 56;
constexpr int kBlocksMinRadius = 24;
using Params = std::array<float, 256>;

void check(bool ok, const char* reason) {
    if (!ok) throw std::runtime_error(reason);
}

std::string bounded_message(StringView message) {
    const std::string_view view = message;
    if (view.empty()) return {};
    return std::string(view.substr(0, std::min<size_t>(view.size(), 240)));
}

Bytes pattern() {
    Bytes data(size, 0);
    for (uint32_t y = 0; y < height; ++y) {
        for (uint32_t x = 0; x < width; ++x) {
            for (uint32_t c = 0; c < 4; ++c) {
                auto i = y * pitch + x * 4 + c;
                data[i] = y < 4 || x < 4 ? 255 : static_cast<uint8_t>((i * 17) ^ (i >> 4) ^ (i >> 9));
            }
        }
    }
    return data;
}

Bytes reference(const Bytes& input, int radius, bool vertical, bool clamp) {
    Bytes result(size, 0);
    const int lines = vertical ? width : height, length = vertical ? height : width;
    const int window = radius * 2 + 1;
    for (int line = 0; line < lines; ++line) {
        auto offset = [&](int at) { return vertical ? at * pitch + line * 4 : line * pitch + at * 4; };
        for (int channel = 0; channel < 4; ++channel) {
            auto read = [&](int at) -> int {
                if (!clamp && (at < 0 || at >= length)) return 0;
                return input[offset(std::clamp(at, 0, length - 1)) + channel];
            };
            int sum = 0;
            for (int t = -radius; t <= radius; ++t) sum += read(t);
            for (int at = 0; at < length; ++at) {
                result[offset(at) + channel] = static_cast<uint8_t>((sum + radius) / window);
                sum += read(at + radius + 1) - read(at - radius);
            }
        }
    }
    return result;
}

void save(const fs::path& file, const Bytes& data) {
    std::ofstream stream(file, std::ios::binary);
    stream.write(reinterpret_cast<const char*>(data.data()), data.size());
    stream.close();
    check(stream.good(), "fixture write failed");
}

struct Context {
    Instance instance;
    Device device;
    Queue queue;
    const char* backend = "";

    void wait(Future future) {
        // On timeout the callback may still own references into a pending call.
        // Never let it run after those references leave scope.
        if (instance.WaitAny(future, 30000000000ULL) != WaitStatus::Success) {
            std::fputs("Dawn operation timed out or failed\n", stderr);
            std::_Exit(2);
        }
    }

    Context() {
        InstanceFeatureName feature = InstanceFeatureName::TimedWaitAny;
        InstanceDescriptor desc{};
        desc.requiredFeatureCount = 1;
        desc.requiredFeatures = &feature;
        instance = CreateInstance(&desc);
        check(static_cast<bool>(instance), "Dawn unavailable");
        RequestAdapterOptions options{};
#if defined(__APPLE__)
        options.backendType = BackendType::Metal;
        backend = "metal";
#elif defined(_WIN32)
        options.backendType = BackendType::D3D12;
        backend = "d3d12";
#else
        options.backendType = BackendType::Vulkan;
        backend = "vulkan";
#endif
        Adapter adapter;
        std::string adapterError;
        wait(instance.RequestAdapter(&options, CallbackMode::WaitAnyOnly,
            [&](RequestAdapterStatus status, Adapter value, StringView message) {
                if (status == RequestAdapterStatus::Success) adapter = std::move(value);
                else adapterError = bounded_message(message);
            }));
        AdapterInfo info;
        const bool adapterOk = adapter && adapter.GetInfo(&info) == Status::Success &&
            (info.adapterType == AdapterType::IntegratedGPU || info.adapterType == AdapterType::DiscreteGPU) &&
            info.backendType == options.backendType;
        if (!adapterOk) {
            if (!adapterError.empty()) throw std::runtime_error(adapterError);
            check(false, "requested hardware adapter unavailable");
        }
        DeviceDescriptor request{};
        request.SetUncapturedErrorCallback([](const Device&, ErrorType type, StringView message) {
            std::fprintf(stderr, "Dawn validation or device error (%d): ", static_cast<int>(type));
            const std::string_view view = message;
            const size_t length = std::min<size_t>(view.size(), 240);
            if (length) std::fwrite(view.data(), 1, length, stderr);
            std::fputc('\n', stderr);
            std::fflush(stderr);
            std::_Exit(3);
        });
        request.SetDeviceLostCallback(CallbackMode::AllowSpontaneous,
            [](const Device&, DeviceLostReason reason, StringView message) {
                if (reason == DeviceLostReason::Destroyed) return;
                std::fprintf(stderr, "Dawn device lost (%d): ", static_cast<int>(reason));
                const std::string_view view = message;
                const size_t length = std::min<size_t>(view.size(), 240);
                if (length) std::fwrite(view.data(), 1, length, stderr);
                std::fputc('\n', stderr);
                std::fflush(stderr);
                std::_Exit(4);
            });
        std::string deviceError;
        wait(adapter.RequestDevice(&request, CallbackMode::WaitAnyOnly,
            [&](RequestDeviceStatus status, Device value, StringView message) {
                if (status == RequestDeviceStatus::Success) device = std::move(value);
                else deviceError = bounded_message(message);
            }));
        if (!device) {
            if (!deviceError.empty()) throw std::runtime_error(deviceError);
            check(false, "device unavailable");
        }
        queue = device.GetQueue();
    }
};

struct Pass {
    ComputePipeline pipeline;
    BindGroup group;
};

struct MappedReadGuard {
    Buffer& buffer;
    ~MappedReadGuard() { buffer.Unmap(); }
};

struct Runner {
    Context gpu;
    Buffer uniform, readback;
    Texture source, target;
    std::array<Pass, 3> passes;

    Runner(const std::string& code, const Bytes& input) {
        auto& device = gpu.device;
        BufferDescriptor buffer{};
        buffer.size = sizeof(Params);
        buffer.usage = BufferUsage::Uniform | BufferUsage::CopyDst;
        uniform = device.CreateBuffer(&buffer);
        check(static_cast<bool>(uniform), "uniform buffer creation failed");
        buffer.size = size;
        buffer.usage = BufferUsage::MapRead | BufferUsage::CopyDst;
        readback = device.CreateBuffer(&buffer);
        check(static_cast<bool>(readback), "readback buffer creation failed");
        TextureDescriptor texture{};
        texture.size = extent;
        texture.format = TextureFormat::RGBA8Unorm;
        texture.usage = TextureUsage::TextureBinding | TextureUsage::CopyDst;
        source = device.CreateTexture(&texture);
        check(static_cast<bool>(source), "source texture creation failed");
        texture.usage = TextureUsage::StorageBinding | TextureUsage::CopySrc;
        target = device.CreateTexture(&texture);
        check(static_cast<bool>(target), "target texture creation failed");
        TexelCopyTextureInfo dest{};
        dest.texture = source;
        TexelCopyBufferLayout layout{};
        layout.bytesPerRow = pitch;
        layout.rowsPerImage = height;
        gpu.queue.WriteTexture(&dest, input.data(), input.size(), &layout, &extent);

        ShaderSourceWGSL wgsl{};
        wgsl.code = StringView(code.data(), code.size());
        ShaderModuleDescriptor shader{};
        shader.nextInChain = &wgsl;
        ComputePipelineDescriptor compute{};
        ShaderModule module = device.CreateShaderModule(&shader);
        check(static_cast<bool>(module), "shader module creation failed");
        compute.compute.module = module;
        TextureView sourceView = source.CreateView();
        TextureView targetView = target.CreateView();
        check(static_cast<bool>(sourceView) && static_cast<bool>(targetView), "texture view creation failed");
        std::array<BindGroupEntry, 3> bindings{};
        bindings[0].buffer = uniform;
        bindings[0].size = sizeof(Params);
        bindings[1].binding = 1;
        bindings[1].textureView = sourceView;
        bindings[2].binding = 2;
        bindings[2].textureView = targetView;
        const char* names[] = {"slideBox", "slideBoxTiled", "slideBoxTiledBlocks"};
        for (size_t i = 0; i < passes.size(); ++i) {
            compute.compute.entryPoint = names[i];
            auto& pass = passes[i];
            pass.pipeline = device.CreateComputePipeline(&compute);
            check(static_cast<bool>(pass.pipeline), "compute pipeline creation failed");
            BindGroupDescriptor group{};
            group.layout = pass.pipeline.GetBindGroupLayout(0);
            group.entryCount = bindings.size();
            group.entries = bindings.data();
            pass.group = device.CreateBindGroup(&group);
            check(static_cast<bool>(pass.group), "bind group creation failed");
        }
    }

    double run(int radius, bool vertical, bool clamp, const Bytes& expected) {
        Params params{};
        params[2] = params[6] = width;
        params[3] = params[7] = height;
        params[36] = static_cast<float>(radius);
        params[37] = vertical;
        params[38] = clamp;
        gpu.queue.WriteBuffer(uniform, 0, params.data(), sizeof(params));
        const bool tiled = radius >= 1 && radius <= kTiledMaxRadius;
        const auto& pass = passes[!tiled ? 0 : radius >= kBlocksMinRadius ? 2 : 1];
        const auto start = Clock::now();
        auto encoder = gpu.device.CreateCommandEncoder();
        auto compute = encoder.BeginComputePass();
        compute.SetPipeline(pass.pipeline);
        compute.SetBindGroup(0, pass.group);
        if (!tiled) compute.DispatchWorkgroups(((vertical ? width : height) + 63) / 64);
        else compute.DispatchWorkgroups((width + 15) / 16, (height + 15) / 16);
        compute.End();
        TexelCopyTextureInfo src{};
        src.texture = target;
        TexelCopyBufferInfo dst{};
        dst.buffer = readback;
        dst.layout.bytesPerRow = pitch;
        dst.layout.rowsPerImage = height;
        encoder.CopyTextureToBuffer(&src, &dst, &extent);
        auto command = encoder.Finish();
        gpu.queue.Submit(1, &command);
        bool mapped = false;
        std::string mapError;
        gpu.wait(readback.MapAsync(MapMode::Read, 0, size, CallbackMode::WaitAnyOnly,
            [&](MapAsyncStatus status, StringView message) {
                mapped = status == MapAsyncStatus::Success;
                if (!mapped) mapError = bounded_message(message);
            }));
        if (!mapped) {
            if (!mapError.empty()) throw std::runtime_error(mapError);
            check(false, "GPU readback failed");
        }
        const auto ms = std::chrono::duration<double, std::milli>(Clock::now() - start).count();
        MappedReadGuard mappedGuard{readback};
        const auto* bytes = static_cast<const uint8_t*>(readback.GetConstMappedRange(0, size));
        check(bytes != nullptr, "missing mapped buffer");
        for (size_t y = 0; y < height; ++y) {
            const auto* row = bytes + y * pitch;
            check(std::equal(row, row + width * 4, expected.data() + y * pitch), "GPU pixel mismatch");
        }
        return ms;
    }
};
} // namespace

int main(int argc, char** argv) try {
    check(argc == 3, "usage: compare-blur slide-blur.wgsl NEW_OUTPUT_DIRECTORY");
    std::ifstream file(argv[1], std::ios::binary);
    std::string code{std::istreambuf_iterator<char>(file), {}};
    check(!code.empty() && code.find('\0') == std::string::npos, "invalid shader source");
    const fs::path output(argv[2]);
    check(fs::create_directory(output), "output must be a fresh directory");
    auto source = pattern();
    Runner runner(code, source);
    save(output / "input.bin", source);
    std::cout << "{\"backend\":\"" << runner.gpu.backend << "\",\"width\":" << width
              << ",\"height\":" << height << ",\"pitch\":" << pitch << ",\"cases\":[";
    bool first = true;
    for (int radius : {1, 8, 23, 24, 32, 55, 56, 57}) {
        for (bool vertical : {false, true}) for (bool clamp : {false, true}) {
            auto expected = reference(source, radius, vertical, clamp);
            runner.run(radius, vertical, clamp, expected);
            std::array<double, 9> times{};
            for (auto& ms : times) ms = runner.run(radius, vertical, clamp, expected);
            std::sort(times.begin(), times.end());
            auto key = std::to_string(radius) + (vertical ? "-y" : "-x") + (clamp ? "-clamp" : "-zero");
            save(output / (key + ".bin"), expected);
            if (!first) std::cout << ',';
            first = false;
            std::cout << "{\"key\":\"" << key << "\",\"radius\":" << radius
                      << ",\"vertical\":" << int(vertical) << ",\"clamp\":" << int(clamp)
                      << ",\"p50Ms\":" << times[4] << ",\"p95Ms\":" << times[8] << "}";
        }
    }
    std::cout << "]}\n";
    return 0;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
