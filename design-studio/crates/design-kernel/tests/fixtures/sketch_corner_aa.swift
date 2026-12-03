// Independent comparison only. This does not set the kernel's tessellation.
import CoreGraphics
import Foundation

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
for scale in [1, 2] {
    let width = 576 * scale
    let height = 72 * scale
    let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    context.setFlatness(0.6)
    context.setFillColor(gray: 0, alpha: 1)
    for (index, radius) in [4, 6, 8, 12, 16, 20, 24, 32].enumerated() {
        let box = CGRect(x: 72 * index + 4, y: 4, width: 64, height: 64)
        context.addPath(CGPath(roundedRect: box, cornerWidth: CGFloat(radius),
                               cornerHeight: CGFloat(radius), transform: nil))
        context.fillPath()
    }
    let rgba = Data(bytes: context.data!, count: width * height * 4)
    try rgba.write(to: folder.appendingPathComponent("quartz\(scale).rgba"))
}
