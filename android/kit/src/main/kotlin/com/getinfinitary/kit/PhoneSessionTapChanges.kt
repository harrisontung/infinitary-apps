package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * The changes [PhoneSession] shows at the tap, for the session, which builds one and is its only caller: each is drawn
 * through the session's ledger at once, and taken back if the computer refuses it. Used on the session's one thread.
 */
internal class PhoneSessionTapChanges(
    private val scope: CoroutineScope,
    private val ledger: PhoneIntentLedger,
    private val wall: () -> Long,
    private val sessionWelcomes: () -> Int,
    private val computerName: () -> String,
    private val sessionChangeRefusal: () -> String?,
    private val sessionCanTakeBack: () -> Boolean,
    private val refold: () -> Unit,
    private val invoke: suspend (String, List<JsonElement>) -> JsonElement,
    private val notify: (PhoneChangeNotice) -> Unit,
    private val tap: () -> Unit,
    private val readTurn: () -> Unit,
    private val noteUsage: (PhoneDiagnosticEvent) -> Unit,
) {
    private val welcomes: Int get() = sessionWelcomes()
    private val changeRefusal: String? get() = sessionChangeRefusal()
    private val canTakeBack: Boolean get() = sessionCanTakeBack()

    /**
     * What each change cleared at the tap, by intent: a lost result keeps it until a snapshot after reconnecting settles
     * the change, which takes it back with its words only when it contradicts it (the iPhone's `restorers`).
     */
    private val restorers = mutableMapOf<Int, () -> Unit>()

    /** The presses a newer list retired before the computer answered them: a refusal still says why and runs its restorer. */
    private val unanswered = mutableMapOf<Int, PhoneIntent>()

    fun clear() { ledger.clear(); restorers.clear(); unanswered.clear() }

    /**
     * One thing that happened to the pending changes. A change that ends unmade says why, with the computer's `words` for
     * a refusal, and gives back what it was typed from. Whether what is drawn changed, for the caller to fold again.
     */
    fun step(event: PhoneIntentLedger.Event, words: String? = PhoneError.Unconfirmed.message): Boolean {
        val before = ledger.drawn.map { it.id }
        val answered = when (event) {
            is PhoneIntentLedger.Event.Accepted -> event.id
            is PhoneIntentLedger.Event.Refused -> event.id
            is PhoneIntentLedger.Event.Lost -> event.id
            else -> null
        }
        for ((intent, end) in ledger.step(event)) {
            if (intent.state == PhoneIntent.State.Sent && intent.kind.press != null && intent.id != answered) {
                unanswered[intent.id] = intent
                continue
            }
            val restore = restorers.remove(intent.id)
            if (end != IntentEnd.Refused && end != IntentEnd.Unconfirmed) continue
            restore?.invoke()
            (if (end == IntentEnd.Refused) words else PhoneError.Unconfirmed.message)?.let { notify(PhoneChangeNotice(it, intent.place)) }
        }
        answered?.let(unanswered::remove)?.let { intent ->
            val restore = restorers.remove(intent.id)
            if (event is PhoneIntentLedger.Event.Refused) {
                restore?.invoke()
                words?.let { notify(PhoneChangeNotice(it, intent.place)) }
            }
        }
        return ledger.drawn.map { it.id } != before
    }

    private fun begin(kind: PhoneIntent.Kind, restore: (() -> Unit)?): Int {
        val id = ledger.add(kind, wall())
        restore?.let { restorers[id] = it }
        refold()
        return id
    }

    /** The computer took it: drawn until a snapshot shows it, and no longer than [ACCEPTED_WAIT_MS]. */
    private fun accept(id: Int) {
        step(PhoneIntentLedger.Event.Accepted(id, welcomes))
        if (ledger.intent(id) == null) return
        scope.launch {
            delay(ACCEPTED_WAIT_MS)
            if (step(PhoneIntentLedger.Event.Waited(id))) refold()
        }
    }

    private fun lose(id: Int) { step(PhoneIntentLedger.Event.Lost(id, welcomes)) }

    private fun refuse(id: Int, words: String?) { step(PhoneIntentLedger.Event.Refused(id), words) }

    suspend fun shown(kind: PhoneIntent.Kind, channel: String, args: List<JsonElement>, restore: (() -> Unit)?, taps: Boolean): JsonElement {
        val id = begin(kind, restore)
        try {
            val value = accepted(invoke(channel, args))
            accept(id)
            when (channel) {
                PhoneCardRequest.`act`.raw -> noteUsage(PhoneDiagnosticEvent.`cardAnswered`)
                PhoneRequest.`converse`.raw -> noteUsage(PhoneDiagnosticEvent.`messageSent`)
            }
            if (taps) tap()
            refold()
            return value
        } catch (error: Throwable) {
            when (error) {
                // A caller that stopped waiting never learns the outcome either.
                is PhoneError.Unconfirmed, is CancellationException -> lose(id)
                else -> {
                    // Out of reach, the notice says what the message box's line says, that nothing goes later, as the
                    // iPhone's `settle` does: `Unavailable`'s own words are the join screen's, which ask to check the network.
                    val words = (if (error is PhoneError.Unavailable) changeRefusal else null)
                        ?: error.message ?: PhoneMessages.`phoneSessionRequestRefused`(`computer` = computerName())
                    // A sighting the computer did not take only leaves the card new, as on the iPhone; nobody asked for it.
                    refuse(id, words.takeIf { kind !is PhoneIntent.Kind.Seen })
                }
            }
            refold()
            throw error
        }
    }

    /**
     * The answer to a change the computer took. A refusal can arrive inside an answer that does not throw, a card
     * choice's as `{ refusal }` and any other change's as `{ ok: false, text }`; this throws it with the computer's words.
     */
    private fun accepted(answer: JsonElement): JsonElement {
        answer["refusal"].text?.let { throw PhoneError.Refused(it) }
        if (answer["ok"].bool == false) PhoneAnswer.read(answer).accepted(computerName())
        return answer
    }

    /**
     * Takes back the newest message: the strip reads it Reverted at the tap, and settles on the last turn read again
     * once the computer accepts. A refusal takes the mark back with the phone's words for it, or the computer's.
     */
    suspend fun takeBack(ask: String) {
        if (!canTakeBack) return
        val id = begin(PhoneIntent.Kind.TakeBack(ask), null)
        val refusal = try {
            val result = PhoneTakeBackResult.read(invoke(PhoneRequest.`takeBack`.raw, listOf(PhoneJson.obj("askId" to JsonPrimitive(ask)))))
            if (result.holds) null else PhoneMessages.`refuseNoMessageToRevert`()
        } catch (error: CancellationException) {
            lose(id); refold(); throw error
        } catch (error: PhoneError.Unconfirmed) {
            lose(id); refold(); return
        } catch (error: Exception) {
            error.message ?: PhoneMessages.`phoneSessionRequestRefused`(`computer` = computerName())
        }
        if (refusal != null) refuse(id, refusal) else {
            accept(id)
            // No push follows a take back, so the phone reads the last turn that holds the mark itself.
            readTurn()
        }
        refold()
    }

    /**
     * A message that replaces the newest one (`replaces` on `inf:converse`): the computer takes that one back as it keeps
     * this one, so the strip shows both at the tap, and a refusal takes both back.
     */
    suspend fun replace(ask: String, send: PhoneIntent.Kind, args: List<JsonElement>, restore: (() -> Unit)?): JsonElement {
        val mark = begin(PhoneIntent.Kind.TakeBack(ask), null)
        try {
            val value = shown(send, PhoneRequest.`converse`.raw, args, restore, taps = false)
            accept(mark)
            refold()
            return value
        } catch (error: Throwable) {
            // The message says why it was not sent, so the mark on the one it replaces goes without words of its own.
            if (error is PhoneError.Unconfirmed || error is CancellationException) lose(mark) else refuse(mark, null)
            refold()
            throw error
        }
    }

    companion object {
        /** How long an accepted change may wait for the snapshot that shows it, as on the iPhone (`acceptedWait`). */
        const val ACCEPTED_WAIT_MS = 15_000L
    }
}

/**
 * The change a task's move is drawn as, or null for one only the computer can judge: it shows working and predicts
 * nothing. Done names the note it reads away unless that note's own button says it closes the task.
 */
fun PhoneSession.press(move: String, task: PhoneTask): PhoneIntent.Kind? = when (move) {
    "start-task", "start-anyway", "continue-task" -> PhoneIntent.Kind.Start(task.id, move)
    "drop-task", "stop-task" -> PhoneIntent.Kind.Drop(task.id)
    "queue-task" -> PhoneIntent.Kind.Queue(task.id)
    "unqueue-task" -> PhoneIntent.Kind.Unqueue(task.id)
    "dismiss-question" -> PhoneIntent.Kind.Finish(task.id, TaskEnding.DismissQuestion)
    "answer-done" -> PhoneIntent.Kind.Finish(task.id, TaskEnding.AnswerDone, note = task.answerNoteId?.takeUnless { note ->
        cards.value.any { it.id == note && it.noteCloses }
    })
    else -> null
}
