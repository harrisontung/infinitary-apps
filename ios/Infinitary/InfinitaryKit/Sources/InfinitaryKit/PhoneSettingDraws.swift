/// The Settings presses drawn before the computer answered them, over the readings they change. A press is drawn again
/// over every newer reading until one that began after its answer is kept, which already holds it.
struct PhoneSettingDraws<Reading: Hashable> {
    typealias Draw = (PhoneJSON) -> PhoneJSON
    private enum State { case sent, answered(Int), lost(Int) }
    private struct Press { let id: Int; let reading: Reading; let draw: Draw; var state = State.sent }

    private var presses: [Press] = []
    /// Orders presses, answers and the starts of readings; a reading is asked for well before it comes.
    private var clock = 0
    private var newest: [Reading: Int] = [:]

    /// The start of one reading, or the id of one press.
    mutating func tick() -> Int { clock += 1; return clock }

    mutating func press(_ reading: Reading, _ draw: @escaping Draw) -> Int {
        let id = tick()
        presses.append(Press(id: id, reading: reading, draw: draw))
        return id
    }

    mutating func answered(_ id: Int) { let at = tick(); set(id, .answered(at)) }
    /// Its answer was lost, so only a reading that begins from here on can say whether the computer made it.
    mutating func lost(_ id: Int) { let at = tick(); set(id, .lost(at)) }
    mutating func refused(_ id: Int) { presses.removeAll { $0.id == id } }

    private mutating func set(_ id: Int, _ state: State) {
        if let place = presses.firstIndex(where: { $0.id == id }) { presses[place].state = state }
    }

    /// What a reading that came means: whether to keep it, which one that began before the kept one is not, and whether
    /// it shows that the computer never made a press whose answer was lost.
    mutating func read(_ reading: Reading, begun: Int, _ answer: PhoneJSON) -> (keep: Bool, unmade: Bool) {
        guard begun > newest[reading] ?? 0 else { return (false, false) }
        newest[reading] = begun
        var unmade = false, over: Set<Int> = []
        for (place, press) in presses.enumerated() where press.reading == reading {
            switch press.state {
            case .sent: break
            case .answered(let at): if at < begun { over.insert(press.id) }
            case .lost(let at):
                guard at < begun else { break }
                over.insert(press.id)
                // A later press that settles the same field leaves nothing to tell of this one.
                let later = presses[(place + 1)...].filter { $0.reading == reading }
                if later.reduce(press.draw(answer), { $1.draw($0) }) != later.reduce(answer, { $1.draw($0) }) { unmade = true }
            }
        }
        presses.removeAll { over.contains($0.id) }
        return (true, unmade)
    }

    func over(_ answer: PhoneJSON, _ reading: Reading) -> PhoneJSON {
        presses.reduce(answer) { $1.reading == reading ? $1.draw($0) : $0 }
    }
}

/// What each drawn Settings press changes in the computer's answer, as its own window draws it
/// (src/renderer/src/settings/automationPresses.ts and projectPresses.ts).
enum PhoneSettingPresses {
    /// Pause or Resume. A paused rule looks for nothing, so it has no next run and no failing look; a resumed one's next
    /// run stays the computer's to say.
    static func rule(_ id: String, _ action: String) -> (PhoneJSON) -> PhoneJSON {
        { $0.patching("rules") { $0["id"].text != id ? $0 : action == "pause" ? paused($0) : $0.with("state", .string("enabled")) } }
    }

    static func pauseAll(_ list: PhoneJSON) -> PhoneJSON {
        list.patching("rules") { $0["state"].text == "enabled" ? paused($0) : $0 }
    }

    /// One standing choice of a project, kept under the name it is sent by.
    static func project(_ id: String, _ patch: PhoneJSON) -> (PhoneJSON) -> PhoneJSON {
        { repos in
            guard case .object(let changes) = patch else { return repos }
            return .array(repos.list.map { repo in repo["id"].text != id ? repo : changes.reduce(repo) { $0.with($1.key, $1.value) } })
        }
    }

    private static func paused(_ rule: PhoneJSON) -> PhoneJSON {
        rule.with("state", .string("paused")).with("nextFire", .null).with("failing", nil)
    }
}

private extension PhoneJSON {
    /// The object with a field set, or gone for nil. A field that already reads this way is left as sent, since the
    /// computer leaves some empty ones out.
    func with(_ key: String, _ value: PhoneJSON?) -> PhoneJSON {
        guard case .object(var fields) = self, self[key] != value ?? .null else { return self }
        fields[key] = value
        return .object(fields)
    }

    func patching(_ key: String, _ change: (PhoneJSON) -> PhoneJSON) -> PhoneJSON {
        guard case .object(var fields) = self, case .array(let rows)? = fields[key] else { return self }
        fields[key] = .array(rows.map(change))
        return .object(fields)
    }
}
