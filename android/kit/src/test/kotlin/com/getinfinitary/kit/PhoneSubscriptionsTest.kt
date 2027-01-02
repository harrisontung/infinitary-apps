package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the app adds to the computer's own steps (docs/android/subscriptions.md): it asks the owner
 * once for each `confirm`, sends each request as the script gives it, hands typed words only to the sign-in and prompt
 * the field names, never to the script, and tells the script what came back. The script stand-in answers from a list;
 * what each step says is `phoneSignIn.test.ts`'s, and the rules across every order `phone-sign-in-rules.bounded.test.ts`'s.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneSubscriptionsTest {
    private class Home : SubscriptionsHome {
        val asked = mutableListOf<Pair<PhoneRequest, List<JsonElement>>>()
        val waits = mutableListOf<Boolean>()
        var answer: suspend (PhoneRequest) -> JsonElement = { JsonNull }
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            asked += channel to args
            this.waits += waits
            return answer(channel)
        }
        override val name = "harbor"
        override var inReach = true
        override val canChange = true
        override val namesSignIns = true
        override var onFlow: ((JsonElement) -> Unit)? = null
        fun sent(channel: PhoneRequest) = asked.filter { it.first == channel }.map { it.second }
    }

    private class Harness(test: TestScope, private val answers: List<PhoneBrowserGate.Answer> = listOf(PhoneBrowserGate.Answer.Yes)) {
        val home = Home()
        val events = mutableListOf<JsonElement>()
        val reasons = mutableListOf<String>()
        val copied = mutableListOf<String>()
        /** What the script answers next, by the event's type; anything else draws nothing. */
        val says = mutableMapOf<String, JsonElement>()
        private val script = PhoneSettingsScript { name, input ->
            if (name != "signIn") return@PhoneSettingsScript PhoneJson.write(StandInComputer.json(mapOf(
                "title" to "Connect", "line" to "", "choices" to emptyList<String>(), "box" to "Connect a subscription first")))
            val event = PhoneJson.format.parseToJsonElement(input)["event"] ?: error("no event")
            events += event
            PhoneJson.write(says[event["type"].text] ?: out())
        }
        val subscriptions = PhoneSubscriptions(home, script, test.backgroundScope, { reasons += it; answers[reasons.size - 1] }, { copied += it })
        fun event(type: String) = events.last { it["type"].text == type }
    }

    private companion object {
        fun out(step: Any? = null, vararg effects: Map<String, Any?>): JsonElement =
            StandInComputer.json(mapOf("state" to mapOf("at" to "flow"), "step" to step, "effects" to effects.toList()))
        val asksForKey = mapOf(
            "id" to "flow", "title" to "Connect", "lines" to emptyList<String>(), "choices" to emptyList<String>(),
            "links" to emptyList<String>(), "buttons" to emptyList<String>(),
            "field" to mapOf("label" to "Key", "secret" to true, "send" to "Submit", "sending" to false,
                "answer" to mapOf("signInId" to "one", "promptId" to "p1")),
        )
        val add = mapOf("do" to "send", "id" to "one", "channel" to "inf:accounts:add", "args" to listOf("xai"))
    }

    @Test fun asksItsOwnerOnceAndSendsOnlyWhatTheScriptGives() = runTest {
        val t = Harness(this)
        t.says["connect"] = out(null, mapOf("do" to "confirm", "id" to "one", "reason" to "Connect Grok on harbor"))
        t.says["confirmed"] = out(null, add)
        t.subscriptions.connect("xai", from = PhoneSubscriptions.Place.Home)
        runCurrent()
        assertEquals(listOf("Connect Grok on harbor"), t.reasons)
        assertEquals("yes", t.event("confirmed")["answer"].text)
        assertEquals("one", t.event("confirmed")["id"].text)
        assertEquals(listOf(listOf(JsonPrimitive("xai"))), t.home.sent(PhoneRequest.`accountAdd`))
        assertTrue(t.event("sent")["ok"].flag)
    }

    @Test fun saysNoAndAPhoneWithNoLockApart() = runTest {
        val t = Harness(this, listOf(PhoneBrowserGate.Answer.No, PhoneBrowserGate.Answer.NoLock))
        t.says["connect"] = out(null, mapOf("do" to "confirm", "id" to "one", "reason" to "Connect"))
        for (answer in listOf("no", "no-lock")) {
            t.subscriptions.connect("xai", from = PhoneSubscriptions.Place.Home)
            runCurrent()
            assertEquals(answer, t.event("confirmed")["answer"].text)
        }
        assertEquals(emptyList<Any>(), t.home.sent(PhoneRequest.`accountAdd`))
    }

    @Test fun typedWordsReachOnlyTheSignInItsFieldNames() = runTest {
        val t = Harness(this)
        val answered = CompletableDeferred<JsonElement>()
        t.home.answer = { if (it == PhoneRequest.`authAnswer`) answered.await() else JsonNull }
        t.says["connect"] = out(asksForKey)
        t.says["answered"] = out(asksForKey)
        t.subscriptions.connect("openrouter", from = PhoneSubscriptions.Place.Settings)
        runCurrent()
        t.subscriptions.enter("the-key")
        t.subscriptions.enter("the-key")
        runCurrent()
        assertEquals(listOf(listOf("p1", "the-key", "one").map(::JsonPrimitive)), t.home.sent(PhoneRequest.`authAnswer`))
        assertTrue(t.subscriptions.state.value.sending)
        answered.completeExceptionally(PhoneError.Unavailable)
        runCurrent()
        assertFalse(t.subscriptions.state.value.sending)
        assertTrue(t.event("answered")["away"].flag)
        assertFalse("The script never holds what was typed", t.events.any { PhoneJson.write(it).contains("the-key") })
    }

    @Test fun opensOnlyAWebPageAndCopiesTheCode() = runTest {
        val t = Harness(this)
        t.says["press"] = out(asksForKey, mapOf("do" to "copy", "text" to "WDJB"), mapOf("do" to "open", "url" to "intent://steal"))
        t.subscriptions.press("copy-open")
        runCurrent()
        assertEquals(listOf("WDJB"), t.copied)
        assertNull(t.subscriptions.state.value.page)
        t.says["press"] = out(asksForKey, mapOf("do" to "open", "url" to "https://auth.openai.com/codex/device"))
        t.subscriptions.press("open")
        runCurrent()
        assertEquals("https://auth.openai.com/codex/device", t.subscriptions.state.value.page)
    }

    @Test fun anInstallNeverCountsAsAComputerThatStoppedAnswering() = runTest {
        val t = Harness(this)
        t.says["press"] = out(null, mapOf("do" to "send", "id" to "install", "channel" to "inf:auth:install-client", "args" to listOf("claude")))
        t.subscriptions.press("install")
        runCurrent()
        assertEquals(PhoneRequest.`installClient`, t.home.asked.single().first)
        assertFalse(t.home.waits.single())
    }

    @Test fun readsARunningSignInAgainOnReturn() = runTest {
        val t = Harness(this)
        t.subscriptions.returned()
        runCurrent()
        assertEquals("Nothing runs, so nothing is asked", emptyList<Any>(), t.events)
        t.subscriptions.connect("xai", from = PhoneSubscriptions.Place.Home)
        runCurrent()
        t.home.inReach = false
        t.subscriptions.returned()
        runCurrent()
        assertEquals("look", t.events.last()["type"].text)
        t.home.inReach = true
        t.subscriptions.returned()
        runCurrent()
        assertEquals("reached", t.events.last()["type"].text)
        t.home.onFlow?.invoke(JsonArray(emptyList()))
        runCurrent()
        assertEquals("flow", t.events.last()["type"].text)
    }
}
