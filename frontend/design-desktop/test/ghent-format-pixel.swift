// A fixed-size ImageIO / Quartz consumer for the repository's Chip fixture.
import CoreGraphics
import Foundation
import ImageIO

let file = URL(fileURLWithPath:CommandLine.arguments[1])
let box = CGRect(x:0,y:0,width:110,height:65)
let ctx = CGContext(data:nil,width:110,height:65,bitsPerComponent:8,bytesPerRow:440,
    space:CGColorSpace(name:CGColorSpace.sRGB)!,
    bitmapInfo:CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue)!
if file.pathExtension == "pdf" {
    guard let pdf=CGPDFDocument(file as CFURL),pdf.numberOfPages==1,
          let page=pdf.page(at:1),page.getBoxRect(.mediaBox)==box else {exit(1)}
    ctx.drawPDFPage(page)
} else {
    guard let source=CGImageSourceCreateWithURL(file as CFURL,nil),
          let image=CGImageSourceCreateImageAtIndex(source,0,nil),
          image.width==110 && image.height==65 else {exit(2)}
    ctx.draw(image,in:box)
}
FileHandle.standardOutput.write(Data(bytes:ctx.data!.advanced(by:32*440+55*4),count:4))
