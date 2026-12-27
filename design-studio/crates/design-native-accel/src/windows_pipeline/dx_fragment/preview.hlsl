// Same integer half-up rule as preview_q12. All offsets are within the
// host-validated 16 MiB UAV. Never read or write row padding.
RWByteAddressBuffer pixels : register(u0);
Texture2D<float4> image : register(t0);
cbuffer Bounds : register(b0) { uint width; uint height; uint stride; }
uint straight(uint c, uint a) {
    return (min(c, a) * 255u + (a >> 1)) / max(a, 1u);
}
[RootSignature("UAV(u0), RootConstants(num32BitConstants=3,b0)")]
[numthreads(16,16,1)]
void main(uint3 id : SV_DispatchThreadID) {
    if (id.x >= width || id.y >= height) return;
    uint offset = id.y * stride + id.x * 4u;
    uint p = pixels.Load(offset);
    uint a = p >> 24;
    if (a != 255u) {
        uint r = straight(p & 255u, a);
        uint g = straight((p >> 8) & 255u, a);
        uint b = straight((p >> 16) & 255u, a);
        pixels.Store(offset, r | (g << 8) | (b << 16) | (a << 24));
    }
}

// One covering triangle, no interpolated coordinates, no depth or blending.
// RGBA8_UNORM -> round(255*x) recovers every original integer channel.
float4 previewVertex(uint i : SV_VertexID) : SV_Position {
    return float4(i == 1 ? 3.0 : -1.0, i == 2 ? -3.0 : 1.0, 0.0, 1.0);
}
[RootSignature("UAV(u0), RootConstants(num32BitConstants=3,b0), DescriptorTable(SRV(t0))")]
void resolve(float4 position : SV_Position) {
    uint2 p = uint2(position.xy);
    if (p.x >= width || p.y >= height) return;
    uint4 c = uint4(round(image.Load(int3(p,0)) * 255.0));
    uint a = c.a;
    uint v = straight(c.r,a) | (straight(c.g,a)<<8) | (straight(c.b,a)<<16) | (a<<24);
    pixels.Store(p.y * stride + p.x * 4u, v);
}
