/**
 * @file icons.swift
 * @brief Создаёт значки приложения из исходного PNG на macOS.
 */
// macOS: swift scripts/icons.swift [--icns]
// Uses the checked-in 1024px master. Keep the original ICNS unless explicitly rebuilt.
import AppKit

let files = FileManager.default
let assets = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .deletingLastPathComponent().appendingPathComponent("assets")
let png = try Data(contentsOf: assets.appendingPathComponent("icon.png"))
guard let source = NSBitmapImageRep(data: png)?.cgImage,
      source.width == 1024, source.height == 1024 else { fatalError("Expected 1024x1024 assets/icon.png") }

/**
 * @param size Длина стороны в пикселях.
 * @returns Квадратный контекст sRGB с альфа-каналом.
 */
func bitmap(_ size: Int) -> CGContext {
    CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4,
              space: CGColorSpace(name: CGColorSpace.sRGB)!,
              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)!
}

/**
 * @param image Исходное изображение значка.
 * @param size Требуемая длина стороны.
 * @returns Изображение в формате PNG для соответствующего разрешения.
 */
func scaled(_ image: CGImage, _ size: Int) -> Data {
    let context = bitmap(size)
    context.interpolationQuality = .high
    context.setBlendMode(.copy)
    context.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
    return NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!
}

// ICO stores PNG frames with a little-endian directory. A dimension of 0 encodes 256px.
extension Data {
    /** @param n Целое число для записи в заголовок ICO в порядке от младшего байта к старшему. */
    mutating func little<T: FixedWidthInteger>(_ n: T) {
        Swift.withUnsafeBytes(of: n.littleEndian) { append(contentsOf: $0) }
    }
}
let sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
var directory = Data([0, 0, 1, 0])
directory.little(UInt16(sizes.count))
var frames = Data()
for size in sizes {
    let frame = scaled(source, size)
    let side = UInt8(truncatingIfNeeded: size)
    directory.append(contentsOf: [side, side, 0, 0, 1, 0, 32, 0])
    directory.little(UInt32(frame.count))
    directory.little(UInt32(6 + sizes.count * 16 + frames.count))
    frames.append(frame)
}
try (directory + frames).write(to: assets.appendingPathComponent("icon.ico"), options: .atomic)

// Omit the Dock padding in the small Windows/Linux tray image.
let tray = source.cropping(to: CGRect(x: 92, y: 92, width: 840, height: 840))!
try scaled(tray, 32).write(to: assets.appendingPathComponent("tray.png"), options: .atomic)

// Extract the two white wings of the original plane. Blue folds and rays stay transparent.
// The crop and thresholds are specific to this artwork.
let side = 440
let mask = bitmap(side)
let crop = source.cropping(to: CGRect(x: 292, y: 301, width: side, height: side))!
mask.draw(crop, in: CGRect(x: 0, y: 0, width: side, height: side))
let rgba = mask.data!.assumingMemoryBound(to: UInt8.self)
for i in 0..<(side * side) {
    let x = i % side, y = i / side
    let inPlane = (69..<365).contains(y) && (y < 340 || (80..<350).contains(x))
    let alpha = inPlane ? UInt8(clamping: (Int(rgba[i * 4]) - 195) * 5) : 0
    rgba[i * 4] = 0
    rgba[i * 4 + 1] = 0
    rgba[i * 4 + 2] = 0
    rgba[i * 4 + 3] = alpha
}
let template = mask.makeImage()!
for (name, pixels) in [("trayTemplate.png", 20), ("trayTemplate@2x.png", 40)] {
    try scaled(template, pixels).write(to: assets.appendingPathComponent(name), options: .atomic)
}

let icns = assets.appendingPathComponent("icon.icns")
if CommandLine.arguments.contains("--icns") || !files.fileExists(atPath: icns.path) {
    let work = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let set = work.appendingPathComponent("icon.iconset")
    try files.createDirectory(at: set, withIntermediateDirectories: true)
    defer { try? files.removeItem(at: work) }
    for size in [16, 32, 128, 256, 512] {
        for scale in [1, 2] {
            let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x.png" : ".png")
            let data = size * scale == 1024 ? png : scaled(source, size * scale)
            try data.write(to: set.appendingPathComponent(name))
        }
    }
    let tool = Process()
    tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
    let result = work.appendingPathComponent("icon.icns")
    tool.arguments = ["-c", "icns", set.path, "-o", result.path]
    try tool.run()
    tool.waitUntilExit()
    guard tool.terminationStatus == 0 else { fatalError("iconutil failed") }
    try Data(contentsOf: result).write(to: icns, options: .atomic)
}
