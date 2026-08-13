// gen-hero.swift — 生成橙红渐变 hero 壁纸
import AppKit

let width = 1600
let height = 900
let size = NSSize(width: width, height: height)
let image = NSImage(size: size)
image.lockFocus()
let colors = [
    NSColor(calibratedRed: 1.00, green: 0.52, blue: 0.22, alpha: 1), // 橙
    NSColor(calibratedRed: 0.98, green: 0.31, blue: 0.36, alpha: 1), // 红
    NSColor(calibratedRed: 0.78, green: 0.18, blue: 0.45, alpha: 1), // 深玫红
]
let gradient = NSGradient(colors: colors)!
gradient.draw(in: NSRect(x: 0, y: 0, width: width, height: height), angle: -65)
// 顶部加一抹高光
NSColor(calibratedWhite: 1.0, alpha: 0.08).setFill()
NSRect(x: 0, y: Int(Double(height) * 0.75), width: width, height: height / 4).fill()
image.unlockFocus()

guard let tiff = image.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff),
      let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.92]) else {
    exit(1)
}
try! jpeg.write(to: URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/sunset-hero.jpg"))
print("OK")
