// Decode one vector PDF page in the same color space as the reference image.
// Avoid letting sips choose a display profile and then converting it once more.
import CoreGraphics
import Foundation

let args = CommandLine.arguments
precondition([3,5].contains(args.count) && ["srgb","display-p3"].contains(args[2]))
let w = args.count == 5 ? Int(args[3])! : 64
let h = args.count == 5 ? Int(args[4])! : 64
precondition((1...1024).contains(w) && (1...1024).contains(h))
let url = URL(fileURLWithPath:args[1]) as CFURL
guard let pdf = CGPDFDocument(url), pdf.numberOfPages == 1,
      let page = pdf.page(at:1), page.getBoxRect(.mediaBox) == CGRect(x:0,y:0,width:w,height:h),
      let space = CGColorSpace(name:args[2] == "display-p3" ? CGColorSpace.displayP3 : CGColorSpace.sRGB),
      let ctx = CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:w*4,
        space:space, bitmapInfo:CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue)
else {fatalError("Unexpected test page dimensions or color space")}
ctx.drawPDFPage(page)
FileHandle.standardOutput.write(Data(bytes:ctx.data!,count:w*h*4))
