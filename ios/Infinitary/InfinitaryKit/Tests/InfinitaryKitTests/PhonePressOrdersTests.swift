import Testing
@testable import InfinitaryKit

/// The captain's ask that a press shows at the tap, with INF-2553's answers for a refused and a lost one, and INF-20506's
/// finding that a later line could be credited to an earlier refused one (INF-20509). Android's `PhonePressOrdersTest`
/// holds the same rules on its own ledger, and the window's are src/renderer/src/app/pressLedger.bounded.test.ts.
///
/// Bounded check, on the real ledger: every order in which presses are made, taken or refused, answered, shown and cut off
/// by one drop. The rules:
///
/// 1. A press is drawn at the tap.
/// 2. A press the computer made is never said to have been taken back, a replayed push included.
/// 3. A refused press ends as refused, whatever line came after it.
/// 4. A task press stays drawn on the row and on the open record until both show it, whichever is read first.
/// 5. Every press ends, and one whose answer was lost and that was never made says so.
///
/// Not reached: two drops, three messages at once, whose last turn holds only two, and, of two lines both lost, which one
/// the computer has: there only how many are taken back is held to be right.
struct PhonePressOrdersTests {
    private static let lines: [[PhonePressOrders.Move]] = [[.reply, .reply], [.steer, .steer], [.send, .send], [.reply, .reply, .reply], [.steer, .steer, .steer]]
    private static let tasks: [[PhonePressOrders.Move]] = [[.queue, .unqueue], [.unqueue, .queue], [.pin, .unpin], [.unpin, .pin], [.queue, .pin]]

    @Test(arguments: lines + tasks) func everyOrderKeepsTheRules(_ script: [PhonePressOrders.Move]) {
        let found = PhonePressOrders.everyOrder(script)
        #expect(found.broken == nil)
        for end in ["accepted held", "refused refused", "lost held", "lost unconfirmed"] { #expect(found.ends.contains(end)) }
    }

    /// Bounded check, on the real drawn Settings presses: every order of one or two presses, their answers, one drop and up
    /// to two readings at once. A press is drawn at the tap and until a reading asked for after its answer; a refused one
    /// never stays; the screen ends as the computer holds it; and a lost press says it was not made only when it was not.
    /// Not reached: a change made on another device meanwhile.
    @Test(arguments: [[.reviewed], [.reviewed, .standard], [.reviewed, .queued]] as [[PhoneSettingOrders.Move]])
    func everyOrderOfSettingsPressesKeepsTheRules(_ script: [PhoneSettingOrders.Move]) {
        let found = PhoneSettingOrders.everyOrder(script)
        #expect(found.broken == nil)
        for end in ["accepted, made, read", "refused, read", "lost, made, read", "lost, read"] { #expect(found.ends.contains(end)) }
    }
}
