package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Every change the person makes on this phone is an intent, drawn at once over the home's last snapshot and kept until
 * the home's own evidence settles it (the iPhone's `PhoneIntents.swift`). The snapshot is never edited, so taking a
 * prediction back is dropping its intent. The table of kinds is `src/shared/intents.ts`; the iPhone kit's
 * `Fixtures/PhoneIntents.json` is the fixture every side replays.
 */
data class PhoneIntent(
    val id: Int,
    val kind: Kind,
    val state: State,
    val atMillis: Long,
    /** The connection its acceptance came on. */
    internal val acceptedAt: Int? = null,
    /** Accepted, and its wait passed with nothing showing it: it goes once the earlier ones on its target have. */
    internal val due: Boolean = false,
    /**
     * The home showed one more line on its target while a later press waits there: it is drawn no more, and stays until
     * its answer says whether that line was its own or the later one's.
     */
    val counted: Boolean = false,
) {
    sealed interface Kind {
        data class Close(val card: String, val lifecycle: String?, val offer: String?) : Kind
        data class Choose(val card: String, val lifecycle: String?, val offer: String?) : Kind
        data class PutAside(val card: String, val lifecycle: String?, val offer: String?) : Kind
        data class BringBack(val card: String) : Kind
        data class Seen(val card: String, val lifecycle: String?, val update: String) : Kind

        /** `before` counts the person's messages the thread showed at the tap, sending ones included. */
        data class Reply(val card: String, val text: String, val before: Int) : Kind

        /** `before` is the last turn at the tap, which the home's turn for this message follows; the words are never compared. */
        data class Send(val text: String, val before: TurnMark?) : Kind
        data class Start(val task: String, val move: String) : Kind

        /**
         * Done or Dismiss. `note` is the answer it reads away where the task may stay open behind it, for another card
         * that still asks: then only the answer goes.
         */
        data class Finish(val task: String, val ending: TaskEnding, val note: String? = null) : Kind

        /** Drop task or Stop: the task closes as dropped. */
        data class Drop(val task: String) : Kind

        /** Queue it: the task starts by itself once nothing holds it. */
        data class Queue(val task: String) : Kind

        /** Back to backlog: the task waits for the person's Start. */
        data class Unqueue(val task: String) : Kind

        /** Pin or Unpin: the task's place at the top of Tasks. */
        data class Pin(val task: String, val on: Boolean) : Kind
        data class Interrupt(val task: String) : Kind
        data class Steer(val task: String, val text: String, val before: Int) : Kind

        /** Take back the newest message: the strip reads it Reverted, its words struck. */
        data class TakeBack(val ask: String) : Kind

        /** The card a press answers and the opening it was made on: a choice, or a note's own button. */
        val press: Pair<String, String?>?
            get() = when (this) {
                is Choose -> card to lifecycle
                is Close -> card to lifecycle
                else -> null
            }
    }

    /** `Sent` waits on the home's result, `Accepted` on the snapshot that holds it, `Unknown` lost its result. */
    sealed interface State {
        data object Sent : State
        data object Accepted : State
        data class Unknown(val welcome: Int) : State
    }

    val cardId: String?
        get() = when (kind) {
            is Kind.Close -> kind.card
            is Kind.Choose -> kind.card
            is Kind.PutAside -> kind.card
            is Kind.BringBack -> kind.card
            is Kind.Reply -> kind.card
            else -> null
        }

    val taskId: String?
        get() = when (kind) {
            is Kind.Start -> kind.task
            is Kind.Finish -> kind.task
            is Kind.Interrupt -> kind.task
            is Kind.Steer -> kind.task
            is Kind.Drop -> kind.task
            is Kind.Queue -> kind.task
            is Kind.Unqueue -> kind.task
            is Kind.Pin -> kind.task
            else -> null
        }

    /** Presses on one target settle in the order made; the parts of one card, or of one task, are apart (the iPhone's `target`). */
    internal val target: String
        get() = when (kind) {
            is Kind.Close -> "place:${kind.card}"
            is Kind.Choose -> "place:${kind.card}"
            is Kind.PutAside -> "place:${kind.card}"
            is Kind.BringBack -> "place:${kind.card}"
            is Kind.Seen -> "seen:${kind.card}"
            is Kind.Reply -> "thread:${kind.card}"
            is Kind.Send -> "send"
            is Kind.TakeBack -> "takeBack:${kind.ask}"
            is Kind.Steer -> "steer:${kind.task}"
            is Kind.Pin -> "pin:${kind.task}"
            is Kind.Interrupt -> "interrupt:${kind.task}"
            is Kind.Start -> "task:${kind.task}"
            is Kind.Finish -> "task:${kind.task}"
            is Kind.Drop -> "task:${kind.task}"
            is Kind.Queue -> "task:${kind.task}"
            is Kind.Unqueue -> "task:${kind.task}"
        }

    /** It joins a list whose lines are only counted, so one more of them may be a later press's. */
    internal val isLine: Boolean get() = kind is Kind.Reply || kind is Kind.Send || kind is Kind.Steer

    /** Where the words saying why it was taken back belong: its card's own line, or the message box's. */
    val place: String? get() = if (kind is Kind.Send || kind is Kind.TakeBack) MESSAGE_PLACE else cardId

    companion object {
        const val MESSAGE_PLACE = "message"
    }
}

/** The two explicit task endings the home offers; never inferred from a card leaving. */
enum class TaskEnding(val raw: String) {
    AnswerDone("answer-done"), DismissQuestion("dismiss-question");

    val status: String get() = "done"
    val reason: String get() = "answered"
}

/**
 * Which last turn a message was sent after. An older home names no message, so its words and the ones before them stand
 * in for `ask`.
 */
data class TurnMark(val you: String, val previous: String?, val ask: String? = null) {
    companion object {
        fun of(turn: JsonElement?): TurnMark? {
            val you = turn["you"].text ?: return null
            return TurnMark(you, turn["previous"]["you"].text, turn["askId"].text)
        }

        /** The message that followed `before`, as its own mark, or null while none has (`turnAfter`, src/shared/turnIntents.ts). */
        internal fun after(before: TurnMark?, turn: JsonElement?): TurnMark? {
            val now = of(turn) ?: return null
            val older = turn["previous"]
            if (now.ask != null && (before == null || before.ask != null)) {
                if (before?.ask == now.ask) return null
                // Two or more messages later, the older of the two drawn is the first known to follow it.
                val olderAsk = older["askId"].text
                val olderYou = older["you"].text
                return if (olderAsk != null && olderYou != null && olderAsk != before?.ask) TurnMark(olderYou, before?.you, olderAsk) else now
            }
            val moved = now.you != before?.you || now.previous != before?.previous
            return now.takeIf { moved && older["you"].text == before?.you }
        }
    }
}

enum class IntentEvidence { Holds, Void, Lacks }

/** A snapshot the home sent, as the ledger reads it. */
sealed interface PhoneSnapshot {
    data class Cards(val cards: List<PhoneCard>) : PhoneSnapshot
    data class Thread(val card: String, val thread: JsonElement) : PhoneSnapshot
    data class Board(val board: PhoneBoard) : PhoneSnapshot
    data class Task(val task: JsonElement) : PhoneSnapshot {
        /** Null for a shape this phone cannot read, which says nothing of any change. */
        internal val read: PhoneTask? by lazy { runCatching { PhoneTask.read(task) }.getOrNull() }
    }
    data class Turn(val turn: JsonElement?) : PhoneSnapshot
    data class Crew(val crew: PhoneCrew) : PhoneSnapshot
}

/** How a pending change ended (`PressEnd`, src/renderer/src/app/pressSteps.ts). */
enum class IntentEnd {
    /** The home shows it. */
    Held,

    /** What it stood on changed or went, so there is nothing left to say. */
    Void,

    /** Accepted, and nothing came to show it. */
    Waited,

    /** The home refused it. */
    Refused,

    /** Its answer was lost, and a reading since does not show it. */
    Unconfirmed,
}

/**
 * The person's pending intents and the rules that settle them; pure, so the session only wires it. It takes the window's
 * own step (`stepPresses` in src/renderer/src/app/pressSteps.ts), as the iPhone's ledger does: presses on one target
 * settle in the order made, over the newest snapshot of each part the home sent.
 */
class PhoneIntentLedger {
    sealed interface Event {
        data class Accepted(val id: Int, val welcome: Int) : Event
        data class Refused(val id: Int) : Event

        /** The result was lost with its connection. */
        data class Lost(val id: Int, val welcome: Int) : Event

        /** An accepted change waited as long as it may. */
        data class Waited(val id: Int) : Event

        /**
         * `welcome` counts the connections that were welcomed, so a lost change is settled only by a snapshot read after
         * the phone reached its computer again; a push the welcome replays can predate it and passes [REPLAYED].
         */
        data class Heard(val snapshot: PhoneSnapshot, val welcome: Int) : Event
        data class RecordClosed(val task: String) : Event
    }

    data class Ended(val intent: PhoneIntent, val end: IntentEnd)

    private sealed interface Part {
        data object Cards : Part
        data class Thread(val card: String) : Part
        data object Board : Part
        data class Record(val task: String?) : Part
        data object Turn : Part
        data class Crew(val task: String) : Part
    }

    /** [after] is the last press made before the snapshot came. */
    private class Heard(val snapshot: PhoneSnapshot, val welcome: Int, val after: Int)
    private class Said(val part: Part, val says: IntentEvidence, val welcome: Int)

    var intents: List<PhoneIntent> = emptyList()
        private set

    /** The changes the screens draw. */
    val drawn: List<PhoneIntent> get() = intents.filter { !it.counted }
    private var lastId = 0

    /**
     * The newest snapshot of each part while something is pending, and of the board and each open record: one press ending
     * by its answer lets the next on its target be read against the same words of the home's.
     */
    private val heard = LinkedHashMap<Part, Heard>()

    /**
     * The records on screen. The board's push and a record's own reading come apart, so a task change stays drawn until
     * both show it; the reading of a record that is not on screen speaks once and is not kept.
     */
    private val records = HashMap<String, Int>()

    fun add(kind: PhoneIntent.Kind, atMillis: Long = System.currentTimeMillis()): Int {
        lastId += 1
        intents = intents + PhoneIntent(lastId, kind, PhoneIntent.State.Sent, atMillis)
        settle()
        return lastId
    }

    fun intent(id: Int): PhoneIntent? = intents.firstOrNull { it.id == id }

    fun clear() { intents = emptyList(); heard.clear() }

    fun recordOpened(task: String) { records[task] = (records[task] ?: 0) + 1 }

    /** One thing that happened, and the intents it ended. */
    fun step(event: Event): List<Ended> {
        val ended = mutableListOf<Ended>()
        var passing: Part? = null
        when (event) {
            is Event.Accepted -> sent(event.id)?.let { index ->
                // The line counted for it was its own, so the later ones stand where they are.
                if (intents[index].counted) ended += Ended(take(index), IntentEnd.Held)
                else change(index) { it.copy(state = PhoneIntent.State.Accepted, acceptedAt = event.welcome) }
            }
            is Event.Refused -> sent(event.id)?.let { ended += Ended(gone(it, IntentEnd.Refused), IntentEnd.Refused) }
            is Event.Lost -> sent(event.id)?.let { index ->
                // The phone sends a sighting again by itself, so one its computer may not have is let go at once.
                if (intents[index].kind is PhoneIntent.Kind.Seen) ended += Ended(gone(index, IntentEnd.Void), IntentEnd.Void)
                else change(index) { it.copy(state = PhoneIntent.State.Unknown(event.welcome)) }
            }
            is Event.Waited -> {
                val index = intents.indexOfFirst { it.id == event.id && it.state == PhoneIntent.State.Accepted }
                if (index >= 0) change(index) { it.copy(due = true) }
            }
            is Event.Heard -> {
                val part = part(event.snapshot)
                if (intents.isEmpty() && !onScreen(part)) return ended
                heard[part] = Heard(event.snapshot, event.welcome, lastId)
                if (part is Part.Record && !onScreen(part)) passing = part
            }
            is Event.RecordClosed -> {
                val left = (records[event.task] ?: 0) - 1
                if (left > 0) records[event.task] = left
                else { records -= event.task; heard -= Part.Record(event.task) }
            }
        }
        settle(ended)
        passing?.let { heard -= it }
        return ended
    }

    private fun sent(id: Int): Int? = intents.indexOfFirst { it.id == id && it.state == PhoneIntent.State.Sent }.takeIf { it >= 0 }

    private fun change(index: Int, by: (PhoneIntent) -> PhoneIntent) {
        intents = intents.mapIndexed { at, intent -> if (at == index) by(intent) else intent }
    }

    private fun take(index: Int): PhoneIntent = intents[index].also { intents = intents.filterIndexed { at, _ -> at != index } }

    /** Reads the first press of each target against what the home last said, until none ends. */
    private fun settle(ended: MutableList<Ended> = mutableListOf()) {
        while (settleOne(ended)) Unit
        if (intents.isEmpty()) heard.keys.retainAll(::onScreen)
    }

    /**
     * The board and an open record, whose last reading is kept with nothing pending too: a press made on a task later
     * stays drawn until its row and that record both show it, whichever does first.
     */
    private fun onScreen(part: Part): Boolean = part is Part.Board || part is Part.Record && part.task in records

    /** Whether one press ended, or stopped being drawn. */
    private fun settleOne(ended: MutableList<Ended>): Boolean {
        val targets = HashSet<String>()
        for ((index, intent) in intents.withIndex()) {
            if (intent.counted) {
                val end = ownLine(index) ?: continue
                ended += Ended(if (end == IntentEnd.Held) take(index) else gone(index, end), end)
                return true
            }
            if (!targets.add(intent.target)) continue
            val end = end(intent, index) ?: continue
            if (end == IntentEnd.Held && intent.state != PhoneIntent.State.Accepted && intent.isLine && later(index).isNotEmpty()) {
                // Only the number of lines is read, so this one may be the later press's.
                val waiting = gone(index, IntentEnd.Held).copy(counted = true)
                intents = intents.take(index) + waiting + intents.drop(index)
            } else ended += Ended(gone(index, end), end)
            return true
        }
        return false
    }

    private fun end(intent: PhoneIntent, index: Int): IntentEnd? {
        val read = said(intent)
        return when (together(intent.kind, read)) {
            IntentEvidence.Holds -> IntentEnd.Held
            IntentEvidence.Void -> IntentEnd.Void
            IntentEvidence.Lacks -> {
                if (intent.due) return IntentEnd.Waited
                val state = intent.state as? PhoneIntent.State.Unknown ?: return null
                val missing = read.filter { it.says == IntentEvidence.Lacks && it.welcome > state.welcome }.map { it.part }
                if (missing.isEmpty()) return null
                // A reading without it stands as a later press there asked, so what came of this one is past telling.
                val passed = later(index).any { next -> said(next).any { it.says == IntentEvidence.Holds && it.part in missing } }
                if (passed) IntentEnd.Void else IntentEnd.Unconfirmed
            }
        }
    }

    /** Whether the line counted for a lost press is its own, or a later one's; null while neither is told. */
    private fun ownLine(index: Int): IntentEnd? {
        val lost = intents[index].state as? PhoneIntent.State.Unknown ?: return null
        val read = said(intents[index]).firstOrNull { it.says == IntentEvidence.Holds && it.welcome > lost.welcome }?.welcome ?: return null
        val later = later(index)
        if (later.all(::holds)) return IntentEnd.Held
        // One made before the reading and missing from it is the line the reading counts, so this one is not there.
        if (later.any { it.state == PhoneIntent.State.Accepted && (it.due || read > (it.acceptedAt ?: Int.MAX_VALUE)) }) return IntentEnd.Unconfirmed
        return IntentEnd.Held.takeIf { later.all { one -> (one.state as? PhoneIntent.State.Unknown)?.let { read > it.welcome } == true } }
    }

    /** The later presses drawn on the same target. */
    private fun later(index: Int): List<PhoneIntent> = intents.drop(index + 1).filter { !it.counted && it.target == intents[index].target }

    private fun holds(intent: PhoneIntent): Boolean = together(intent.kind, said(intent)) == IntentEvidence.Holds

    /**
     * A reading from before the press cannot say what came of it: a closed task's row is already gone from the board, and a
     * row older than two presses can look as the second one asked.
     */
    private fun said(intent: PhoneIntent): List<Said> = heard.mapNotNull { (part, read) ->
        evidence(intent.kind, read.snapshot)?.let { Said(part, if (read.after < intent.id) IntentEvidence.Lacks else it, read.welcome) }
    }

    /**
     * What the parts that speak of one change say together. A task shows on its row and its record, each read on its own,
     * so its change stays drawn until none of them lacks it; a reply's thread and its card speak of the same words.
     */
    private fun together(kind: PhoneIntent.Kind, said: List<Said>): IntentEvidence {
        val order = if (kind is PhoneIntent.Kind.Reply) listOf(IntentEvidence.Holds, IntentEvidence.Void)
            else listOf(IntentEvidence.Lacks, IntentEvidence.Holds, IntentEvidence.Void)
        return order.firstOrNull { says -> said.any { it.says == says } } ?: IntentEvidence.Lacks
    }

    private fun part(snapshot: PhoneSnapshot): Part = when (snapshot) {
        is PhoneSnapshot.Cards -> Part.Cards
        is PhoneSnapshot.Thread -> Part.Thread(snapshot.card)
        is PhoneSnapshot.Board -> Part.Board
        is PhoneSnapshot.Task -> Part.Record(snapshot.task["id"].text)
        is PhoneSnapshot.Turn -> Part.Turn
        is PhoneSnapshot.Crew -> Part.Crew(snapshot.crew.taskId)
    }

    /**
     * Removes a press. A reply or steer counted the ones still sending in its place at its tap, so each later one there
     * stops counting this one, unless the home holds it; a later message follows the turn that arrived, or what this one
     * would have followed.
     */
    private fun gone(index: Int, end: IntentEnd): PhoneIntent {
        val gone = take(index)
        val held = end == IntentEnd.Held
        val turn = (heard[Part.Turn]?.snapshot as? PhoneSnapshot.Turn)?.turn
        intents = intents.mapIndexed { at, later ->
            if (at < index) return@mapIndexed later
            val g = gone.kind
            val k = later.kind
            when {
                g is PhoneIntent.Kind.Reply && k is PhoneIntent.Kind.Reply && k.card == g.card && !held -> later.copy(kind = k.copy(before = k.before - 1))
                g is PhoneIntent.Kind.Steer && k is PhoneIntent.Kind.Steer && k.task == g.task && !held -> later.copy(kind = k.copy(before = k.before - 1))
                g is PhoneIntent.Kind.Send && k is PhoneIntent.Kind.Send ->
                    later.copy(kind = k.copy(before = (if (held) TurnMark.after(g.before, turn) else null) ?: g.before))
                else -> later
            }
        }
        return gone
    }

    companion object {
        /** The `welcome` of a push the connection's welcome replays, which settles only what it holds. */
        const val REPLAYED = Int.MIN_VALUE

        /** What `snapshot` says of an intent of this kind, or null when it says nothing about it. */
        fun evidence(kind: PhoneIntent.Kind, snapshot: PhoneSnapshot): IntentEvidence? = when {
            kind is PhoneIntent.Kind.Close && snapshot is PhoneSnapshot.Cards -> {
                val card = snapshot.cards.firstOrNull { it.id == kind.card }?.takeIf { same(it.lifecycleId, kind.lifecycle) }
                if (card == null) IntentEvidence.Holds else if (same(card.offerId, kind.offer)) IntentEvidence.Lacks else IntentEvidence.Void
            }
            kind is PhoneIntent.Kind.Choose && snapshot is PhoneSnapshot.Cards -> {
                val card = snapshot.cards.firstOrNull { it.id == kind.card }?.takeIf { same(it.lifecycleId, kind.lifecycle) }
                when {
                    card == null -> IntentEvidence.Holds
                    card.awaiting != null && card.sentBackAt == null -> IntentEvidence.Holds
                    same(card.offerId, kind.offer) -> IntentEvidence.Lacks
                    else -> IntentEvidence.Void
                }
            }
            kind is PhoneIntent.Kind.PutAside && snapshot is PhoneSnapshot.Cards -> {
                val card = snapshot.cards.firstOrNull { it.id == kind.card }?.takeIf { same(it.lifecycleId, kind.lifecycle) }
                when {
                    card == null || card.minimized -> IntentEvidence.Holds
                    same(card.offerId, kind.offer) -> IntentEvidence.Lacks
                    else -> IntentEvidence.Void
                }
            }
            kind is PhoneIntent.Kind.BringBack && snapshot is PhoneSnapshot.Cards -> {
                val card = snapshot.cards.firstOrNull { it.id == kind.card }
                if (card == null) IntentEvidence.Void else if (card.minimized) IntentEvidence.Lacks else IntentEvidence.Holds
            }
            kind is PhoneIntent.Kind.Seen && snapshot is PhoneSnapshot.Cards -> {
                val card = snapshot.cards.firstOrNull { it.id == kind.card }
                    ?.takeIf { same(it.lifecycleId, kind.lifecycle) && it.currentUpdateId == kind.update }
                if (card == null) IntentEvidence.Void else if (card.currentUpdateSeen) IntentEvidence.Holds else IntentEvidence.Lacks
            }
            kind is PhoneIntent.Kind.Reply && snapshot is PhoneSnapshot.Cards ->
                if (snapshot.cards.any { it.id == kind.card }) null else IntentEvidence.Void
            kind is PhoneIntent.Kind.Reply && snapshot is PhoneSnapshot.Thread ->
                if (snapshot.card != kind.card) null
                else if (captainMessages(snapshot.thread) > kind.before) IntentEvidence.Holds else IntentEvidence.Lacks
            kind is PhoneIntent.Kind.Send && snapshot is PhoneSnapshot.Turn ->
                if (TurnMark.after(kind.before, snapshot.turn) != null) IntentEvidence.Holds else IntentEvidence.Lacks
            PhoneTaskPresses.task(kind) != null && snapshot is PhoneSnapshot.Board ->
                snapshot.board.tasks.firstOrNull { it.id == PhoneTaskPresses.task(kind) }?.let { PhoneTaskPresses.evidence(kind, it) } ?: IntentEvidence.Void
            PhoneTaskPresses.task(kind) != null && snapshot is PhoneSnapshot.Task ->
                snapshot.read?.takeIf { it.id == PhoneTaskPresses.task(kind) }?.let { PhoneTaskPresses.evidence(kind, it) }
            kind is PhoneIntent.Kind.Steer && snapshot is PhoneSnapshot.Crew ->
                if (snapshot.crew.taskId != kind.task) null
                else if (captainSteers(snapshot.crew) > kind.before) IntentEvidence.Holds else IntentEvidence.Lacks
            // A last turn that no longer holds the message moved past it; a message it holds settles by its mark.
            kind is PhoneIntent.Kind.TakeBack && snapshot is PhoneSnapshot.Turn -> {
                val turn = snapshot.turn?.takeUnless { it is JsonNull }
                if (turn == null) IntentEvidence.Lacks
                else when (PhoneTakeBack.takenBack(turn, kind.ask)) {
                    true -> IntentEvidence.Holds
                    false -> IntentEvidence.Lacks
                    null -> IntentEvidence.Void
                }
            }
            else -> null
        }

        /** An identity the phone did not hold matches any; one it held must match. */
        private fun same(now: String?, then: String?) = then == null || now == then

        fun captainMessages(thread: JsonElement?): Int = thread["messages"].list.count { it["who"].text == "captain" }

        fun captainSteers(crew: PhoneCrew?): Int = crew?.lines.orEmpty().count { it.kind == "sent" && it.from == "captain" }
    }
}

/** What the screens show: the home's snapshot with the pending intents drawn over it in the order sent. */
object PhoneIntentFold {
    /**
     * `shown` is the list on screen: a fold makes its card anew each time and a page draws again for a new object, so a
     * card equal to the one shown stays that one.
     */
    fun cards(synced: List<PhoneCard>, intents: List<PhoneIntent>, shown: List<PhoneCard> = emptyList()): List<PhoneCard> {
        val held = shown.associateBy { it.id }
        var cards = synced
        for (intent in intents) {
            when (val kind = intent.kind) {
                is PhoneIntent.Kind.Close -> cards = cards.filter { it.id != kind.card }
                is PhoneIntent.Kind.Choose -> cards = cards.filter { it.id != kind.card }
                is PhoneIntent.Kind.PutAside -> cards = cards.map { if (it.id == kind.card) it.minimizing(true) else it }
                is PhoneIntent.Kind.BringBack -> cards = cards.map { if (it.id == kind.card) it.minimizing(false) else it }
                is PhoneIntent.Kind.Seen -> cards = cards.map {
                    if (it.id == kind.card && it.currentUpdateId == kind.update) it.with("currentUpdateSeen", JsonPrimitive(true)) else it
                }
                else -> {}
            }
        }
        return cards.map { card -> held[card.id]?.takeIf { it == card } ?: card }
    }

    /** A reply's words join its thread as the person's, marked `sending`, as the thread push will carry them. */
    fun threads(synced: Map<String, JsonElement>, intents: List<PhoneIntent>): Map<String, JsonElement> {
        val threads = synced.toMutableMap()
        for (intent in intents) {
            val kind = intent.kind as? PhoneIntent.Kind.Reply ?: continue
            if (intent.counted) continue
            val held = threads[kind.card] as? JsonObject
                ?: JsonObject(mapOf("cardId" to JsonPrimitive(kind.card), "messages" to JsonArray(emptyList())))
            val message = PhoneJson.obj(
                "who" to JsonPrimitive("captain"), "text" to JsonPrimitive(kind.text),
                "at" to JsonPrimitive(intent.atMillis), "sending" to JsonPrimitive(true),
            )
            threads[kind.card] = JsonObject(held + ("messages" to JsonArray(held["messages"].list + message)))
        }
        return threads
    }

    /**
     * The message sent is the newest round, with no reply yet; the round it follows becomes the older one. A message
     * taken back reads taken back wherever it stands.
     */
    fun lastTurn(synced: JsonElement?, intents: List<PhoneIntent>): JsonElement? {
        var turn = synced
        for (intent in intents) {
            if (intent.counted) continue
            when (val kind = intent.kind) {
                is PhoneIntent.Kind.Send -> turn = JsonObject(buildMap {
                    put("you", JsonPrimitive(kind.text))
                    (turn as? JsonObject)?.let { put("previous", JsonObject(it - "previous")) }
                })
                is PhoneIntent.Kind.TakeBack -> turn = PhoneTakeBack.marking(turn, kind.ask)
                else -> {}
            }
        }
        return turn
    }

    /** The board with each press on a task drawn on its row at the tap, as the iPhone's fold draws them. */
    fun board(synced: PhoneBoard?, intents: List<PhoneIntent>): PhoneBoard? {
        if (synced == null || intents.none { it.taskId != null }) return synced
        return synced.copy(tasks = synced.tasks.map { task(it, intents) })
    }

    fun task(synced: PhoneTask, intents: List<PhoneIntent>): PhoneTask {
        var task = synced
        for (intent in intents) {
            if (intent.taskId != task.id || PhoneTaskPresses.task(intent.kind) == null) continue
            // The part that shows it first draws the home's own; the press is still drawn where the home's reading lacks it.
            if (PhoneTaskPresses.evidence(intent.kind, task) != IntentEvidence.Lacks) continue
            task = PhoneTaskPresses.draw(intent.kind, intent.atMillis.toDouble(), task)
        }
        return task
    }

    /** A steer's words show at the end of its transcript as the person's sent line, under an id the home never writes. */
    fun crew(synced: PhoneCrew, intents: List<PhoneIntent>): PhoneCrew {
        val lines = intents.mapNotNull { intent ->
            val kind = intent.kind as? PhoneIntent.Kind.Steer
            if (kind == null || kind.task != synced.taskId || intent.counted) null
            else PhoneCrew.Line("$SENDING_PREFIX${intent.id}", "sent", kind.text, from = "captain")
        }
        return if (lines.isEmpty()) synced else synced.copy(lines = synced.lines + lines)
    }

    /** The id prefix of a steer the home has not shown yet (the iPhone's `PhoneCrew.Line.sendingPrefix`). */
    const val SENDING_PREFIX = "sending-"
}

/** A steer drawn at the tap that the home's transcript does not carry yet ([PhoneIntentFold.crew]). */
val PhoneCrew.Line.sending: Boolean get() = id.startsWith(PhoneIntentFold.SENDING_PREFIX)

/** The same card, put aside or brought back, as the home writes `minimized`. */
internal fun PhoneCard.minimizing(minimized: Boolean): PhoneCard =
    if (minimized) with("minimized", JsonPrimitive(true)) else without("minimized")

/** Why a change shown at the tap was taken back, said once where the person is. */
data class PhoneChangeNotice(val words: String, val place: String? = null, val id: Long = System.nanoTime())
