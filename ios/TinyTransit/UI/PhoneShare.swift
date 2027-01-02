import SwiftUI
import UIKit

/// "Watch My Train" under its heading: one link to the ride, to make, copy, look at and end.
struct PhoneShare: View {
  let share: RideShare
  /// None while there is no word of the ride's vehicle.
  let ride: SharedRide?
  let now: Double
  /// Moves VoiceOver on, as the button that was pressed is now another.
  let focus: (String) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      words("Anyone with the link can follow this trip. Your name and location stay private. Sharing ends on arrival, when you revoke it or after two hours, whichever comes first.")
      if let link = share.link(at: now) {
        words("Sharing to \(link.stop) · Ends by \(clockAndHalf(link.made.expiresAt))")
        PhoneAction("Copy existing link", id: "phone-copy") {
          UIPasteboard.general.string = share.address(link.made).absoluteString
          // Pressed again, the words stay the same, so nothing else would say them.
          if share.said == "Link copied" { AccessibilityNotification.Announcement(share.said).post() }
          share.copied()
        }
        said
        recipient(share.address(link.made))
        PhoneAction(share.busy == .ending ? "Revoking…" : "Revoke link", kind: .grave, id: "phone-revoke") {
          Task {
            await share.revoke(at: now)
            if share.said.isEmpty { focus("title") }
          }
        }
        .opacity(share.busy == .ending ? 0.6 : 1)
      } else if let ride {
        PhoneAction(share.busy == .making ? "Creating…" : "Create ride link", id: "phone-link") {
          let start = Date.now, now = now
          Task {
            await share.make(ride) { now + Date.now.timeIntervalSince(start) }
            if share.said == "Link ready" { focus("title") }
          }
        }
        .opacity(share.busy == .making ? 0.6 : 1)
        said
      } else {
        words("This ride can’t be shared right now. Sharing is for Muni and BART, once your trip shows a live vehicle.")
      }
    }
    .onChange(of: share.said) { _, said in if !said.isEmpty { AccessibilityNotification.Announcement(said).post() } }
    .task {
      // A link whose ride has ended meanwhile isn't offered again.
      while !Task.isCancelled {
        await share.check(at: now)
        try? await Task.sleep(for: .seconds(60))
      }
    }
  }

  private func words(_ text: String) -> some View {
    Text(text).phoneType(15.5).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true).padding(.vertical, 8)
  }

  @ViewBuilder private var said: some View {
    if !share.said.isEmpty {
      Text(share.said).phoneType(15, .semibold).fixedSize(horizontal: false, vertical: true).padding(.vertical, 6).accessibilityIdentifier("phone-said")
    }
  }

  private func recipient(_ address: URL) -> some View {
    Link(destination: address) {
      HStack(spacing: 13) {
        Image(systemName: "eye").phoneType(18, .semibold).foregroundStyle(PhoneTheme.action).frame(minWidth: 22).accessibilityHidden(true)
        Text("View as recipient").phoneType(17, .bold, tight: 0.019).foregroundStyle(PhoneTheme.ink).frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron).accessibilityHidden(true)
      }
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, minHeight: 64)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .overlay(alignment: .bottom) { PhoneTheme.rule.frame(height: 1) }
    .accessibilityIdentifier("phone-recipient")
  }
}

/// Keeps the links with the trip: they end with its ride, and the server hears of it when it can.
struct PhoneShareChanges: ViewModifier {
  let share: RideShare
  /// The app is open, and the trip under way is known.
  let awake: Bool
  /// The phone's new home is shown, which alone has the row for sharing.
  let asks: Bool
  /// It is known which trip is under way, if any.
  let known: Bool
  let ride: String?
  @Binding var page: PhoneTripPage
  let now: () -> Double
  @Environment(\.openURL) private var openURL

  private struct Ride: Equatable {
    let known: Bool
    let id: String?
  }

  func body(content: Content) -> some View {
    content
      .onChange(of: Ride(known: known, id: ride), initial: true) { _, ride in if ride.known { share.moved(to: ride.id) } }
      .onChange(of: page) { _, page in if page == .share { share.opened() } }
      .task(id: Asks(awake: awake, trip: asks && ride != nil)) {
        guard awake else { return }
        while !Task.isCancelled {
          await share.retry(at: now())
          if asks, ride != nil { await share.askIfOn(at: now()) }
          try? await Task.sleep(for: .seconds(60))
        }
      }
      .alert("Link revoked", isPresented: Binding(get: { share.ended != nil }, set: { if !$0 { share.ended = nil } }), presenting: share.ended) { address in
        Button("Check ended link") { openURL(address) }
        Button("Done", role: .cancel) {}
      } message: { _ in Text("Recipients can no longer follow this trip.") }
  }

  private struct Asks: Equatable { let awake, trip: Bool }
}
