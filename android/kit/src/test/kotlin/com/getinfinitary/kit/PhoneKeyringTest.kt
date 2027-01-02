package com.getinfinitary.kit

import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The keyring password typed on the phone (docs/secrets.md, "From a phone"), as the iPhone's `PhoneKeyringTests` holds
 * it. The rule: the phone sends the keyring password only after its owner confirmed that one request. The home stand-in
 * answers as the home's SecretsSettings.approvals and openKeyring do (src/core/secrets/settings.ts).
 */
class PhoneKeyringTest {
    @Before fun words() = EnglishWords.use()

    private class Home(var store: Map<String, Any>?) : SecretsHome {
        override val computer = "Harbor server"
        override var takesKeyring = true
        var availability = "locked"
        var answer = "unlocked"
        var outOfReach = false
        /** What reached the home and what the person was asked, in order. */
        val events = mutableListOf<String>()
        val sent = mutableListOf<JsonObject>()

        override suspend fun request(channel: PhoneRequest, args: List<JsonElement>): JsonElement {
            if (outOfReach) error("out of reach")
            if (channel == PhoneRequest.`secretKeyring`) {
                events += "send"
                sent += args.first() as JsonObject
                return json(mapOf("answer" to answer))
            }
            return json(mapOf("availability" to availability, "offered" to false, "waiting" to emptyList<Any>(), "store" to store).filterValues { it != null })
        }
    }

    private object NoKeys : ApprovalKeys {
        override suspend fun load(): ApprovalKey? = null
        override suspend fun create(): ApprovalKey = error("no key is made here")
        override suspend fun replace(damage: ApprovalKey.Damage): ApprovalKey = error("no key is made here")
        override val confirmation = "your screen lock"
    }

    private suspend fun TestScope.secrets(home: Home) = PhoneSecrets(home, "Pixel", NoKeys, backgroundScope).also { it.read() }

    /**
     * Every reading of the store, with and without a password taken, every shape of the typed pair, and every answer to
     * the phone's question.
     */
    @Test fun aPasswordIsSentOnlyAfterItsOwnerConfirmedThatRequest() = runTest {
        var cases = 0
        var sends = 0
        for (state in listOf("checking", "locked", "no-keyring", "no-store", "unanswered", "empty", "a-later-state"))
            for (takes in listOf(true, false))
                for ((password, again) in listOf("" to "", "" to "b", "a" to "", "a" to "a", "a" to "b"))
                    for (answer in PhoneBrowserGate.Answer.entries) {
                        val home = Home(mapOf("state" to state, "takesPassword" to takes))
                        val secrets = secrets(home)
                        val reasons = mutableListOf<String>()
                        val said = secrets.openKeyring(password, again) { home.events += "ask"; reasons += it; answer }
                        val makes = state == "no-keyring"
                        val asks = takes && (state == "locked" || (makes && password == again)) && password.isNotEmpty()
                        val expected = if (!asks) emptyList() else if (answer == PhoneBrowserGate.Answer.Yes) listOf("ask", "send") else listOf("ask")
                        val row = "$state takes=$takes '$password' '$again' $answer"
                        assertEquals(row, expected, home.events)
                        if (asks) assertEquals(row, listOf(if (makes) "Make a keyring on Harbor server" else "Unlock the keyring on Harbor server"), reasons)
                        if (expected.size == 2) {
                            assertEquals(row, password, home.sent.single()["value"].text)
                            assertEquals(row, makes, home.sent.single()["create"].flag)
                            assertNull(row, said)
                            sends += 1
                        } else if (asks) assertNotNull(row, said)
                        cases += 1
                    }
        assertEquals(210, cases)
        // Three typed pairs unlock a locked keyring; one makes a missing one.
        assertEquals(4, sends)
    }

    @Test fun eachAnswerIsSaid() = runTest {
        val home = Home(mapOf("state" to "locked", "takesPassword" to true))
        val secrets = secrets(home)
        for ((answer, words) in listOf(
            "wrong" to "That password did not unlock the keyring on Harbor server. Check it and try again.",
            "changed" to "The keyring on Harbor server changed. Check what it needs now and try again.",
            "a-later-answer" to "The keyring on Harbor server did not answer. Try again.",
        )) {
            home.answer = answer
            assertEquals(words, secrets.openKeyring("typed", "") { PhoneBrowserGate.Answer.Yes })
        }
    }

    /** The connection drops before the password's answer: the page stays, with what it last read, to say so. */
    @Test fun aSendThatNeverArrivedKeepsThePage() = runTest {
        val home = Home(mapOf("state" to "locked", "takesPassword" to true))
        val secrets = secrets(home)
        home.outOfReach = true
        assertNotNull(secrets.openKeyring("typed", "") { PhoneBrowserGate.Answer.Yes })
        assertTrue(secrets.showsApprovals)
        assertEquals("locked", secrets.approvals.value?.store?.state)
    }

    /** The page shows wherever the store needs something, and an older computer whose storage is locked names the update. */
    @Test fun thePageShowsWhatTheComputerNeeds() = runTest {
        val home = Home(mapOf("state" to "no-store", "takesPassword" to false, "install" to "sudo apt install gnome-keyring", "installRestarts" to true))
        home.availability = "uninitialized"
        val secrets = secrets(home)
        assertTrue(secrets.showsApprovals && !secrets.homeNeedsUpdate)
        val store = secrets.approvals.value?.store
        assertEquals("sudo apt install gnome-keyring", store?.install)
        assertEquals("Harbor server has no secret store. Install GNOME Keyring there with this line:", store?.words("Harbor server"))

        home.store = null; home.availability = "locked"; home.takesKeyring = false
        secrets.read()
        assertTrue(secrets.homeNeedsUpdate && secrets.showsApprovals)
        // A computer whose TPM keeps the key reads available with nothing asked.
        home.availability = "available"
        secrets.read()
        assertFalse(secrets.homeNeedsUpdate)
        assertNull(secrets.approvals.value?.store)
    }

    /**
     * Each reading the phone takes no password for says what has to change there, and offers Check again while something
     * does. An ask's card loses its own button only where the form takes the password.
     */
    @Test fun aStoreThatTakesNoPasswordSaysWhy() = runTest {
        val screen = "Only the screen of Harbor server opens its secret store."
        val card = PhoneCard.read(json(mapOf("id" to PhoneContract.secretAskCardPrefix + "1", "author" to "host", "title" to "Add a key", "body" to "", "actions" to emptyList<Any>())))
        val button = json(mapOf("default" to true))
        val decline = json(mapOf("declines" to true))
        class Row(val state: String, val takes: Boolean, val words: String?, val again: Boolean)
        for (row in listOf(
            Row("locked", false, screen, true), Row("no-keyring", false, screen, true), Row("locked", true, null, false), Row("no-keyring", true, null, false),
            Row("restart", false, "Secrets stopped because it could not confirm a save. Restart Infinitary on Harbor server to use your secrets again.", true),
            Row("no-store", false, null, true), Row("unanswered", false, null, true), Row("empty", false, null, false),
        )) {
            val secrets = secrets(Home(mapOf("state" to row.state, "takesPassword" to row.takes, "install" to "sudo apt install gnome-keyring")))
            val store = checkNotNull(secrets.approvals.value?.store)
            val name = "${row.state} takes=${row.takes}"
            val said = store.words("Harbor server")
            if (row.words != null) assertTrue("$name: $said", said.endsWith(row.words)) else assertFalse(name, screen in said)
            assertEquals(name, row.again, store.checksAgain)
            assertEquals(name, row.takes, secrets.replaces(button, card))
            assertFalse(name, secrets.replaces(decline, card))
        }
    }
}
