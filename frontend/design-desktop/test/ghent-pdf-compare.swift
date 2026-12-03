// Decode one vector PDF page in the same color space as the reference image.
// Avoid letting sips choose a display profile and then converting it once more.
import CoreGraphics
import Foundation

let args = CommandLine.arguments
precondition(args.count == 3 && ["srgb","display-p3"].contains(args[2]))
let url = URL(fileURLWithPath:args[1]) as CFURL
guard let pdf = CGPDFDocument(url), pdf.numberOfPages == 1,
      let page = pdf.page(at:1), page.getBoxRect(.mediaBox) == CGRect(x:0,y:0,width:64,height:64),
      let space = CGColorSpace(name:args[2] == "display-p3" ? CGColorSpace.displayP3 : CGColorSpace.sRGB),
      let ctx = CGContext(data:nil,width:64,height:64,bitsPerComponent:8,bytesPerRow:64*4,
        space:space, bitmapInfo:CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue)
else {fatalError("Expected a 64 × 64 vector test page")}
ctx.drawPDFPage(page)
FileHandle.standardOutput.write(Data(bytes:ctx.data!,count:64*64*4))
