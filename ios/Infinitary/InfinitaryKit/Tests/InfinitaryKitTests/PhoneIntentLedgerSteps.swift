@testable import InfinitaryKit

/// One step of the ledger by name, for the tests that read only what the captain is told.
extension PhoneIntentLedger {
    /// Accepted on a connection no later reading is known to follow.
    mutating func accept(_ id: Int, welcome: Int = .max) { _ = step(.accepted(id, welcome: welcome)) }
    mutating func lose(_ id: Int, welcome: Int) { _ = step(.lost(id, welcome: welcome)) }
    @discardableResult
    mutating func drop(_ id: Int) -> PhoneIntent? { step(.refused(id)).first { $0.intent.id == id }?.intent }
    /// The changes a snapshot takes back, which the captain is told of.
    mutating func saw(_ snapshot: PhoneSnapshot, welcome: Int) -> [PhoneIntent] {
        step(.heard(snapshot, welcome: welcome)).filter { $0.end == .unconfirmed }.map(\.intent)
    }
}
