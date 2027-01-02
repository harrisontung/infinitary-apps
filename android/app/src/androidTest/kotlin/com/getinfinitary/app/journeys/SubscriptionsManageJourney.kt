package com.getinfinitary.app.journeys

import android.os.Build
import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `subscriptions-manage` part (scripts/android-test-plan.ts), what the iPhone's `testManageSubscriptionsFromThePhone`
 * checks: a person adds more subscriptions from Settings, renames, pauses and removes them, and signs in again.
 *
 * Data: a test home with Codex connected through its stand-in provider. Completion: Claude's install comes first and a
 * Mac nobody is logged in to says so; the computer's accounts are what each step says; a lapsed account's card opens that
 * account's sign-in and offers the other; a computer without this change is named as the one to update.
 */
@RunWith(AndroidJUnit4::class)
class SubscriptionsManageJourney : SubscriptionStepsJourney() {
    @Test fun managesSubscriptions() {
        launchFresh()
        join()
        home("empty-cards")
        setScreenLock()
        home("sign-ins-codex")
        claudeAndKeys()
        manageAccounts()
        lapsedAccount()

        home("subscriptions-older-home")
        openIntelligence()
        if (!waitForGone(By.res("intelligence-add"), OUT_OF_REACH_MS)) fail("An older computer still offers a sign-in from here\n${dump()}")
        val foot = settingsReveal(By.res("intelligence-foot").text("Update Infinitary on Test Mac mini to make changes."), "which one to update", 40_000)
        assertTrue(foot.text, foot.text.contains("Test Mac mini"))
        picture("subscriptions-older-computer")
    }

    /**
     * From Settings, Intelligence: Antigravity's missing program, Claude's client installed, a Mac nobody is logged in to
     * and the code its page shows, then a typed key.
     */
    private fun claudeAndKeys() {
        openIntelligence()
        addAnother("google-antigravity")
        scrolledTo(By.res("sign-in-command"), "the line to run for Antigravity", 20_000)
        picture("subscriptions-antigravity")
        closeSteps()

        addAnother(CLAUDE)
        says("sign-in-line-0", "Test Mac mini needs Claude Code before you can sign in to Claude.")
        picture("subscriptions-claude-install")
        home("sign-ins-nobody-logged-in")
        press("install")
        scrolledTo(By.res("sign-in-go"), "Continue, once Claude Code is there", 60_000)
        press("go")
        confirm()
        says("sign-in-problem", "Nobody is logged in to that Mac, so macOS keeps its keychain locked.", 30_000)
        scrolledTo(By.res("sign-in-another"), "a way to another subscription")
        looks("subscriptions-claude-locked", "sign-in-problem")

        home("sign-ins-logged-in")
        press("retry")
        confirm()
        scrolledTo(By.res("sign-in-field"), "the field Claude's code goes in", 30_000)
        scrolledTo(By.res("sign-in-open"), "Claude's page")
        looks("subscriptions-claude-code", "sign-in-field")
        enter("phone-claude-code#state")
        connected()
        press("done")

        addAnother(OPENROUTER)
        confirm()
        scrolledTo(By.res("sign-in-field"), "the field the key goes in", 20_000)
        picture("subscriptions-key")
        enter("invented-phone-key")
        connected()
        press("done")
        for (typed in listOf("phone-claude-code#state", "invented-phone-key")) {
            assertEquals("The phone saves nothing typed into a sign-in", "", device.executeShellCommand("run-as $PACKAGE grep -rlF $typed .").trim())
        }
        assertTrue("The app's own files were read", device.executeShellCommand("run-as $PACKAGE ls").contains("files"))
        assertEquals(listOf(CODEX, CLAUDE, OPENROUTER), providers())
    }

    /** Rename, Pause, Resume and Disconnect, each pressed on the phone and read back from the computer. */
    private fun manageAccounts() {
        openAccount(OPENROUTER)
        picture("subscriptions-manage")
        press("rename")
        enter("Side project")
        says("sign-in-title", "Side project", 20_000)
        press("pause")
        scrolledTo(By.res("sign-in-resume"), "Resume, once paused", 20_000)
        assertEquals("Side project", account(OPENROUTER)?.getString("label"))
        assertEquals(false, account(OPENROUTER)?.getBoolean("enabled"))
        press("resume")
        scrolledTo(By.res("sign-in-pause"), "Pause, once resumed", 20_000)
        assertEquals(true, account(OPENROUTER)?.getBoolean("enabled"))
        closeSteps()
        manageByKeyboard()

        openAccount(CLAUDE)
        press("remove")
        scrolledTo(By.res("sign-in-remove-yes"), "the question before disconnecting")
        picture("subscriptions-remove")
        press("remove-yes")
        confirm()
        if (!waitForGone(By.res("sign-in-title"), 20_000)) fail("The steps stayed after disconnecting\n${dump()}")
        assertNull("Disconnected on the computer", account(CLAUDE))
        back()
        if (waitFor(By.res("settings-button"), 5_000) == null) back()
        requireVisible(By.res("settings-button"), "Home, once Settings closed")
    }

    /** The same row and steps from a hardware keyboard alone: Tab reaches each, the step's own field included. */
    private fun manageByKeyboard() {
        pressByKeyboard("intelligence-account-${account(OPENROUTER)?.getString("id")}")
        requireVisible(By.res("sign-in-pause"), "the account's steps, by keyboard", 20_000)
        pressByKeyboard("sign-in-pause")
        requireVisible(By.res("sign-in-resume"), "Resume, once paused by keyboard", 20_000)
        assertEquals(false, account(OPENROUTER)?.getBoolean("enabled"))
        tabTo("sign-in-resume")
        picture("subscriptions-keyboard")
        device.pressKeyCode(KeyEvent.KEYCODE_ENTER)
        requireVisible(By.res("sign-in-pause"), "Pause, once resumed by keyboard", 20_000)
        pressByKeyboard("sign-in-rename")
        requireVisible(By.res("sign-in-field"), "the name's field, by keyboard", 20_000)
        tabTo("sign-in-field")
        device.pressKeyCode(KeyEvent.KEYCODE_MOVE_END)
        device.pressKeyCode(KeyEvent.KEYCODE_S)
        device.pressKeyCode(KeyEvent.KEYCODE_ENTER)
        says("sign-in-title", "Side projects")
        assertEquals("Side projects", account(OPENROUTER)?.getString("label"))
        assertEquals(true, account(OPENROUTER)?.getBoolean("enabled"))
        device.pressKeyCode(KeyEvent.KEYCODE_ESCAPE)
        if (!waitForGone(By.res("sign-in-title"), 10_000)) fail("The steps stayed after Escape\n${dump()}")
    }

    private fun pressByKeyboard(tag: String) {
        tabTo(tag)
        device.pressKeyCode(KeyEvent.KEYCODE_ENTER)
    }

    private fun tabTo(tag: String) {
        repeat(20) {
            // A stop a key scrolled into view can be missing from the cached nodes.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) instrumentation.uiAutomation.clearCache()
            if (waitFor(By.res(tag).focused(true), 500) != null) return
            device.pressKeyCode(KeyEvent.KEYCODE_TAB)
            CardNodes.awaitSettled()
        }
        fail("Tab never reached $tag\n${dump()}")
    }

    /** The first mate's own card about a lapsed sign-in: Sign in opens that account's steps, and Move offers the other. */
    private fun lapsedAccount() {
        home("sign-ins-lapse")
        requireVisible(By.res("card-title"), "the card about the lapsed sign-in", 20_000)
        waitForShownBodyRevealed()
        waitUntilEnabled(By.res("card-action-sign-in"), "Sign in")
        requireVisible(By.res("card-action-move-flagship"), "the other subscription")
        picture("subscriptions-lapsed-card")
        val before = asked().size
        reveal("card-action-sign-in").tapWhenStill()
        confirm()
        says("sign-in-code", "PHNE-4821")
        assertEquals("It renews that account and adds none", listOf("inf:accounts:sign-in"), asked().drop(before))
        home("sign-ins-approve")
        connected()
        press("done")
    }

    private fun openIntelligence() {
        tap(By.res("settings-button"))
        tapSettingsRow("settings-intelligence")
        requireVisible(By.res("intelligence-summary"), "Intelligence", 20_000)
    }

    private fun addAnother(provider: String) {
        settingsReveal(By.res("intelligence-add"), "Connect another subscription", 20_000)
        tap(By.res("intelligence-add"))
        scrolledTo(By.res("sign-in-title"), "the subscriptions to pick from", 20_000)
        if (!exists(choice(provider))) scrolledTo(MORE, "the other subscriptions").tapWhenStill()
        choose(provider)
    }

    private fun openAccount(provider: String) {
        val row = "intelligence-account-${account(provider)?.getString("id")}"
        settingsReveal(By.res(row), "the $provider account", 20_000)
        tap(By.res(row))
        scrolledTo(By.res("sign-in-remove"), "what this phone may do with it", 20_000)
    }

    private companion object {
        val MORE = By.res("sign-in-choice-more")
    }
}
