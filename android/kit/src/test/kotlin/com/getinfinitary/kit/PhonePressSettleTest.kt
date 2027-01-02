package com.getinfinitary.kit

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * INF-20509's ask: a change settles on Android as on the iPhone (docs/ios.md, "Changes show at the tap"), on a real
 * session over a stand-in computer and virtual time. How the ledger alone settles is `PhoneIntentFixtureTest`'s; these
 * hold what the session hands it: the 15 seconds, which pushes the welcome replays, and what a notice says.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhonePressSettleTest {
    private val stage = listOf("c-chart", "c-buoys", "c-tide")
    private val withoutChart = JsonArray(StandInComputer.home.list.filter { it["id"].text != "c-chart" })

    @Before fun words() = EnglishWords.use()

    private inner class Harness(val test: TestScope) {
        private val dials = mutableListOf<StandInComputer>()
        val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
            dialer = { dials.removeFirstOrNull() ?: throw PhoneSocketEnded(null) },
            scope = test.backgroundScope,
            appVersion = "1.0.0",
            now = { test.testScheduler.currentTime },
            wall = { test.testScheduler.currentTime },
            random = { 1.0 },
            decoding = StandardTestDispatcher(test.testScheduler),
        )
        val shown: List<String> get() = session.cards.value.map { it.id }

        fun computer() = StandInComputer().also { dials += it }

        fun reach(): StandInComputer {
            val computer = computer()
            session.start()
            test.runCurrent()
            computer.welcome(0, "reload")
            test.runCurrent()
            computer.answer()
            test.runCurrent()
            assertEquals(PhoneReach.InReach, session.reach.value)
            return computer
        }

        /** Presses the chart card's choice, which leaves the stage at the tap, and answers with the request it sent. */
        fun choose(computer: StandInComputer): Int {
            test.backgroundScope.launch {
                runCatching {
                    session.change(PhoneIntent.Kind.Choose("c-chart", "life-chart-1", "offer-chart-1"), PhoneCardRequest.`act`,
                        listOf(JsonPrimitive("c-chart"), JsonPrimitive("approve")))
                }
            }
            test.runCurrent()
            assertEquals("The card leaves at the tap", stage - "c-chart", shown)
            return requireNotNull(computer.invokes.last { it["channel"].text == PhoneCardRequest.`act`.raw }["id"].whole)
        }

        /** The connection ends and the phone dials the next computer's end, which replays up to `seq`. */
        fun returns(from: StandInComputer, seq: Int): StandInComputer {
            val next = computer()
            from.cancel(1001)
            test.advanceTimeBy(PhoneSession.PATIENCE_MS + 1)
            test.runCurrent()
            next.welcome(seq, "replay")
            test.runCurrent()
            return next
        }
    }

    @Test fun anAcceptedChangeNoListShowsGoesQuietlyAfterFifteenSeconds() = runTest {
        val h = Harness(this)
        val computer = h.reach()
        val request = h.choose(computer)
        computer.frame("t" to "result", "id" to request, "ok" to true, "value" to mapOf("ok" to true))
        runCurrent()
        advanceTimeBy(14_999)
        runCurrent()
        assertEquals("Drawn until the 15 seconds are up", stage - "c-chart", h.shown)
        advanceTimeBy(2)
        runCurrent()
        assertEquals("The computer's own list again", stage, h.shown)
        assertNull("Nothing is said", h.session.changeNotice.value)
    }

    @Test fun aPushTheWelcomeReplaysNeverTakesBackALostChange() = runTest {
        val h = Harness(this)
        val first = h.reach()
        h.choose(first)
        val second = h.returns(first, seq = 1)
        // Sent before the press reached the computer, so it still holds the card.
        second.frame("t" to "push", "seq" to 1, "channel" to "inf:cards", "payload" to StandInComputer.home)
        runCurrent()
        assertEquals("Still drawn as pressed", stage - "c-chart", h.shown)
        assertNull("Not called unconfirmed by an older list", h.session.changeNotice.value)
        second.answer(withoutChart)
        runCurrent()
        assertEquals("The read after the welcome shows it was made", stage - "c-chart", h.shown)
        assertNull(h.session.changeNotice.value)
        assertTrue("Nothing is left to settle", h.session.intents.value.isEmpty())
    }

    @Test fun aLostChangeTheNextReadDoesNotShowIsTakenBackAsUnconfirmed() = runTest {
        val h = Harness(this)
        val first = h.reach()
        h.choose(first)
        val second = h.returns(first, seq = 0)
        second.answer()
        runCurrent()
        assertEquals("The card is back in its place", stage, h.shown)
        assertEquals(PhoneError.Unconfirmed.message, h.session.changeNotice.value?.words)
        assertFalse("Never sent again", second.invokes.any { it["channel"].text == PhoneCardRequest.`act`.raw })
    }

    @Test fun aSightingWhoseAnswerWasLostSaysNothing() = runTest {
        val h = Harness(this)
        val first = h.reach()
        h.session.markSeen(h.session.cards.value.first { it.id == "c-chart" })
        runCurrent()
        assertTrue("Read at the tap", h.session.cards.value.first { it.id == "c-chart" }.currentUpdateSeen)
        val second = h.returns(first, seq = 0)
        second.answer()
        runCurrent()
        assertNull("Nobody asked for it, so nothing is said", h.session.changeNotice.value)
    }

    /** The goal's "refuse at the press with words", for the task presses that joined the ledger: nothing goes out later. */
    @Test fun aTaskPressMadeOutOfReachIsRefusedInWordsAndNeverSent() = runTest {
        val h = Harness(this)
        val first = h.reach()
        first.cancel(1001)
        advanceTimeBy(PhoneSession.PATIENCE_MS + 1)
        runCurrent()
        for ((kind, move) in listOf(
            PhoneIntent.Kind.Queue("task-lights") to "queue-task",
            PhoneIntent.Kind.Unqueue("task-lights") to "unqueue-task",
            PhoneIntent.Kind.Drop("task-lights") to "drop-task",
        )) {
            val refused = runCatching {
                h.session.change(kind, PhoneRequest.`run`, listOf(JsonPrimitive("task-lights"), JsonPrimitive(move)))
            }.exceptionOrNull()
            assertEquals(move, PhoneError.Unavailable, refused)
            assertEquals(move, PhoneMessages.`phoneSessionOutOfReach`(`computer` = "Studio"), h.session.changeNotice.value?.words)
            assertTrue("$move is not left drawn", h.session.intents.value.isEmpty())
        }
        val second = h.returns(first, seq = 0)
        second.answer()
        runCurrent()
        assertFalse("Nothing pressed out of reach goes once back", second.invokes.any { it["channel"].text == PhoneRequest.`run`.raw })
    }
}
