#!/usr/bin/env swift
// Renders web/public/sprites/*.svg to PNG image sets in the app's asset catalog, at 3 px per
// sprite unit (the SVG viewBox unit, 20 per metre). Run it from anywhere after changing a sprite:
//   swift ios/scripts/render-sprites.swift
// AppKit's NSImage draws the SVGs (the same CoreSVG renderer asset catalogs use), so no tools to install.
import AppKit
import Foundation

let script = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
let ios = script.deletingLastPathComponent().deletingLastPathComponent()
let src = ios.deletingLastPathComponent().appendingPathComponent("web/public/sprites")
let dest = ios.appendingPathComponent("TinyTransit/Assets.xcassets/Sprites")
let pxPerUnit = 3.0

let fm = FileManager.default
try fm.createDirectory(at: dest, withIntermediateDirectories: true)
try Data(#"{"info":{"author":"xcode","version":1},"properties":{"provides-namespace":false}}"#.utf8)
  .write(to: dest.appendingPathComponent("Contents.json"))

let svgs = try fm.contentsOfDirectory(at: src, includingPropertiesForKeys: nil)
  .filter { $0.pathExtension == "svg" }
  .sorted { $0.lastPathComponent < $1.lastPathComponent }
for svg in svgs {
  let name = svg.deletingPathExtension().lastPathComponent
  guard let image = NSImage(contentsOf: svg) else { fatalError("could not read \(svg.path)") }
  let w = Int((image.size.width * pxPerUnit).rounded())
  let h = Int((image.size.height * pxPerUnit).rounded())
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4,
    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
  else { fatalError("bitmap \(name)") }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.imageInterpolation = .high
  image.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
  NSGraphicsContext.restoreGraphicsState()
  guard let png = rep.representation(using: .png, properties: [:]) else { fatalError("png \(name)") }
  let set = dest.appendingPathComponent("\(name).imageset")
  try fm.createDirectory(at: set, withIntermediateDirectories: true)
  try png.write(to: set.appendingPathComponent("\(name).png"))
  let contents = #"{"images":[{"filename":"\#(name).png","idiom":"universal"}],"info":{"author":"xcode","version":1}}"#
  try Data(contents.utf8).write(to: set.appendingPathComponent("Contents.json"))
  print("\(name): \(w)x\(h)")
}
