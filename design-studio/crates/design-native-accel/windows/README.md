# Windows native pixel rows

The desktop backend links the C and C++ kernels through Cargo. Windows x64
selects the AVX2 gray/alpha assembly routine only when the CPU and OS save
the required registers. Other machines use the supported C++ path. No .NET
runtime is needed by Electron.

This optional DLL exposes the same row converters to C and C# callers. Use
Visual Studio with the C++ desktop workload, CMake 3.21 or newer, and the
.NET 8 SDK for the managed example. From this directory in PowerShell:

```powershell
$out = Join-Path $env:TEMP "futureox-pixels-x64"
cmake -S . -B $out -A x64
cmake --build $out --config Release
ctest --test-dir $out -C Release --output-on-failure
dotnet build test/PixelRows.Tests.csproj -c Release -o "$out/managed" "-p:NativeDir=$out/Release" "-p:BaseIntermediateOutputPath=$out/obj/"
dotnet "$out/managed/PixelRows.Tests.dll"
```

For a 32-bit process use a separate build directory, `-A Win32`, and the
x86 .NET runtime to run the test assembly. Use `-DFUTUREOX_MASM=OFF` to
build the x64 C++ fallback without the assembler. The native tests check
guard pages and row ends for widths 1 through 513.

Link the generated import library and include [pixels.h](pixels.h) in C.
For C#, include [PixelRows.cs](PixelRows.cs), enable `AllowUnsafeBlocks`,
and deploy the matching `futureox_pixels.dll` alongside the assembly.
Call `PixelRows.ExpandRgba8(source, channels, destination)` with separate
packed buffers and exactly four output bytes per pixel. Channels 1, 2 and 3
mean gray, gray with alpha, and RGB. Output is straight RGBA8. Invalid
lengths or overlapping rows are rejected before writing.
