package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-keyring` part (scripts/android-test-plan.ts), what the iPhone's `testKeyringPasswordFromPhone` checks: a
 * server with no screen and no secret store shows the line that installs one, then takes a new keyring's password typed
 * twice, only after the screen lock confirmed it; once that keyring is locked, an ask to keep a secret takes its password
 * in place of the secret, a wrong one says so and changes nothing, and the right one brings the secret's own field back.
 *
 * Data: the real Secrets controller over a keyring (tests/helpers/phoneKeyring.ts), invented passwords, and the
 * emulator's screen lock PIN for a person's. Completion: the secret is kept, the page shows its approvals switch, and no
 * file or card holds a password.
 */
@RunWith(AndroidJUnit4::class)
class CardsKeyringJourney : SecretsJourney() {
    @Test fun keyringPasswordFromPhone() {
        setScreenLock()
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val start = home("keyring-state", method = "GET")
        val made = start.getString("made")
        val wrong = start.getString("wrong")
        assertFalse("$start", start.getBoolean("missing"))

        // No store yet: the page shows its install line, and reads the store again once the line ran there.
        openPage()
        assertEquals("Test Mac mini has no secret store. Install GNOME Keyring there with this line:", requireVisible(By.res("keyring-state"), "what the keyring needs", 20_000).text)
        val line = requireVisible(By.res("keyring-install"), "the install line").text
        picture("0-keyring-no-store")
        val installed = home("keyring-install")
        assertEquals("$installed", line, installed.getString("ran"))
        assertTrue("$installed", installed.getBoolean("missing"))
        settingsReveal(By.res("keyring-check-again"), "Check again").tapWhenStill()
        eventually("Never said the keyring is not set up", 20_000) {
            device.findObject(By.res("keyring-state"))?.text == "The keyring on Test Mac mini is not set up yet. Secrets keeps its key there."
        }
        goes(By.res("keyring-check-again"))

        // Making it: two that differ send nothing, and neither does a confirmation the person backs out of.
        picture("1-keyring-not-set-up")
        fill(made, wrong)
        says("The two passwords differ.")
        fill(made, made)
        cancelScreenLock()
        says("Not confirmed. No password was sent.")
        assertTrue(home("keyring-state", method = "GET").getBoolean("missing"))
        fill(made, made)
        answerScreenLock()
        requireVisible(By.textStartsWith("The keyring on Test Mac mini is open."), "the open keyring", 20_000)
        goes(By.res("keyring-password"))
        picture("2-keyring-made")
        closePage()

        // Locked again, the ask takes the keyring's password where its secret's field would stand.
        assertTrue(home("keyring-lock").getBoolean("locked"))
        val title = home("secrets-ask-keep").getString("title")
        onCard(title, "keyring-password", "the keyring's password")
        goes(By.res("secret-ask-s1"))
        goes(By.text("Save secret"))
        picture("3-keyring-on-card")
        type(title, "keyring-password", wrong)
        answerScreenLock()
        revealText("That password did not unlock the keyring on Test Mac mini. Check it and try again.", timeout = 20_000)
        assertTrue(home("keyring-state", method = "GET").getBoolean("locked"))
        picture("4-keyring-wrong")
        type(title, "keyring-password", made)
        answerScreenLock()
        type(title, "secret-ask-s1", "sk_test_invented_phone_value")
        cardGone(title)
        val kept = home("secrets-kept", method = "GET")
        assertEquals("$kept", 1, kept.list("entries").size)

        openPage()
        requireVisible(By.res("approval-switch"), "Approves secret uses", 20_000)
        goes(By.res("keyring-state"))
        closePage()

        // Infinitary starts again there with the keyring locked: the notice under the message box unlocks it, then goes.
        assertTrue(home("keyring-restart").getBoolean("locked"))
        assertEquals("The keyring on Test Mac mini is locked. Secrets and sign-ins kept there wait until it is unlocked.",
            requireVisible(By.res("keyring-notice"), "the keyring's notice", 60_000).text)
        picture("5-keyring-notice")
        tap(By.res("keyring-notice-unlock"))
        requireVisible(By.res("keyring-password"), "Keyring password", 20_000)
        put("keyring-password", made)
        picture("6-keyring-notice-sheet")
        sendTakesAPress("Unlock")
        tap(By.res("keyring-send"))
        answerScreenLock()
        goes(By.res("keyring-notice"), 20_000)
        goes(By.res("keyring-password"))
        assertFalse(home("keyring-state", method = "GET").getBoolean("locked"))
        val nowhere = home("keyring-kept-nowhere", method = "GET")
        assertEquals("$nowhere", 0, nowhere.getInt("holding"))
    }

    /** Types a new keyring's password twice and presses Set up keyring. */
    private fun fill(password: String, again: String) {
        requireVisible(By.res("keyring-password"), "Keyring password", 20_000)
        put("keyring-password", password)
        requireVisible(By.res("keyring-again"), "Keyring password again")
        put("keyring-again", again)
        sendTakesAPress("Set up keyring")
        settingsReveal(By.res("keyring-send"), "Set up keyring").tapWhenStill()
    }

    /** `waitUntilEnabled` waits for the shown card, which stands behind Settings and the notice's sheet. */
    private fun sendTakesAPress(why: String) {
        eventually("$why never took a press", 20_000) { device.findObject(By.res("keyring-send"))?.isEnabled == true }
    }

    /** Waited for: a find reads its own node afresh, while the tree around it may still be the one before the redraw. */
    private fun goes(selector: BySelector, timeout: Long = WAIT_MS) {
        if (!waitForGone(selector, timeout)) fail("$selector stayed\n${dump()}")
    }

    private fun says(words: String) {
        eventually("Never said \"$words\"", 20_000) { device.findObject(By.res("keyring-said"))?.text == words }
    }

    private fun openPage() {
        tap(By.res("settings-button"))
        showThisPhoneSide()
        settingsReveal(By.res("settings-approvals"), "Settings' Secrets approvals row").tapWhenStill()
    }

    private fun closePage() {
        repeat(3) {
            if (!exists(By.res("settings-sheet"))) return
            back()
            waitForGone(By.res("settings-back"), 2_000)
        }
        assertTrue("Settings stayed open\n${dump()}", waitForGone(By.res("settings-sheet")))
    }
}
