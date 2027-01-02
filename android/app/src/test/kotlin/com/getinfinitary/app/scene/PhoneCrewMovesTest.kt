package com.getinfinitary.app.scene

import com.getinfinitary.kit.PhoneComputerPresence
import com.getinfinitary.kit.bool
import com.getinfinitary.kit.get
import com.getinfinitary.kit.isNull
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlin.math.abs
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A task that moves between computers (docs/crew-orbits.md): the phone follows its record, lifts its wires and seats its
 * crew as the desktop's stage did, replayed from histories that stage wrote (scripts/generate-phone-scene.ts). The
 * iPhone's twin is PhoneCrewMovesTests.
 */
class PhoneCrewMovesTest {
    init { SceneFixtures.install() }
    private val readings = SceneFixtures.readings("PhoneCrewMoves")

    @Test
    fun eachMoveFollowsItsRecordAsTheDesktopsDoes() {
        for (seed in readings["seeds"].list) assertEquals(seed.list[1].double(), PhoneCrewMoves.seed(seed.list[0].text!!), 1e-9)
        assertEquals(readings["way"].text, PhoneCrewMoves.wayOf("b", "a"))
        val histories = readings["histories"].list
        assertTrue(histories.isNotEmpty())
        for ((h, history) in histories.withIndex()) {
            val moves = PhoneCrewMoves()
            for ((n, step) in history.list.withIndex()) {
                val record = step["record"]; val id = record["id"].text!!; val at = record["at"].text
                val said = record["said"].takeUnless { it.isNull }
                    ?.let { PhoneCrewMoves.Said(it["from"].text!!, it["to"].text!!, it["state"].text == "moving") }
                if (at == null) moves.forget(id) else moves.record(id, at, said, record.d("now"), record["opened"].bool!!)
                moves.step(step.d("now"), step["still"].bool!!, step.d("elapsed"))
                val shown = moves.all.map { move ->
                    val way = moves.way(move)
                    listOf(move.id, move.from, move.to, move.phase.name.lowercase(), moves.otherSeat(move.id)) to listOf(way.shared, way.thin)
                }
                val desktop = step["moves"].list.map { move -> move.list.take(5).map { it.text } to move.list.drop(5).map { it.double() } }
                assertEquals("history $h, step $n", desktop.map { it.first }, shown.map { it.first })
                same("history $h, step $n", desktop.map { it.second }, shown.map { it.second })
            }
        }
    }
    private fun JsonElement?.double() = listOf(this!!).let { kotlinx.serialization.json.JsonArray(it).doubles()[0] }

    @Test
    fun itsWiresAreWhereTheDesktopDrawsThem() {
        fun point(e: JsonElement?) = Pt(e.d("x"), e.d("y"))
        fun side(e: JsonElement?) = PhoneCrewMoves.Side(point(e), e.d("size"), e.d("alpha"), e.d("work"), e.d("strength"))
        fun group(e: JsonElement?) = PhoneCrewMoves.Group(point(e), e["home"].bool!!)
        val samples = readings["wires"].list
        assertTrue(samples.isNotEmpty())
        for (sample in samples) {
            val solid = CharacterCatalog.shared.solids[sample["tier"].text!!]!!; val times = sample["move"]
            val move = PhoneCrewMoves.Move(
                "crew-1", "a", "b", PhoneCrewMoves.Phase.valueOf(sample["phase"].text!!.uppercase()), times.d("askedAt"), times.d("crossAt"), times.d("endAt"),
            )
            val src = side(sample["src"]); val to = group(sample["to"]); val now = sample.d("now"); val still = sample["still"].bool!!; val shared = sample.d("shared")
            val hop = PhoneCrewMoves.hop(move, PhoneCrewMoves.unit(src.point, to.point), now, still)
            val (strokes, dots) = PhoneCrewMoves.wires(
                solid, PhoneCrewMoves.Drawing(move, PhoneCrewMoves.Way(shared, shared), 0.7, group(sample["from"]), to, hop, now, still), src, side(sample["dst"]),
            )
            val name = "${sample["tier"].text} ${sample["phase"].text} at $now"
            same(name, sample["strokes"].doubleLists(), strokes.map { listOf(it.a.x, it.a.y, it.b.x, it.b.y, it.heat, it.glow, it.alpha, it.width) })
            same(name, sample["dots"].doubleLists(), dots.map { listOf(it.at.x, it.at.y, it.r, it.heat, it.alpha) })
        }
        for (sample in readings["hops"].list) {
            val move = PhoneCrewMoves.Move("crew-2", "a", "b", PhoneCrewMoves.Phase.WAITING, 0.0, 0.0, 0.0)
            val hop = PhoneCrewMoves.hop(move, Pt(1.0, 0.0), sample.d("now"), sample["still"].bool!!)
            val out = sample["out"].takeUnless { it.isNull }
            if (out == null) assertNull(hop) else same("hops", listOf(out.doubles()), listOf((0 until 12).map { PhoneCrewMoves.hopAt(hop!!, it, 12) }))
        }
    }
    private fun same(name: String, desktop: List<List<Double>>, shown: List<List<Double>>) {
        assertEquals(name, desktop.size, shown.size)
        for ((a, b) in desktop.zip(shown)) assertTrue("$name: $b is not $a", a.size == b.size && a.zip(b).all { (x, y) -> abs(x - y) < 2e-3 })
    }

    /**
     * Each crewmate is drawn once, or as one pair of halves while its work crosses, whole only in the group its record
     * names, and a move that ended leaves nothing behind: no wire, no seat and no name.
     */
    @Test
    fun wholeBoardsAreDrawnAsTheDesktopDrewThem() {
        val boards = readings["boards"].list
        assertTrue(boards.isNotEmpty())
        for ((b, reading) in boards.withIndex()) {
            val presence = reading["devices"].list.map { PhoneComputerPresence(it["id"].text!!, it["name"].text!!, it["inReach"].bool!!) }
            val motion = PhoneSceneMotion(); val cache = PhoneSceneRoster.Cache()
            for ((n, step) in reading["steps"].list.withIndex()) {
                val rows = step["rows"].list.map { row -> row(row["id"].text!!, row["at"].text!!, row["move"].takeUnless { it.isNull }) }
                val roster = cache.read(SceneBoards.board(n + 1, rows), presence, "Mac", true, 1, n)
                for (frame in step["frames"].list) {
                    val name = "board $b, step $n, at ${frame.d("now")}"; val drawn = motion.frame(roster, frame.d("now") / 1000, false)
                    val live = drawn.glyphs.filter { roster.order[it.taskId] != null }
                    assertEquals(name, roster.tasks.map { it.id }.sorted(), live.map { it.taskId }.sorted())
                    assertEquals(name, live.filter { it.crossing }.map { it.taskId }.sorted(), drawn.moves.map { it.id }.sorted())
                    val moves = drawn.moves.associate { it.id to it.drawing.move }
                    val shown = live.associate { glyph ->
                        glyph.taskId to (moves[glyph.taskId]?.let { listOf("halves", glyph.group, it.from, it.to) }
                            ?: listOf(if (glyph.hop == null) "whole" else "hops", glyph.group))
                    }
                    assertEquals(name, (frame["drawn"] as JsonObject).mapValues { (_, v) -> v.list.map { it.text!! } }, shown)
                    val names = frame["names"].takeUnless { it.isNull } ?: continue
                    assertEquals(name, names.list.map { it.text!! }.sorted(), roster.computers.drop(1).map { it.name }.sorted())
                }
            }
        }
    }
    private fun row(id: String, at: String, move: JsonElement?) = SceneBoards.task(id).apply {
        if (at.startsWith("cloud:")) put("sandbox", mapOf("provider" to at.drop(6))) else if (at != "this-mac") put("executionDeviceId", at)
        move?.let { put("crewMove", it) }
    }
}
