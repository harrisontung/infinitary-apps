import Foundation

/// The tasks' half of the intent table (src/shared/taskIntents.ts): what one reading of a task says of a press on it, and
/// the task with that press drawn over it. `Fixtures/PhoneIntents.json` is the fixture every app replays.
enum PhoneTaskPresses {
    static func evidence(_ kind: PhoneIntent.Kind, _ task: PhoneTask) -> PhoneIntentEvidence {
        let closed = task.status == "done" || task.status == "dropped"
        switch kind {
        case let .finish(_, ending, note):
            if let note, !closed { return when(task.answerNoteId != note) }
            if !closed { return .lacks }
            return task.status == ending.status && task.closedReason == ending.reason ? .holds : .void
        case .drop:
            return closed ? (task.status == "dropped" ? .holds : .void) : .lacks
        case let .pin(_, on):
            return when((task.pinnedAt != nil) == on)
        default: break
        }
        if closed { return .void }
        let attempting = task.startAttempt?.phase == "preparing" || task.startAttempt?.phase == "checking"
        let started = task.status == "active"
        switch kind {
        case let .start(_, move):
            let running = started && ["starting", "running"].contains(task.activity ?? "")
            return when(attempting || running || task.moves?[move]?.ok == false)
        case .queue:
            return when(started ? task.backlogSince == nil : attempting || task.startPolicy == "when-ready")
        case .unqueue:
            return when(started ? task.backlogSince != nil : task.startPolicy == "on-request")
        case .interrupt:
            return started ? when(task.activity != "running") : .void
        default: return .lacks
        }
    }

    private static func when(_ holds: Bool) -> PhoneIntentEvidence { holds ? .holds : .lacks }

    static func draw(_ kind: PhoneIntent.Kind, at: Double, on task: inout PhoneTask) {
        switch kind {
        case .start:
            task.startAttempt = PhoneTask.StartAttempt(phase: "preparing", since: at)
            // The host leaves the start wait out while an attempt stands (INF-2935: no wait line while Starting).
            task.queueWait = nil
            task.startNotice = nil
        case let .finish(_, ending, note):
            if note != nil { task.answerNoteId = nil; task.answerSince = nil }
            else { close(&task, ending.status, ending.reason, at) }
        case .drop:
            close(&task, "dropped", "cancelled", at)
        case .queue:
            task.startPolicy = "when-ready"
            keepOtherWaits(&task)
            task.crewFiling = nil
        case .unqueue:
            if task.status == "active" { task.backlogSince = at }
            else { task.startPolicy = "on-request"; keepOtherWaits(&task) }
        case .interrupt:
            task.activity = "stopping"
        case let .pin(_, on):
            task.pinnedAt = on ? at : nil
        default: return
        }
        // Its moves follow from its fields, so a press opens and shuts the ones the home's own rule would.
        if let home = task.moves { task.moves = moves(task, home) }
    }

    /// A closed task waits for nothing, asks nothing and moves nowhere, as the home's own reading says.
    private static func close(_ task: inout PhoneTask, _ status: String, _ reason: String, _ at: Double) {
        task.status = status; task.closedReason = reason; task.closedAt = at
        task.activity = nil
        task.flags = PhoneTask.Flags(blocked: false, held: false, needsYou: false)
        task.startNotice = nil; task.queueWait = nil
        task.waits = []; task.waitChain = nil; task.blockedBy = []; task.blockedSince = nil
        task.backlogSince = nil; task.savedPlan = nil; task.captainWait = nil
        task.answerNoteId = nil; task.answerSince = nil
        task.crewFiling = nil; task.filingNew = nil
    }

    /// What unstarted work still waits on once its wait for Start or its failed start is over: other work, or a time.
    private static func keepOtherWaits(_ task: inout PhoneTask) {
        task.waits = task.waits?.filter { $0.kind != "backlog" }
        // A failed start leads its line, so that line goes with it whatever else holds the task.
        if task.waits?.isEmpty != false || task.startNotice != nil { task.queueWait = nil }
        task.startNotice = nil
    }

    /// Which moves the task allows now (`taskMovesOf`, src/shared/taskMoves.ts), read from its own fields as the record's
    /// bar is. A move that stays as it was keeps the home's reason; one a press just shut has none to give.
    static func moves(_ task: PhoneTask, _ home: [String: PhoneMove]) -> [String: PhoneMove]? {
        if task.status == "open", task.requiredAction != nil || (task.kind == "decision" && task.waitingCardId != nil) { return home }
        guard task.kind == "work", ["open", "active", "dropped"].contains(task.status) else { return nil }
        let bar = PhoneRecord.bar(task)
        let underway = task.status == "active"
        let held = bar?.next == .starting || (task.status == "open" && task.firstmate == "handed")
        let movable = !held && (underway || (PhoneRecord.unstartedWork(task) && (task.children?.total ?? 0) == 0))
        let offered: [String: Bool] = [
            "answer-done": task.answerNoteId != nil,
            "dismiss-question": false,
            "start-task": !held && bar?.next?.move == "start-task" && bar?.blocked == false,
            "start-again": bar?.next == .startAgain,
            "start-anyway": !held && bar?.next == .startAnyway,
            "stop-task": bar?.end == .stopTask,
            "continue-task": bar?.next == .continue,
            "drop-task": bar?.end == .dropTask,
            "queue-task": movable && !underway && task.startPolicy != "when-ready",
            "unqueue-task": movable && (underway ? task.backlogSince == nil : task.startPolicy != "on-request"),
            "show-card": task.waitingCardId != nil || task.awayCardId != nil,
        ]
        return Dictionary(uniqueKeysWithValues: offered.map { move, ok in
            (move, home[move].flatMap { $0.ok == ok ? $0 : nil } ?? PhoneMove(ok: ok, text: nil))
        })
    }
}
