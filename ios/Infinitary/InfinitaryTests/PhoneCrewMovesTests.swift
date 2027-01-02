import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// A task that moves between computers (docs/crew-orbits.md): the phone follows its record, lifts its wires and seats its
/// crew as the desktop's stage did, replayed from histories that stage wrote (scripts/generate-phone-scene.ts).
final class PhoneCrewMovesTests: XCTestCase {
    private typealias Row = [String: Any]
    private func readings() throws -> Row {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "PhoneCrewMoves.generated", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? Row)
    }
    private func number(_ value: Any?) -> Double { (value as? NSNumber)?.doubleValue ?? .nan }

    func testEachMoveFollowsItsRecordAsTheDesktopsDoes() throws {
        let readings = try readings()
        for seed in try XCTUnwrap(readings["seeds"] as? [[Any]]) {
            XCTAssertEqual(PhoneCrewMoves.seed(seed[0] as! String), number(seed[1]), accuracy: 1e-9)
        }
        let histories = try XCTUnwrap(readings["histories"] as? [[Row]])
        XCTAssertFalse(histories.isEmpty)
        for (h, history) in histories.enumerated() {
            var moves = PhoneCrewMoves()
            for (n, step) in history.enumerated() {
                let record = step["record"] as! Row, id = record["id"] as! String
                if let at = record["at"] as? String {
                    let said = (record["said"] as? Row).map {
                        PhoneCrewMoves.Said(from: $0["from"] as! String, to: $0["to"] as! String, moving: $0["state"] as? String == "moving")
                    }
                    moves.record(id, at: at, said: said, now: number(record["now"]), opened: record["opened"] as! Bool)
                } else { moves.forget(id) }
                moves.step(now: number(step["now"]), still: step["still"] as! Bool, elapsed: number(step["elapsed"]))
                let shown = moves.all.map { move -> String in
                    let way = moves.way(move)
                    return [move.id, move.from, move.to, move.phase.rawValue, moves.otherSeat(move.id) ?? "-"].joined(separator: " ")
                }
                let ways = moves.all.flatMap { [moves.way($0).shared, moves.way($0).thin] }
                let desktop = (step["moves"] as! [[Any]]).map { move in
                    (move[0...3].map { $0 as! String } + [move[4] as? String ?? "-"]).joined(separator: " ")
                }
                let desktopWays = (step["moves"] as! [[Any]]).flatMap { [number($0[5]), number($0[6])] }
                XCTAssertEqual(shown, desktop, "history \(h), step \(n)")
                for (way, desktop) in zip(ways, desktopWays) { XCTAssertEqual(way, desktop, accuracy: 2e-3, "history \(h), step \(n)") }
            }
        }
    }

    func testItsWiresAreWhereTheDesktopDrawsThem() throws {
        let readings = try readings()
        let samples = try XCTUnwrap(readings["wires"] as? [Row])
        XCTAssertFalse(samples.isEmpty)
        func point(_ row: Row) -> CGPoint { CGPoint(x: number(row["x"]), y: number(row["y"])) }
        func side(_ row: Row) -> PhoneCrewMoves.Side {
            .init(point: point(row), size: number(row["size"]), alpha: number(row["alpha"]), work: number(row["work"]), strength: number(row["strength"]))
        }
        func group(_ row: Row) -> PhoneCrewMoves.Group { .init(point: point(row), home: row["home"] as! Bool) }
        for sample in samples {
            let solid = try XCTUnwrap(CharacterCatalog.shared.solids[sample["tier"] as! String]), times = sample["move"] as! Row
            let move = PhoneCrewMoves.Move(id: "crew-1", from: "a", to: "b", phase: PhoneCrewMoves.Phase(rawValue: sample["phase"] as! String)!,
                                           askedAt: number(times["askedAt"]), crossAt: number(times["crossAt"]), endAt: number(times["endAt"]))
            let src = side(sample["src"] as! Row), to = group(sample["to"] as! Row), now = number(sample["now"]), still = sample["still"] as! Bool
            let shared = number(sample["shared"])
            let hop = PhoneCrewMoves.hop(move, toward: PhoneCrewMoves.unit(src.point, to.point), now: now, still: still)
            let drawn = PhoneCrewMoves.wires(solid, .init(move: move, way: .init(shared: shared, thin: shared), spin: 0.7, from: group(sample["from"] as! Row), to: to,
                                                          hop: hop, now: now, still: still), src: src, dst: side(sample["dst"] as! Row))
            let name = "\(sample["tier"]!) \(sample["phase"]!) at \(now)"
            same(drawn.strokes.map { [$0.a.x, $0.a.y, $0.b.x, $0.b.y, $0.heat, $0.glow, $0.alpha, $0.width] }, sample["strokes"], name)
            same(drawn.dots.map { [$0.at.x, $0.at.y, $0.r, $0.heat, $0.alpha] }, sample["dots"], name)
        }
        for sample in try XCTUnwrap(readings["hops"] as? [Row]) {
            let move = PhoneCrewMoves.Move(id: "crew-2", from: "a", to: "b", phase: .waiting, askedAt: 0, crossAt: 0, endAt: 0)
            let hop = PhoneCrewMoves.hop(move, toward: CGPoint(x: 1, y: 0), now: number(sample["now"]), still: sample["still"] as! Bool)
            let out = sample["out"] as? [Double]
            XCTAssertEqual(hop == nil, out == nil)
            if let hop, let out { same([(0..<12).map { PhoneCrewMoves.hopAt(hop, $0, 12) }], [out], "hops at \(sample["now"]!)") }
        }
    }
    private func same(_ shown: [[Double]], _ desktop: Any?, _ name: String) {
        let desktop = (desktop as? [[Any]] ?? []).map { $0.map(number) }
        XCTAssertEqual(shown.count, desktop.count, name)
        for (a, b) in zip(shown, desktop) {
            XCTAssertTrue(a.count == b.count && zip(a, b).allSatisfy { abs($0 - $1) < 2e-3 }, "\(name): \(a) is not \(b)")
        }
    }

    /// Each crewmate is drawn once, or as one pair of halves while its work crosses, whole only in the group its record
    /// names, and a move that ended leaves nothing behind: no wire, no seat and no name.
    @MainActor func testWholeBoardsAreDrawnAsTheDesktopDrewThem() throws {
        let boards = try XCTUnwrap(readings()["boards"] as? [Row])
        XCTAssertFalse(boards.isEmpty)
        for (b, reading) in boards.enumerated() {
            let presence = try JSONDecoder().decode([PhoneComputerPresence].self, from: JSONSerialization.data(withJSONObject: reading["devices"]!))
            let motion = PhoneSceneMotion(), cache = PhoneSceneRoster.Cache()
            for (n, step) in (reading["steps"] as! [Row]).enumerated() {
                let board = try self.board(step["rows"] as! [Row], seq: n + 1)
                let roster = cache.read(board: board, presence: presence, homeName: "Mac", inReach: true, generation: 1, revision: n)
                for frame in step["frames"] as! [Row] {
                    let name = "board \(b), step \(n), at \(frame["now"]!)", drawn = motion.frame(roster: roster, now: number(frame["now"]) / 1000, settled: false)
                    let live = drawn.glyphs.filter { roster.order[$0.task.id] != nil }
                    XCTAssertEqual(live.map(\.task.id).sorted(), roster.tasks.map(\.id).sorted(), name)
                    XCTAssertEqual(Set(live.filter(\.crossing).map(\.task.id)), Set(drawn.moves.map(\.id)), name)
                    let moves = Dictionary(uniqueKeysWithValues: drawn.moves.map { ($0.id, $0.drawing.move) })
                    let shown = Dictionary(uniqueKeysWithValues: live.map { glyph -> (String, [String]) in
                        let move = moves[glyph.task.id]
                        return (glyph.task.id, move.map { ["halves", glyph.group, $0.from, $0.to] } ?? [glyph.hop == nil ? "whole" : "hops", glyph.group])
                    })
                    XCTAssertEqual(shown, frame["drawn"] as? [String: [String]], name)
                    if let names = frame["names"] as? [String] { XCTAssertEqual(roster.computers.dropFirst().map(\.name).sorted(), names.sorted(), name) }
                }
            }
        }
    }
    private func board(_ rows: [Row], seq: Int) throws -> PhoneBoard {
        let names = ["studio": "Studio", "cloud:e2b": "E2B"]
        let tasks = rows.map { row -> Row in
            let id = row["id"] as! String, at = row["at"] as! String
            var task: Row = ["id": id, "key": "INF-\(id)", "projectId": "web", "kind": "work", "title": "Work \(id)", "status": "active", "createdAt": 0.0,
                             "blockedBy": [String](), "activity": "running", "tier": row["tier"] ?? "high"]
            if at.hasPrefix("cloud:") { task["sandbox"] = ["provider": String(at.dropFirst(6))] } else if at != "this-mac" { task["executionDeviceId"] = at }
            if let move = row["move"] as? Row, let to = move["to"] as? String {
                task["crewMove"] = move; task["computerMove"] = ["to": names[to] ?? to]
            }
            return task
        }
        let json: Row = ["seq": seq, "links": [Row](), "tasks": tasks, "projects": [["id": "web", "name": "web", "repo": ["name": "web", "kind": "git"]]]]
        return try JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: json))
    }

    /// Each state as this device draws it, and the words its summary and its accessible name say. Pictures are kept.
    @MainActor func testEachStateIsDrawnAndSaid() throws {
        let presence = try JSONDecoder().decode([PhoneComputerPresence].self, from: Data(#"[{"id":"studio","name":"Studio","inReach":true}]"#.utf8))
        let to: Row = ["from": "this-mac", "to": "studio"], cloud: Row = ["from": "this-mac", "to": "cloud:e2b"]
        let rows: (Row?) -> [Row] = { move in
            [["id": "stays", "at": "this-mac"], ["id": "other", "at": "studio", "tier": "low"]]
                + [(["id": "goes", "at": "this-mac", "tier": "medium"] as Row).merging(move.map { ["move": $0] } ?? [:]) { $1 }]
        }
        let states: [(name: String, move: Row?, words: String?)] = [
            ("none", nil, nil), ("waiting", to.merging(["state": "waiting"]) { $1 }, "waiting to move to Studio"),
            ("crossing", to.merging(["state": "moving"]) { $1 }, "moving to Studio"), ("to-sandbox", cloud.merging(["state": "moving"]) { $1 }, "moving to E2B"),
        ]
        for state in states {
            let board = try board(rows(state.move), seq: 1), task = try XCTUnwrap(board.tasks.first { $0.id == "goes" })
            XCTAssertEqual(task.moveWords(home: "Mac"), state.words, state.name)
            let roster = PhoneSceneRoster(board: board, presence: presence, homeName: "Mac", inReach: true, generation: 1)
            for still in [false, true] {
                let motion = PhoneSceneMotion(), now = still ? 0 : 3.1
                if !still { _ = motion.frame(roster: roster, now: 0, settled: false) }
                let frame = motion.frame(roster: roster, now: now, settled: still)
                for theme in [ColorScheme.dark, .light] {
                    let cache = CharacterPainter.Cache()
                    try keep("crew-move-\(state.name)-\(still ? "still-" : "")\(theme == .dark ? "dark" : "light")", size: CGSize(width: roster.width, height: roster.height), theme: theme, ZStack {
                        Canvas { context, _ in
                            PhoneCrewPainter.draw(frame, roster: roster, now: now, still: still, in: &context, palette: cache.palette(context.environment))
                            var center = context; center.translateBy(x: roster.homeX - 140, y: roster.height / 2 - 140)
                            CharacterPainter.draw(.still(.idle, at: 0), in: &center, size: CGSize(width: 280, height: 280), cache: cache)
                        }
                        PhoneSceneControls(roster: roster, crew: motion, state: .idle, observed: true, offset: .zero, scale: 1,
                                           preview: .constant(nil), computerPreview: .constant(nil), previewComputer: .constant(nil))
                    })
                }
            }
        }
    }
    @MainActor private func keep(_ name: String, size: CGSize, theme: ColorScheme, _ content: some View) throws {
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = theme == .dark ? .dark : .light
        window.rootViewController = UIHostingController(rootView: content.frame(width: size.width, height: size.height)
            .background(PhoneTheme.background).ignoresSafeArea().environment(\.colorScheme, theme))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()
        let picture = XCTAttachment(image: window.picture().image)
        picture.name = name; picture.lifetime = .keepAlways; add(picture)
    }
}
