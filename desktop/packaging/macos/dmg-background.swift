// Draws the background of Bao.dmg's window at 1x and 2x: Bao's cream, an arrow from where Bao's icon
// sits to where Applications sits, and one line that says what to do. make-dmg.sh runs it.
// usage: swift dmg-background.swift OUT_DIR   (writes bg.png and bg@2x.png)
// The icon spots must match dmg-settings.py: Bao at (170, 190), Applications at (490, 190), window 660 x 400.
import AppKit

let out = CommandLine.arguments[1]
let size = NSSize(width: 660, height: 400)
let cream = NSColor(srgbRed: 0.984, green: 0.957, blue: 0.918, alpha: 1)
let orange = NSColor(srgbRed: 0.949, green: 0.627, blue: 0.357, alpha: 1)
let ink = NSColor(srgbRed: 0.28, green: 0.22, blue: 0.17, alpha: 1)
let muted = NSColor(srgbRed: 0.53, green: 0.46, blue: 0.40, alpha: 1)

func draw(scale: CGFloat, to path: String) {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = size
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  cream.setFill()
  NSRect(origin: .zero, size: size).fill()

  // AppKit's y runs up from the bottom; Finder's icon spots run down from the top.
  let y = size.height - 190
  let arrow = NSBezierPath()
  arrow.lineWidth = 5
  arrow.lineCapStyle = .round
  arrow.lineJoinStyle = .round
  arrow.move(to: NSPoint(x: 268, y: y))
  arrow.line(to: NSPoint(x: 388, y: y))
  arrow.move(to: NSPoint(x: 370, y: y + 16))
  arrow.line(to: NSPoint(x: 390, y: y))
  arrow.line(to: NSPoint(x: 370, y: y - 16))
  orange.setStroke()
  arrow.stroke()

  let center = NSMutableParagraphStyle()
  center.alignment = .center
  let title: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 22, weight: .semibold), .foregroundColor: ink, .paragraphStyle: center,
  ]
  let note: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 14), .foregroundColor: muted, .paragraphStyle: center,
  ]
  ("Drag Bao to Applications" as NSString).draw(in: NSRect(x: 0, y: 72, width: size.width, height: 30), withAttributes: title)
  ("Then open Bao from Applications." as NSString).draw(in: NSRect(x: 0, y: 48, width: size.width, height: 20), withAttributes: note)
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

draw(scale: 1, to: "\(out)/bg.png")
draw(scale: 2, to: "\(out)/bg@2x.png")
