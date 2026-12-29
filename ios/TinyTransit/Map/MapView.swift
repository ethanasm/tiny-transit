import SpriteKit
import SwiftUI
import UIKit

/// The SpriteKit map in SwiftUI, with one-finger pan, pinch zoom (two-finger pan while pinching) and tap.
struct MapView: UIViewRepresentable {
  let scene: MapScene
  let cover: MapCover

  func makeCoordinator() -> Coordinator { Coordinator(scene: scene) }

  func makeUIView(context: Context) -> SKView {
    let view = SKView()
    view.ignoresSiblingOrder = true
    view.preferredFramesPerSecond = scene.framesPerSecond  // 60 or 120; the scene keeps it up to date
    view.isMultipleTouchEnabled = true
    view.accessibilityIdentifier = "map"
    let c = context.coordinator
    let pan = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.pan(_:)))
    pan.maximumNumberOfTouches = 1
    let pinch = UIPinchGestureRecognizer(target: c, action: #selector(Coordinator.pinch(_:)))
    let tap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.tap(_:)))
    for g in [pan, pinch, tap] as [UIGestureRecognizer] {
      g.delegate = c
      view.addGestureRecognizer(g)
    }
    scene.size = view.bounds.size == .zero ? CGSize(width: 390, height: 844) : view.bounds.size
    view.presentScene(scene)
    return view
  }

  func updateUIView(_ view: SKView, context: Context) {
    if view.scene !== scene { view.presentScene(scene) }
    context.coordinator.scene = scene
    scene.cover = cover
  }

  @MainActor
  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    var scene: MapScene
    private var lastPinch: (scale: CGFloat, centre: CGPoint)?

    init(scene: MapScene) { self.scene = scene }

    @objc func pan(_ g: UIPanGestureRecognizer) {
      let t = g.translation(in: g.view)
      g.setTranslation(.zero, in: g.view)
      if g.state == .changed { scene.pan(by: t.x, t.y) }
    }

    @objc func pinch(_ g: UIPinchGestureRecognizer) {
      let centre = g.location(in: g.view)
      switch g.state {
      case .began:
        lastPinch = (g.scale, centre)
      case .changed:
        guard let last = lastPinch, g.numberOfTouches >= 2 else { return }
        if last.scale > 0 { scene.zoom(by: g.scale / last.scale, at: last.centre) }
        scene.pan(by: centre.x - last.centre.x, centre.y - last.centre.y)
        lastPinch = (g.scale, centre)
      default:
        lastPinch = nil
      }
    }

    @objc func tap(_ g: UITapGestureRecognizer) {
      scene.tap(at: g.location(in: g.view))
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
      !(g is UITapGestureRecognizer) && !(other is UITapGestureRecognizer)
    }
  }
}
