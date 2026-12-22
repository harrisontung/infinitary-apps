import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// The captain's full-screen cards (`docs/ios.md`, "Reading a card nearly full screen"): on an upright iPhone the
/// pager's pill stands at the left of the bottom row beside a narrower message box, and once reading steps the row aside
/// the card runs to 8 points above the screen's edge while the row stands past it. The frames come from the shipped
/// layout drawn at an iPhone 16 Pro's 393 by 852 points, its room the screen less the 59-point top and 34-point bottom
/// safe areas, the room the workspace gives the layout.
@MainActor final class PhoneFullScreenLayoutTests: XCTestCase {
    @MainActor @Observable final class Frames {
        var stage = CGRect.zero
        var composer = CGRect.zero
        var pager = CGRect.zero
    }

    private let width: CGFloat = 393, room: CGFloat = 852 - 59 - 34, bottomSafe: CGFloat = 34
    /// A one-line message box with its 8-point gaps above and below, and the pill's chevrons around a count.
    private let boxHeight: CGFloat = 64, pill = CGSize(width: 120, height: 48)
    /// What the workspace hands the layout as the row's travel: the row and the bottom safe area, less the card's
    /// 8 points (`PhoneMessageContext.chromeSpan`).
    private var span: CGFloat { boxHeight + bottomSafe - 8 }

    private func drawn(hidden: Bool, ride: CGFloat = 0, slides: Bool = true, size: CGSize? = nil, span: CGFloat? = nil) async throws -> Frames {
        let frames = Frames()
        let width = size?.width ?? self.width, room = size?.height ?? self.room
        let view = PhonePagesLayout(pages: .column, besideRow: true, chromeHidden: hidden, chromeRide: ride,
                                    chromeSpan: span ?? self.span, slides: slides) {
            Color.clear
                .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { frames.stage = $0 }
                .layoutValue(key: PhonePagesRole.self, value: .stage)
            Color.clear.frame(height: boxHeight)
                .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { frames.composer = $0 }
                .layoutValue(key: PhonePagesRole.self, value: .composer)
            Color.clear.frame(width: pill.width, height: pill.height)
                .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { frames.pager = $0 }
                .layoutValue(key: PhonePagesRole.self, value: .pager)
        }.frame(width: width, height: room).ignoresSafeArea()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: width, height: room)
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        var deadline = PhoneWaitDeadline(10)
        while frames.composer.isEmpty || frames.stage.isEmpty || frames.pager.isEmpty {
            if deadline.expired() { throw PhoneError.refused("The layout never placed the stage, the box and the pill.") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
        return frames
    }

    func testThePillStandsBesideANarrowerBoxAtRest() async throws {
        let rest = try await drawn(hidden: false)
        XCTAssertEqual(rest.pager.minX, 16, accuracy: 0.5, "The pill keeps the 16-point gutter")
        XCTAssertEqual(rest.pager.maxY, room - 8, accuracy: 0.5, "The pill sits 8 points above the room's foot")
        // The box keeps its own 16-point gutters, so its capsule starts 8 points after the pill.
        XCTAssertEqual(rest.composer.minX + 16, rest.pager.maxX + 8, accuracy: 0.5)
        XCTAssertEqual(rest.composer.maxX, width, accuracy: 0.5)
        XCTAssertEqual(rest.composer.maxY, room, accuracy: 0.5)
        XCTAssertEqual(rest.stage.minY, 0, accuracy: 0.5)
        XCTAssertEqual(rest.stage.maxY, room - boxHeight, accuracy: 0.5, "The card ends where the row starts")
    }

    func testReadingRunsTheCardTo8PointsAboveTheScreensEdge() async throws {
        let hidden = try await drawn(hidden: true)
        XCTAssertEqual(hidden.stage.maxY, room + bottomSafe - 8, accuracy: 0.5, "The card reaches 8 points above the edge")
        XCTAssertGreaterThanOrEqual(hidden.composer.minY, room + bottomSafe - 0.5, "The box stands past the screen's edge")
        XCTAssertGreaterThanOrEqual(hidden.pager.minY, room + bottomSafe - 0.5, "The pill stands past the screen's edge")
        XCTAssertEqual(hidden.composer.minX + 16, hidden.pager.maxX + 8, accuracy: 0.5, "The row keeps its shape aside")
    }

    func testTheRowRidesBackInAtTheEndOfTheWords() async throws {
        let rest = try await drawn(hidden: false)
        let halfway = try await drawn(hidden: true, ride: 0.5)
        let back = try await drawn(hidden: true, ride: 1)
        let away = try await drawn(hidden: true)
        XCTAssertEqual(back.composer.minY, rest.composer.minY, accuracy: 0.5, "Ridden all the way in, the box is in place")
        XCTAssertEqual(back.pager.minY, rest.pager.minY, accuracy: 0.5)
        XCTAssertEqual(halfway.composer.minY, (rest.composer.minY + away.composer.minY) / 2, accuracy: 0.5,
                       "The row follows the ride")
        XCTAssertEqual(back.stage.maxY, away.stage.maxY, accuracy: 0.5, "The card's frame stays still as the row rides")
    }

    func testWithReduceMotionTheRowStaysWhereItIs() async throws {
        let rest = try await drawn(hidden: false)
        let still = try await drawn(hidden: true, slides: false)
        XCTAssertEqual(still.composer.minY, rest.composer.minY, accuracy: 0.5, "The row fades in place instead")
        XCTAssertEqual(still.pager.minY, rest.pager.minY, accuracy: 0.5)
        XCTAssertEqual(still.stage.maxY, room + bottomSafe - 8, accuracy: 0.5)
    }

    /// The plan: an iPhone on its side takes the same rule. Drawn at the same phone on its side, 852 by 393 points, its
    /// room less the 21-point bottom safe area, the pill and the box share the row and hiding runs the card past it.
    func testOnItsSideThePhoneKeepsTheRow() async throws {
        let size = CGSize(width: 852 - 2 * 59, height: 393 - 21)
        let sideSpan = boxHeight + 21 - 8
        let rest = try await drawn(hidden: false, size: size, span: sideSpan)
        XCTAssertEqual(rest.pager.minX, 16, accuracy: 0.5, "The pill keeps the 16-point gutter on its side")
        XCTAssertEqual(rest.composer.minX + 16, rest.pager.maxX + 8, accuracy: 0.5, "The box starts 8 points after the pill")
        XCTAssertEqual(rest.composer.maxY, size.height, accuracy: 0.5)
        let hidden = try await drawn(hidden: true, size: size, span: sideSpan)
        XCTAssertEqual(hidden.stage.maxY, rest.stage.maxY + sideSpan, accuracy: 0.5, "Hidden, the card runs the row's room further")
        XCTAssertGreaterThanOrEqual(hidden.composer.minY, size.height, "Hidden, the row stands past the room's foot")
    }
}
