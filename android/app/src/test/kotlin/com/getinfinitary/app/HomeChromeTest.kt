package com.getinfinitary.app

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The captain's full-screen cards (`docs/android.md`, "Home"): reading a card's words steps the chrome aside, and the
 * top bar's own step, which grows the words' room by its 56 dp and scrolls the face back by as much, never brings it
 * back. The readings are a 320 dp emulator's in the cards top bar journey, offsets and travel in dp, the zone the
 * row's and the lift the bar's alone, as nothing sits under it there.
 */
class HomeChromeTest {
    private fun reading() = HomeChrome().apply { beside = true; topLift = 56f }

    @Test fun theBarsOwnStepAfterAHideIsNoUpwardTravel() {
        val chrome = reading()
        for (offset in listOf(0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 56.0, 59.0, 62.0, 66.0)) chrome.scrolled(offset, 1482.0, 92.0)
        assertTrue("Reading 66 dp down steps the chrome aside", chrome.hidden)
        // The step's scroll lands in the next reading at once: 56 dp up, with 56 dp less travel.
        chrome.scrolled(10.0, 1426.0, 92.0)
        assertTrue("The bar's own step keeps the chrome aside", chrome.hidden)
        chrome.scrolled(14.0, 1426.0, 92.0)
        assertTrue("Reading on keeps it aside", chrome.hidden)
    }
}
