package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `subscriptions` part (scripts/android-test-plan.ts), what the iPhone's `testSubscriptionsFromThePhone` checks: with
 * no computer window open, a person connects their computer's first subscription from the phone.
 *
 * Data: a test home with no subscription. Completion: Home leads with the first choices and its message box takes
 * nothing; with no screen lock, or a question backed out of, the computer is asked nothing; a code that ran out, a
 * refusal, a cancel and a computer out of reach each say what happened and leave a way on; the computer's one account is
 * the one connected.
 */
@RunWith(AndroidJUnit4::class)
class SubscriptionsJourney : SubscriptionStepsJourney() {
    @Test fun connectsTheFirstSubscription() {
        launchFresh()
        join()
        home("empty-cards")
        says("connect-title", "Connect a subscription to begin", 20_000)
        says("connect-line", "Your first mate on Test Mac mini needs one to answer you.")
        val box = requireVisible(By.res("message-input"), "the message box")
        assertEquals("Connect a subscription first", box.hint)
        assertFalse("The box takes nothing before there is a subscription to answer", box.isEnabled)
        for (provider in listOf(CODEX, CLAUDE, GROK)) scrolledTo(choice(provider), provider)
        scrolledTo(By.res("connect-title"), "Home's heading")
        looks("subscriptions-home", "connect-title")

        // No screen lock: the phone refuses before anything is asked of the computer.
        choose(CODEX)
        says("sign-in-problem", "Set a passcode on this phone or tablet first.")
        assertEquals(emptyList<String>(), asked())
        picture("subscriptions-no-lock")
        closeSteps()

        setScreenLock()
        choose(CODEX)
        cancelScreenLock()
        says("sign-in-problem", "Not confirmed. Nothing was changed.")
        assertEquals(emptyList<String>(), asked())
        picture("subscriptions-not-confirmed")
        closeSteps()

        firstSubscription()
    }

    /**
     * A code that runs out, one the provider refuses, one left with Cancel, then the first subscription itself, whose
     * computer goes out of reach while the code is up.
     */
    private fun firstSubscription() {
        home("sign-ins-short-code")
        choose(GROK)
        confirm()
        says("sign-in-code", "WXYZ-7731")
        says("sign-in-problem", "The code expired.")
        scrolledTo(By.res("sign-in-retry").hasDescendant(By.text("Get a new code")), "a way to a new code")
        picture("subscriptions-code-expired")

        // The page its code is typed on opens over the app, with the code copied. Nothing answers at this one.
        home("sign-ins-local-page")
        press("retry")
        confirm()
        says("sign-in-code", "WXYZ-7731")
        press("copy-open")
        returnToApp()
        says("sign-in-code", "WXYZ-7731")
        home("sign-ins-refuse")
        scrolledTo(By.res("sign-in-problem"), "that the sign-in was refused", 20_000)
        assertFalse("A refused code is gone", exists(By.res("sign-in-code")))
        closeSteps()

        choose(CODEX)
        confirm()
        says("sign-in-code", "PHNE-4821")
        press("cancel")
        if (!waitForGone(By.res("sign-in-code"), 20_000)) fail("The code stayed after Cancel\n${dump()}")
        eventually("The computer never heard Cancel", 20_000) { asked().lastOrNull() == "inf:auth:cancel" }
        home("sign-ins-approve")
        assertEquals("A sign-in left with Cancel adds nothing", emptyList<String>(), providers())
        closeSteps()

        choose(CODEX)
        confirm()
        says("sign-in-code", "PHNE-4821")
        scrolledTo(By.textStartsWith("Waiting for openai.com"), "what the sign-in waits for")
        says("sign-in-foot", "Test Mac mini finishes the sign-in and keeps it. This phone keeps nothing.")
        looks("subscriptions-code", "sign-in-code")
        home("offline")
        if (!waitForGone(By.res("sign-in-code"), OUT_OF_REACH_MS)) fail("The code stayed with the computer out of reach\n${dump()}")
        says("sign-in-line-0", "Test Mac mini is out of reach.")
        picture("subscriptions-out-of-reach")
        // Approved while the phone is away: the computer finishes, and the phone reads how it ended.
        home("sign-ins-approve")
        home("online")
        connected()
        picture("subscriptions-connected")
        press("done")
        if (!waitForGone(By.res("connect-title"), 20_000)) fail("Home still asks for a first subscription\n${dump()}")
        eventually("The box never took a message again", 20_000) { device.findObject(By.res("message-input"))?.isEnabled }
        assertEquals(listOf(CODEX), providers())
        assertEquals("Each add had its own yes", 4, asked().count { it == "inf:accounts:add" })
    }

    /**
     * The provider's page opens over the app, and Back brings the app forward. A browser's first start can take many
     * seconds, and a page that comes up late would cover the app again; an emulator with no browser opens none.
     */
    private fun returnToApp() {
        val opens = device.executeShellCommand("cmd package resolve-activity --brief -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d https://example.com")
        if ('/' in opens && device.wait(Until.gone(By.pkg(PACKAGE).depth(0)), BROWSER_MS) != true) {
            fail("The provider's page never opened over the app\n${dump()}")
        }
        repeat(4) {
            if (waitFor(By.res("sign-in-title"), 2_000) != null) return
            back()
        }
        scrolledTo(By.res("sign-in-title"), "the app, back from the provider's page")
    }

    private companion object {
        const val BROWSER_MS = 60_000L
    }
}
