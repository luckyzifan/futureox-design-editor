using System;
using System.Runtime.InteropServices;

namespace Futureox.Design;

public static class PixelRows
{
    // Resolve the matching, application-local DLL. No search through PATH or
    // the directory of the document being edited.
    [DefaultDllImportSearchPaths(DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32)]
    [DllImport("futureox_pixels.dll", EntryPoint = "futureox_expand_rgba8",
        ExactSpelling = true, CallingConvention = CallingConvention.Cdecl)]
    private static extern unsafe int Expand(byte* source, nuint bytes, uint channels,
        byte* destination, nuint capacity);

    /// <summary>Expand packed Gray, GrayAlpha or RGB into non-overlapping straight RGBA8.</summary>
    public static unsafe void ExpandRgba8(ReadOnlySpan<byte> source, int channels, Span<byte> destination)
    {
        if (channels is < 1 or > 3) throw new ArgumentOutOfRangeException(nameof(channels));
        if (source.Length % channels != 0 || destination.Length % 4 != 0 ||
            source.Length / channels != destination.Length / 4 || source.Overlaps(destination))
            throw new ArgumentException("Expected complete, non-overlapping rows of equal pixel count.");
        fixed (byte* src = source)
        fixed (byte* dst = destination)
        {
            if (Expand(src, (nuint)source.Length, (uint)channels, dst, (nuint)destination.Length) != 1)
                throw new InvalidOperationException("Native pixel conversion rejected the buffers.");
        }
    }
}
