using System;
using Futureox.Design;

for (int c = 1; c <= 3; c++)
{
    foreach (int n in new[] { 0, 1, 3, 4, 6, 15, 16, 17, 31, 32, 33, 4097 })
    {
        byte[] src = new byte[n * c + 1], dst = new byte[n * 4 + 2];
        new Random(123).NextBytes(src);
        PixelRows.ExpandRgba8(src.AsSpan(1), c, dst.AsSpan(1, 4 * n));
        for (int i = 0; i < n; i++)
        {
            int p = 1 + i * c;
            if (dst[1 + i * 4] != src[p] || dst[2 + i * 4] != src[p + (c == 3 ? 1 : 0)] ||
                dst[3 + i * 4] != src[p + (c == 3 ? 2 : 0)] || dst[4 + i * 4] != (c == 2 ? src[p + 1] : 255))
                throw new Exception("Row mismatch");
        }
        if (dst[0] != 0 || dst[^1] != 0) throw new Exception("Buffer overrun");
    }
}
byte[] buffer = new byte[8];
foreach (int channels in new[] { 0, 1, 2, 3, 4 })
{
    try
    {
        PixelRows.ExpandRgba8(buffer.AsSpan(0, 3), channels, buffer.AsSpan(1, 4));
        throw new Exception("Invalid call succeeded");
    }
    catch (ArgumentException) { }
}
Console.WriteLine($"Verified {IntPtr.Size * 8}-bit C# native pixel rows");
