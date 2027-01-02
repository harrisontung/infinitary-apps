package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneIntent
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.text
import com.getinfinitary.kit.whole
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * INF-20509's ask: what the computer refused is said for the iPhone's eight seconds (docs/ios.md, "Changes show at the
 * tap"). Data: the iPhone kit's Home fixture cards.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class ChangeNoticeTest : PhoneScreenFixture() {
    @Test fun aRefusedPressIsSaidForEightSeconds() {
        val computer = StandInComputer()
        val session = inReach(computer)
        scope.launch {
            runCatching {
                session.change(PhoneIntent.Kind.Choose("c-chart", "life-chart-1", "offer-chart-1"), PhoneCardRequest.`act`,
                    listOf(JsonPrimitive("c-chart"), JsonPrimitive("approve")))
            }
        }
        val sent = { computer.invokes.firstOrNull { it["channel"].text == PhoneCardRequest.`act`.raw } }
        until { sent() != null }
        // The screen's own clock stands still from here, so the notice ages only as far as the test says.
        compose.mainClock.autoAdvance = false
        computer.frame("t" to "result", "id" to sent()!!["id"].whole, "ok" to false, "error" to "The chart was already approved.")
        assertTrue("The refusal is said", frames(200) { showing("change-notice") })
        compose.onNode(hasTestTag("change-notice") and hasAnyDescendant(hasText("The chart was already approved."))).assertExists()
        compose.mainClock.advanceTimeBy(7_500)
        assertTrue("Still said after seven and a half seconds", showing("change-notice"))
        compose.mainClock.advanceTimeBy(600)
        assertTrue("Gone after eight", frames(60) { !showing("change-notice") })
    }
}
