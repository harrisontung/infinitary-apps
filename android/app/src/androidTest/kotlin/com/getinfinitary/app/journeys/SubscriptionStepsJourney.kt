package com.getinfinitary.app.journeys

import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiObject2
import org.json.JSONObject
import org.junit.Assert.fail

/**
 * What the two subscription journeys share: reading and pressing the steps, and the computer's accounts as its stand-in
 * providers leave them (tests/helpers/phoneSignIns.ts), so nobody signs in to anything real. The emulator's screen lock
 * PIN stands in for a person's.
 */
abstract class SubscriptionStepsJourney : SecretsJourney() {
    /**
     * A part of Home's first choices or of the step shown, scrolled to as a person scrolls: on a small phone either can
     * run past the screen, and a row below its view still reads as on screen, where a tap would land on what covers it.
     */
    protected fun scrolledTo(selector: BySelector, why: String, timeout: Long = WAIT_MS): UiObject2 {
        val deadline = SystemClock.uptimeMillis() + timeout
        var forward = true
        do {
            val view = scroller()
            val frame = view?.let { node -> Rect().also(node::getBoundsInScreen) }
            val found = waitFor(selector, 500)
            val place = runCatching { found?.visibleBounds }.getOrNull()
            if (found != null && place != null && (frame == null || frame.contains(place.centerX(), place.centerY()))) return found
            if (view != null && !CardNodes.scroll(view, forward)) forward = !forward
        } while (SystemClock.uptimeMillis() < deadline)
        throw AssertionError("Never showed: $why\n${dump()}")
    }

    private fun scroller(): AccessibilityNodeInfo? {
        fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            val name = node?.viewIdResourceName.orEmpty()
            if (name.startsWith("sign-in-step-") || name == "connect-home") return node
            return (0 until (node?.childCount ?: 0)).firstNotNullOfOrNull { find(node?.getChild(it)) }
        }
        // The step's sheet is a window of its own, over Home's.
        val found = instrumentation.uiAutomation.windows.mapNotNull { find(it.root) }
        return found.firstOrNull { it.viewIdResourceName != "connect-home" } ?: found.firstOrNull()
    }

    protected fun choose(provider: String) = scrolledTo(choice(provider), provider).tapWhenStill()

    protected fun choice(provider: String) = By.res("sign-in-choice-provider:$provider")

    /** The part tagged `tag` once it says `words`. */
    protected fun says(tag: String, words: String, timeout: Long = 20_000): UiObject2 = scrolledTo(By.res(tag).textContains(words), "$tag saying \"$words\"", timeout)

    protected fun connected() = says("sign-in-title", "is connected on Test Mac mini.", 40_000)

    protected fun press(id: String) {
        eventually("$id never took a press", 20_000) { scrolledTo(By.res("sign-in-$id"), id).isEnabled }
        scrolledTo(By.res("sign-in-$id"), id).tapWhenStill()
    }

    /** Fills the step's field through its own set-text action, so no keyboard rises over its button. */
    protected fun enter(words: String) {
        withLatest("the step's field", find = { scrolledTo(By.res("sign-in-field"), "the step's field") }) { it.text = words }
        press("send")
    }

    /** Back leaves the steps as Close does; a keyboard still up takes the first. */
    protected fun closeSteps() {
        keyboardDownIfUp()
        back()
        if (!waitForGone(By.res("sign-in-title"), 10_000)) fail("The steps stayed after Back\n${dump()}")
    }

    /** The person's own yes, which the computer hears as one request. */
    protected fun confirm() {
        val before = asked().size
        answerScreenLock()
        eventually("The computer never heard the request the person confirmed", 30_000) { asked().size > before }
    }

    protected fun looks(name: String, tag: String) {
        picture(name)
        night(true)
        scrolledTo(By.res(tag), "$tag in dark", 20_000)
        picture("$name-dark")
        night(false)
        scrolledTo(By.res(tag), "$tag back in light", 20_000)
    }

    protected fun asked(): List<String> = home("sign-ins-state", method = "GET").getJSONArray("asked").strings()

    protected fun accounts(): List<JSONObject> = home("sign-ins-state", method = "GET").getJSONArray("accounts").objects()

    protected fun providers(): List<String> = accounts().map { it.getString("providerId") }

    protected fun account(provider: String): JSONObject? = accounts().firstOrNull { it.getString("providerId") == provider }

    protected companion object {
        const val CODEX = "openai-codex"
        const val CLAUDE = "anthropic-claude"
        const val GROK = "xai"
        const val OPENROUTER = "openrouter"
    }
}
