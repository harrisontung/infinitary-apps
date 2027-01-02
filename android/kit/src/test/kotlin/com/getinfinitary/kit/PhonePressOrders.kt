package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * Runs every order of a world's steps, each path from its start since a ledger here is changed in place, and answers how
 * the orders ended and the first broken rule with its path.
 */
internal class EveryOrder<World, Step>(
    private val start: () -> World,
    private val steps: (World) -> List<Step>,
    private val take: (World, Step) -> String?,
    private val atRest: (World) -> Pair<List<String>, String?>,
) {
    var orders = 0
        private set
    val ends = sortedSetOf<String>()
    var broken: String? = null
        private set

    fun run() = apply { explore(emptyList()) }

    private fun explore(path: List<Step>) {
        val world = start()
        for (step in path) take(world, step)?.let { broken = "$it\n$path"; return }
        val next = steps(world)
        if (next.isEmpty()) {
            orders += 1
            val (how, wrong) = atRest(world)
            ends += how
            if (wrong != null) broken = "$wrong\n$path"
        }
        for (step in next) {
            explore(path + step)
            if (broken != null) return
        }
    }
}

/**
 * The computer and the connection to it, as the ledger's bounded check drives them. It takes presses in the order they
 * were sent and may refuse any; its pushes land in the order it sent them, and the newer of two that wait may land alone;
 * a task's record is read on its own, so it may land before the row's; an answer lands before or after any push. A drop
 * loses the answers under way and the presses not taken. The welcome after it replays the pushes that waited, and the
 * phone then reads the target again. The iPhone's `PhonePressOrders.swift` is the same.
 */
internal class PhonePressOrders(private val script: List<Move>) {
    enum class Move { Reply, Steer, Send, Queue, Unqueue, Pin, Unpin }
    sealed interface Step {
        data object Press : Step
        data object Take : Step
        data object Refuse : Step
        data object Land : Step
        data object LandRecord : Step
        data object LandNewest : Step
        data class Answer(val id: Int) : Step
        data object Drop : Step
        data object Back : Step
        data class Wait(val id: Int) : Step
    }
    enum class Heard { Accepted, Refused, Lost }
    class Pressed(val id: Int, val move: Move) {
        var made = false
        var heard: Heard? = null
        var end: IntentEnd? = null
    }

    /** What the computer holds: the captain's lines, by press, and one task. */
    private data class Holding(val lines: List<Int> = emptyList(), val policy: String = "on-request", val pinned: Boolean = false)
    /** A task shows on its row and on its open record, which come apart. */
    private class Push(val holding: Holding, val record: Boolean, val replayed: Boolean = false)

    private val ledger = PhoneIntentLedger()
    private val pressed = mutableListOf<Pressed>()
    private var home = Holding(policy = if (script[0] == Move.Unqueue) "when-ready" else "on-request", pinned = script[0] == Move.Unpin)
    private var row = home
    private var record = home
    private val pushes = ArrayDeque<Push>()
    private val going = ArrayDeque<Int>()
    private val answers = mutableListOf<Pair<Int, Boolean>>()
    private var linked = true
    private var dropped = false
    private var welcome = 1

    private val isTask get() = !isLine(script[0])

    init {
        ledger.recordOpened("t")
        if (isTask) {
            step(PhoneIntentLedger.Event.Heard(snapshot(Push(row, record = false)), welcome))
            step(PhoneIntentLedger.Event.Heard(snapshot(Push(record, record = true)), welcome))
        }
    }

    // What the computer writes

    private fun words(press: Int) = "Count the buoys again ($press)"

    private fun thread(holding: Holding): JsonElement = PhoneJson.obj(
        "cardId" to JsonPrimitive("c"),
        "messages" to JsonArray(holding.lines.map {
            PhoneJson.obj("who" to JsonPrimitive("captain"), "text" to JsonPrimitive(words(it)), "at" to JsonPrimitive(1))
        }),
    )

    private fun crew(holding: Holding) = PhoneCrew("t", 0, holding.lines.map {
        PhoneCrew.Line(id = "line-$it", kind = "sent", text = words(it), from = "captain")
    }, "1")

    private fun turn(holding: Holding): JsonElement {
        val rounds = listOf(0) + holding.lines
        fun round(at: Int) = listOf("you" to JsonPrimitive(words(rounds[at])), "askId" to JsonPrimitive("ask-${rounds[at]}"))
        val previous = if (rounds.size > 1) listOf("previous" to PhoneJson.obj(*round(rounds.size - 2).toTypedArray())) else emptyList()
        return PhoneJson.obj(*(round(rounds.size - 1) + previous).toTypedArray())
    }

    private fun json(holding: Holding): JsonElement = PhoneJson.obj(
        "id" to JsonPrimitive("t"), "projectId" to JsonPrimitive("p-harbor"), "key" to JsonPrimitive("HAR-1"),
        "kind" to JsonPrimitive("work"), "status" to JsonPrimitive("open"), "title" to JsonPrimitive("Chart the northern entrance"),
        "blockedBy" to JsonArray(emptyList()), "createdAt" to JsonPrimitive(1_791_200_000_000), "startPolicy" to JsonPrimitive(holding.policy),
        *(if (holding.pinned) arrayOf("pinnedAt" to JsonPrimitive(1)) else emptyArray()),
    )

    private fun task(holding: Holding) = PhoneTask.read(json(holding))

    private fun snapshot(push: Push): PhoneSnapshot = when (script[0]) {
        Move.Reply -> PhoneSnapshot.Thread("c", thread(push.holding))
        Move.Steer -> PhoneSnapshot.Crew(crew(push.holding))
        Move.Send -> PhoneSnapshot.Turn(turn(push.holding))
        else -> if (push.record) PhoneSnapshot.Task(json(push.holding))
        else PhoneSnapshot.Board(PhoneBoard(1, listOf(task(push.holding)), emptyList()))
    }

    private fun tell() {
        pushes += Push(home, record = false)
        if (isTask) pushes += Push(home, record = true)
    }

    /** The oldest reading of the record that waits, or -1. */
    private val nextRecord get() = pushes.indexOfFirst { it.record }

    // The phone

    /** The lines the phone draws, the computer's and its own, by their words. */
    private fun shownLines(): List<String?> = when (script[0]) {
        Move.Reply -> PhoneIntentFold.threads(mapOf("c" to thread(row)), ledger.drawn).getValue("c")["messages"].list.map { it["text"].text }
        Move.Steer -> PhoneIntentFold.crew(crew(row), ledger.drawn).lines.map { it.text }
        // The strip holds the newest message and the one before it.
        Move.Send -> PhoneIntentFold.lastTurn(turn(row), ledger.drawn).let { listOf(it["previous"]["you"].text, it["you"].text) }
        else -> emptyList()
    }

    /** Whether the row and the record both show what a task press did. */
    private fun shows(move: Move): Boolean = listOf(row, record).all { held ->
        val task = PhoneIntentFold.task(task(held), ledger.drawn)
        when (move) {
            Move.Queue -> task.startPolicy == "when-ready"
            Move.Unqueue -> task.startPolicy == "on-request"
            Move.Pin -> task.pinnedAt != null
            Move.Unpin -> task.pinnedAt == null
            else -> true
        }
    }

    private fun kind(move: Move, press: Int): PhoneIntent.Kind = when (move) {
        Move.Reply -> PhoneIntent.Kind.Reply("c", words(press),
            PhoneIntentLedger.captainMessages(PhoneIntentFold.threads(mapOf("c" to thread(row)), ledger.drawn)["c"]))
        Move.Steer -> PhoneIntent.Kind.Steer("t", words(press), PhoneIntentLedger.captainSteers(PhoneIntentFold.crew(crew(row), ledger.drawn)))
        Move.Send -> PhoneIntent.Kind.Send(words(press), TurnMark.of(turn(row)))
        Move.Queue -> PhoneIntent.Kind.Queue("t")
        Move.Unqueue -> PhoneIntent.Kind.Unqueue("t")
        Move.Pin -> PhoneIntent.Kind.Pin("t", true)
        Move.Unpin -> PhoneIntent.Kind.Pin("t", false)
    }

    /** What can come next. The accepted wait passes only once everything has landed, as its 15 seconds outlast a push. */
    fun steps(): List<Step> {
        if (!linked) return listOf(Step.Back)
        val steps = mutableListOf<Step>()
        // The screen offers no press its task already reads as.
        if (pressed.size < script.size && (isLine(script[pressed.size]) || !shows(script[pressed.size]))) steps += Step.Press
        if (going.isNotEmpty()) { steps += Step.Take; steps += Step.Refuse }
        if (pushes.isNotEmpty()) steps += Step.Land
        if (nextRecord > 0) steps += Step.LandRecord
        if (pushes.none { it.replayed } && pushes.groupBy { it.record }.values.any { it.size > 1 }) steps += Step.LandNewest
        answers.forEach { steps += Step.Answer(it.first) }
        if (!dropped && (going.isNotEmpty() || answers.isNotEmpty())) steps += Step.Drop
        if (steps.isEmpty()) ledger.intents.firstOrNull { it.state == PhoneIntent.State.Accepted && !it.due }?.let { steps += Step.Wait(it.id) }
        return steps
    }

    private fun step(event: PhoneIntentLedger.Event) {
        for (ended in ledger.step(event)) pressed.firstOrNull { it.id == ended.intent.id }?.end = ended.end
    }

    private fun hear(id: Int, heard: Heard) {
        pressed.first { it.id == id }.heard = heard
        step(when (heard) {
            Heard.Accepted -> PhoneIntentLedger.Event.Accepted(id, welcome)
            Heard.Refused -> PhoneIntentLedger.Event.Refused(id)
            Heard.Lost -> PhoneIntentLedger.Event.Lost(id, welcome)
        })
    }

    private fun land(push: Push) {
        if (push.record) record = push.holding else row = push.holding
        step(PhoneIntentLedger.Event.Heard(snapshot(push), if (push.replayed) PhoneIntentLedger.REPLAYED else welcome))
    }

    /** Takes one step, and answers what broke a rule on the way. */
    fun take(next: Step): String? {
        when (next) {
            Step.Press -> {
                val move = script[pressed.size]
                val press = pressed.size + 1
                val id = ledger.add(kind(move, press))
                pressed += Pressed(id, move); going += id
                if (if (isLine(move)) words(press) !in shownLines() else !shows(move)) return "$move $press was not drawn at the tap"
            }
            Step.Take -> {
                val id = going.removeFirst()
                val one = pressed.first { it.id == id }
                one.made = true
                home = when (one.move) {
                    Move.Queue -> home.copy(policy = "when-ready")
                    Move.Unqueue -> home.copy(policy = "on-request")
                    Move.Pin -> home.copy(pinned = true)
                    Move.Unpin -> home.copy(pinned = false)
                    else -> home.copy(lines = home.lines + (pressed.indexOf(one) + 1))
                }
                answers += id to true; tell()
            }
            Step.Refuse -> answers += going.removeFirst() to false
            Step.Land -> land(pushes.removeFirst())
            Step.LandRecord -> land(pushes.removeAt(nextRecord))
            Step.LandNewest -> {
                val last = listOfNotNull(pushes.lastOrNull { !it.record }, pushes.lastOrNull { it.record })
                pushes.clear()
                last.forEach(::land)
            }
            is Step.Answer -> {
                val answer = answers.first { it.first == next.id }
                answers -= answer
                hear(next.id, if (answer.second) Heard.Accepted else Heard.Refused)
            }
            Step.Drop -> {
                linked = false; dropped = true
                val lost = answers.map { it.first } + going
                answers.clear(); going.clear()
                lost.forEach { hear(it, Heard.Lost) }
            }
            Step.Back -> {
                linked = true; welcome += 1
                pushes.indices.forEach { pushes[it] = pushes[it].let { push -> Push(push.holding, push.record, replayed = true) } }
                tell()
            }
            is Step.Wait -> step(PhoneIntentLedger.Event.Waited(next.id))
        }
        return broken()
    }

    /** The rules that hold after every step. */
    private fun broken(): String? {
        for ((at, press) in pressed.withIndex()) {
            val who = "${press.move} ${at + 1}"
            if (press.made && (press.end == IntentEnd.Refused || press.end == IntentEnd.Unconfirmed) && !unknowable) return "$who was made, and ended ${press.end}"
            // A task that reads as a refused press asked holds it, so there is nothing to take back.
            if (press.heard == Heard.Refused && press.end != IntentEnd.Refused && (isLine(press.move) || press.end != IntentEnd.Held)) return "$who was refused, and ended ${press.end}"
            if (press.heard != Heard.Refused && (press.end == null || press.end == IntentEnd.Held) && !isLine(press.move) &&
                pressed.drop(at + 1).none { shares(it.move, press.move) } && !shows(press.move)
            ) return "$who was taken back early"
        }
        return null
    }

    /** Whether the computer's own task reads as the press asked. */
    private fun stands(move: Move): Boolean = when (move) {
        Move.Queue -> home.policy == "when-ready"
        Move.Unqueue -> home.policy == "on-request"
        Move.Pin -> home.pinned
        Move.Unpin -> !home.pinned
        else -> false
    }

    /** Two lost lines at once: the computer shows how many came, never whose. */
    private val unknowable get() = isLine(script[0]) && pressed.count { it.heard == Heard.Lost } > 1

    /** How the presses ended once everything has landed, and the rule that broke. */
    fun atRest(): Pair<List<String>, String?> = pressed.map { "${it.heard} ${it.end}" } to brokenAtRest()

    private fun brokenAtRest(): String? {
        if (ledger.intents.isNotEmpty()) return "never ended: ${ledger.intents.map { it.kind }}"
        val never = pressed.filter { it.heard == Heard.Lost && !it.made }
        for (press in never) {
            // Its place reads as it asked without it, or a later press moved it on.
            val over = stands(press.move) || !isLine(press.move) && pressed.drop(pressed.indexOf(press) + 1).any { shares(it.move, press.move) }
            if (press.end != IntentEnd.Unconfirmed && !unknowable && !over) return "${press.move} was never made, and ended ${press.end}"
        }
        val gone = pressed.count { it.end == IntentEnd.Unconfirmed }
        return if (unknowable && gone != never.size) "${never.size} lost lines were never made, and $gone were taken back" else null
    }

    companion object {
        private fun isLine(move: Move) = move == Move.Reply || move == Move.Steer || move == Move.Send
        private fun isPin(move: Move) = move == Move.Pin || move == Move.Unpin
        /** Two presses that stand over each other. */
        private fun shares(one: Move, other: Move) = one == other || (!isLine(one) && !isLine(other) && isPin(one) == isPin(other))

        fun everyOrder(script: List<Move>) =
            EveryOrder({ PhonePressOrders(script) }, PhonePressOrders::steps, PhonePressOrders::take, PhonePressOrders::atRest).run()
    }
}
