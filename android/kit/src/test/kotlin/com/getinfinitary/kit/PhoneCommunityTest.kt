package com.getinfinitary.kit

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
 * add", which the approved plan for its tabs carries to every press of Find, Added and Mine. The iPhone kit's
 * `PhoneCommunityTests` holds the same.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneCommunityTest {
    private val mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Test Mac mini")
    private val none = StandInComputer.json(emptyList<String>())
    private val perKind = mapOf("panel" to 0, "runbook" to 0)
    private val reads = mapOf(
        PhoneRequest.`listingFind`.raw to StandInComputer.json(mapOf(
            "state" to "ready", "readAt" to 1_798_000_000_000, "shared" to perKind, "found" to perKind, "rows" to emptyList<String>(),
        )),
        PhoneRequest.`star`.raw to StandInComputer.json(mapOf("starred" to false)),
        PhoneRequest.`runbooks`.raw to none, PhoneRequest.`addedPanels`.raw to none, PhoneRequest.`listingsMine`.raw to none,
    )
    private val pressed = mapOf(
        PhoneRequest.`listingAdd`.raw to StandInComputer.json(mapOf("state" to "asking", "cardId" to "card-add")),
        PhoneRequest.`addedUpdate`.raw to StandInComputer.json(mapOf("went" to "asking", "card" to "card-update")),
        PhoneRequest.`addedTurnOn`.raw to none, PhoneRequest.`runbookRemove`.raw to none, PhoneRequest.`addedPanelRemove`.raw to none,
        PhoneRequest.`share`.raw to StandInComputer.json(mapOf("started" to true, "taskId" to "task-1", "title" to "Share", "already" to false)),
    )

    /** One press a side offers, what it sends the computer, and the card its answer names. */
    private data class Pressed(val side: PhoneCommunity.Side, val kind: String, val item: String, val sends: String, val card: String? = null) {
        val press = PhoneCommunityPage.Press(kind, "item", item, "", "")
    }

    private val presses = listOf(
        Pressed(PhoneCommunity.Side.Find, "add", "runbook", "${PhoneRequest.`listingAdd`.raw} item", "card-add"),
        Pressed(PhoneCommunity.Side.Find, "update", "panel", "${PhoneRequest.`addedUpdate`.raw} item", "card-update"),
        Pressed(PhoneCommunity.Side.Added, "update", "runbook", "${PhoneRequest.`addedUpdate`.raw} item", "card-update"),
        Pressed(PhoneCommunity.Side.Added, "turn-on", "panel", "${PhoneRequest.`addedTurnOn`.raw} item"),
        Pressed(PhoneCommunity.Side.Added, "remove", "runbook", "${PhoneRequest.`runbookRemove`.raw} item"),
        Pressed(PhoneCommunity.Side.Added, "remove", "panel", "${PhoneRequest.`addedPanelRemove`.raw} item"),
        Pressed(PhoneCommunity.Side.Mine, "share", "panel", "${PhoneRequest.`share`.raw} panel item"),
        Pressed(PhoneCommunity.Side.Mine, "take-back", "runbook", "${PhoneRequest.`share`.raw} runbook item take-back"),
    )

    private data class Case(val access: String, val inReach: Boolean, val finds: Boolean, val keeps: Boolean, val opened: Boolean)

    private val both = listOf(true, false)
    private val cases = listOf("full", "read").flatMap { access ->
        both.flatMap { inReach -> both.flatMap { finds -> both.flatMap { keeps -> both.map { Case(access, inReach, finds, keeps, it) } } } }
    }

    @Before fun words() = EnglishWords.use()

    private inner class Harness(val test: TestScope) {
        val computer = StandInComputer(reads + pressed)
        private var dialed = false
        val session = PhoneSession(
            mac = mac,
            dialer = { if (dialed) throw PhoneSocketEnded(null) else { dialed = true; computer } },
            scope = test.backgroundScope,
            appVersion = "1.0.0",
            now = { test.testScheduler.currentTime },
            wall = { test.testScheduler.currentTime },
            random = { 1.0 },
            decoding = StandardTestDispatcher(test.testScheduler),
        )
        val community = PhoneCommunity(session.communityHome, script = null)
        private var counted = 0

        fun reach(one: Case) {
            session.start()
            test.runCurrent()
            computer.welcome(0, "reload", access = one.access, changes = listOfNotNull(
                PhoneContract.communityFind.takeIf { one.finds }, PhoneContract.communityTabs.takeIf { one.keeps },
            ))
            test.runCurrent()
            computer.answer()
            test.runCurrent()
            assertEquals(PhoneReach.InReach, session.reach.value)
        }

        /** Runs `work` while the computer answers whatever it is asked. */
        fun answering(work: suspend () -> Unit) {
            val job = test.backgroundScope.launch { work() }
            repeat(40) { if (job.isActive) { test.runCurrent(); computer.answer(); test.runCurrent() } }
            assertEquals("The work ended once the computer answered", false, job.isActive)
        }

        /** The computer stops answering and the patience passes: the session reads it out of reach. */
        fun lose() {
            computer.cancel(1001)
            test.advanceTimeBy(PhoneSession.PATIENCE_MS * 2 + 1)
            test.runCurrent()
            assertEquals(PhoneReach.Lost, session.reach.value)
        }

        /** The presses that reached the computer since they were last taken, each as its channel and what it named. */
        fun taken(): List<String> {
            val sent = computer.invokes.filter { it["channel"].text in pressed }
            return sent.drop(counted).also { counted = sent.size }.map { frame ->
                val named = (frame["args"] as JsonArray).first()
                val words = named.text?.let(::listOf) ?: listOfNotNull(named["kind"].text, named["id"].text, named["ask"].text)
                "${frame["channel"].text} ${words.joinToString(" ")}"
            }
        }
    }

    /**
     * Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a
     * computer that has Find or is too old for it × one that has Added and Mine or is too old for them × each side read
     * before or not × each of the 8 presses the sides offer, 256 cases, on the real session. The rule: a phone sends a
     * press only in reach of a computer that answers its side and lets the phone change things.
     */
    @Test fun aPhoneThatMayOnlyReadOrIsOutOfReachSendsNoPress() {
        assertEquals(256, cases.size * presses.size)
        val wrong = mutableListOf<String>()
        for (one in cases) runTest {
            val h = Harness(this)
            h.reach(one)
            if (one.opened) h.answering {
                for (side in PhoneCommunity.Side.entries) h.community.choose(side)
                h.community.choose(PhoneCommunity.Side.Find)
                h.community.read(fresh = true)
            }
            if (!one.inReach) h.lose()
            for (pressed in presses) {
                var card: String? = null
                h.answering { h.community.choose(pressed.side); card = h.community.press(pressed.press, "row") }
                val goes = one.access == "full" && one.inReach && if (pressed.side == PhoneCommunity.Side.Find) one.finds else one.keeps
                val sent = h.taken()
                if (sent != (if (goes) listOf(pressed.sends) else emptyList<String>())) wrong += "$one, $pressed sent $sent"
                if (card != pressed.card.takeIf { goes }) wrong += "$one, $pressed answered $card"
            }
        }
        assertEquals(emptyList<String>(), wrong)
    }
}
