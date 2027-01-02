package com.getinfinitary.app

import android.app.Application
import android.graphics.Picture
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.app.scene.CrewStage
import com.getinfinitary.app.scene.PenSize
import com.getinfinitary.app.scene.PhoneSceneTouches
import com.getinfinitary.app.scene.SceneBoards
import com.getinfinitary.app.scene.ScenePen
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneTask
import com.getinfinitary.kit.StandInComputer
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A task that moves between computers (docs/crew-orbits.md), as this phone draws and says each state of it, in both
 * themes, moving and with animations removed.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w891dp-h411dp-xxhdpi")
class CrewMoveScreensTest : PhoneScreenFixture() {
    @Test fun aWaitingMove() = drawn("waiting", "studio", "Mac mini", "waiting to move to Mac mini")
    @Test fun aWaitingMoveInLight() = drawn("waiting", "studio", "Mac mini", "waiting to move to Mac mini", dark = false)
    @Test fun aWaitingMoveStandingStill() = drawn("waiting", "studio", "Mac mini", "waiting to move to Mac mini", still = true)
    @Test fun aCrossingMove() = drawn("moving", "studio", "Mac mini", "moving to Mac mini")
    @Test fun aCrossingMoveInLight() = drawn("moving", "studio", "Mac mini", "moving to Mac mini", dark = false)
    @Test fun aCrossingMoveStandingStill() = drawn("moving", "studio", "Mac mini", "moving to Mac mini", still = true)
    @Test fun aCrossingMoveToASandbox() = drawn("moving", "cloud:e2b", "E2B", "moving to E2B")
    @Test fun aMoveToSomewhereThisPhoneDoesNotKnow() = drawn("moving", "cloud:a-later-provider", "Later", "moving to Later", known = false)

    @Test fun aMoveHomeNamesTheComputer() =
        assertEquals("moving to Mac", PhoneTask.CrewMove("studio", "this-mac", "moving", "this computer").words("Mac"))

    private fun drawn(state: String, to: String, name: String, words: String, dark: Boolean = true, still: Boolean = false, known: Boolean = true) {
        val tasks = listOf(
            SceneBoards.task("stays"), SceneBoards.task("other", extra = arrayOf("executionDeviceId" to "studio")),
            SceneBoards.task("goes", extra = arrayOf("crewMove" to mapOf("from" to "this-mac", "to" to to, "state" to state), "computerMove" to mapOf("to" to name))),
        )
        val board = mapOf("seq" to 1, "links" to emptyList<Any>(), "tasks" to tasks, "projects" to listOf(mapOf("id" to "p", "name" to "website")))
        val computer = StandInComputer(mapOf(
            PhoneRequest.`board`.raw to SceneBoards.json(board),
            PhoneRequest.`computers`.raw to SceneBoards.json(listOf(mapOf("id" to "studio", "name" to "Mac mini", "inReach" to true))),
        ))
        val session = PhoneSession(mac, { computer }, scope, "1.0.0", decoding = Dispatchers.Main)
        val host = CrewSceneHost(context, session)
        var ready by mutableStateOf(false)
        compose.setContent {
            PhoneLook(dark = dark) {
                Box(Modifier.fillMaxSize().background(LocalPalette.current.background)) {
                    Canvas(Modifier.fillMaxSize()) {
                        if (ready) drawIntoCanvas {
                            host.painter.paint(ScenePen(it.nativeCanvas, density.toDouble()), NOW, still, 0.0)
                        }
                    }
                    CrewStage(session, host, null, Modifier.fillMaxSize())
                }
            }
        }
        session.start()
        until { computer.sent.isNotEmpty() }
        computer.welcome(seq = 0, catchUp = "reload")
        until { computer.answer(); session.reach.value == PhoneReach.InReach }
        until { computer.answer(); session.computers.value.isNotEmpty() && host.painter.input?.roster?.tasks?.size == tasks.size }
        // The stage's first sight of a move, which it then goes on from.
        host.painter.paint(ScenePen(Picture().beginRecording(WIDTH, WIDTH), 1.0), 0.0, still, 0.0)
        compose.runOnIdle { ready = true }
        compose.waitForIdle()
        picture("crew-move-${to.substringAfter(':')}-$state${if (still) "-still" else ""}-${if (dark) "dark" else "light"}")
        val frame = host.painter.crew.current; val roster = host.painter.input!!.roster
        val glyph = frame.glyphs.single { it.taskId == "goes" }
        assertEquals("home", glyph.group)
        assertEquals(known && state == "moving", glyph.crossing)
        assertEquals(if (glyph.crossing) listOf("home" to to) else emptyList<Any>(), frame.moves.map { it.drawing.move.from to it.drawing.move.to })
        assertEquals(state == "waiting", glyph.hop != null)
        val said = PhoneSceneTouches.targets(frame, roster, PenSize(0.0, 0.0), 1.0).single { it.id == "goes" }.words
        assertEquals("$WORKING, $words", said)
        compose.runOnIdle { host.release() }
    }

    private companion object {
        /** Within a hop and a wire's flight, in seconds. */
        const val NOW = 3.1
        const val WIDTH = 2000
        const val WORKING = "Working"
    }
}
