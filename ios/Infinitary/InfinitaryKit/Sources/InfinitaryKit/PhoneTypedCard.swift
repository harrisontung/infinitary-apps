import Foundation
import Observation

/// The card the captain is typing in, whose version stays up while a newer one waits (docs/ios.md, "A revision while you
/// type"). A revised card draws from its start, which closes the keyboard and drops the letters that follow, so the phone
/// shows the revision once the typing stops. The computer takes a press made on an earlier version of the same opening,
/// so nothing pressed on the standing version may go while a newer one waits: `takesPress` turns it into showing that one.
@MainActor @Observable public final class PhoneTypedCard {
    /// The version typed in; nil while no text box of a card is.
    public private(set) var standing: PhoneCard?
    /// A newer version of the card waits for the typing to stop.
    public private(set) var waiting = false
    /// The computer's cards as its last snapshot said, by id.
    @ObservationIgnored private var latest: [String: PhoneCard] = [:]
    /// Runs as a version that waited comes up, with its card's id.
    @ObservationIgnored var comesUp: (String) -> Void = { _ in }

    public init() {}

    /// Whether `newest` waits behind the version typed in: only a revision of the same opening does. A card that ended or
    /// opened anew under its id shows at once, and one whose face is unchanged builds nothing again.
    public static func waits(_ newest: PhoneCard, behind standing: PhoneCard) -> Bool {
        newest.id == standing.id && !standing.isPast && !newest.isPast && newest.value["ended"] == .null
            && newest.lifecycleID == standing.lifecycleID && newest.faceID != standing.faceID
    }

    /// The version of a card to show.
    public func shown(_ newest: PhoneCard) -> PhoneCard {
        guard let standing, Self.waits(newest, behind: standing) else { return newest }
        return standing
    }

    /// A text box on the drawn card took the keyboard.
    public func types(in card: PhoneCard) {
        if let standing, standing.id != card.id { stops(standing.id) }
        guard !card.isPast, standing == nil else { return }
        standing = card
        settle()
    }

    /// The typing stopped, or the card left the front: the newest version comes up.
    public func stops(_ cardID: String) {
        guard standing?.id == cardID else { return }
        let waited = waiting
        standing = nil
        waiting = false
        if waited { comesUp(cardID) }
    }

    /// Whether what the captain pressed on the drawn card may go. One pressed on a version that is no longer the newest
    /// does not, and the newest comes up in its place.
    public func takesPress(on drawn: PhoneCard) -> Bool {
        guard !drawn.isPast, let newest = latest[drawn.id],
              newest.faceID != drawn.faceID || newest.lifecycleID != drawn.lifecycleID else { return true }
        stops(drawn.id)
        return false
    }

    func cards(_ cards: [PhoneCard]) {
        latest = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        settle()
    }

    /// Follows the computer's cards: what changed without a new face is taken, and a version that may not wait ends the hold.
    private func settle() {
        guard let held = standing else { return }
        let newest = latest[held.id]
        let waits = newest.map { Self.waits($0, behind: held) } ?? false
        if !waits {
            let same = newest.map { $0.faceID == held.faceID && $0.lifecycleID == held.lifecycleID && $0.value["ended"] == .null } ?? false
            if !same { standing = nil } else if newest != held { standing = newest }
        }
        if waiting != waits { waiting = waits }
    }
}
