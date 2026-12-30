import CryptoKit
import Foundation

/// One sign-in. Google's or Apple's page is given only the challenge, and its code works only
/// together with the verifier, which never leaves the app until the end.
struct SignInAttempt: Sendable {
  let verifier: String
  var challenge: String { Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8)))) }

  init(verifier: String? = nil) {
    var random = SystemRandomNumberGenerator()
    self.verifier = verifier ?? Self.base64URL(Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &random) }))
  }

  private static func base64URL(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  /// The code at the end of Google's page.
  static func code(from page: URL) throws -> String {
    let items = URLComponents(url: page, resolvingAgainstBaseURL: false)?.queryItems ?? []
    if let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty { return code }
    switch items.first(where: { $0.name == "error" })?.value {
    case "cancelled": throw SignInError.cancelled
    case "uninvited": throw SignInError.uninvited
    case "expired": throw SignInError.expired
    default: throw SignInError.failed
    }
  }
}

enum SignInError: LocalizedError {
  /// `uninvited` is the private test copy turning away an account that isn’t on its list.
  case cancelled, expired, failed, uninvited
  var errorDescription: String? {
    switch self {
    case .cancelled: "Sign-in was cancelled. You can try again whenever you like."
    case .expired: "That sign-in took too long. Please sign in again."
    case .failed: "We couldn’t sign you in. Please try again. If it keeps happening, contact support from Settings."
    case .uninvited: "This account can’t use the test site. Only invited accounts can sign in here. Use a different Google or Apple account."
    }
  }
}
