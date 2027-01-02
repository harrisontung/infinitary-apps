package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * The computer's project settings and the connection to it, as the drawn Settings presses' bounded check drives them.
 * Presses go one at a time, as `PhoneSettings` sends them; the computer may refuse any; two readings may be under way at
 * once and land in either order. A drop loses the press sent and the readings, and refuses the presses that waited. The
 * iPhone's `PhoneSettingOrders.swift` is the same.
 */
internal class PhoneSettingOrders(private val script: List<Move>) {
    enum class Move(val field: String, val value: String) { Reviewed("rigor", "reviewed"), Standard("rigor", "standard"), Queued("delivery", "queue-pr") }
    sealed interface Step {
        data object Press : Step
        data object Take : Step
        data object Refuse : Step
        data object Answer : Step
        data object Ask : Step
        data class Serve(val at: Int) : Step
        data class Land(val at: Int) : Step
        data object Drop : Step
        data object Back : Step
    }
    enum class Heard { Accepted, Refused, Lost }
    private class Pressed(val id: Int, val move: Move) {
        var sent = false
        var made = false
        var heard: Heard? = null
        /** A kept reading that began after its answer came or was lost. */
        var read = false
    }
    private class Asked(val begun: Int, val after: List<Pressed>) { var holds: JsonElement? = null }

    private val draws = PhoneSettingDraws<String>()
    private val pressed = mutableListOf<Pressed>()
    private var said = 0
    private var home: JsonElement = JsonArray(listOf(PhoneJson.obj(
        "id" to JsonPrimitive("buoys"), "rigor" to JsonPrimitive("standard"), "delivery" to JsonPrimitive("direct-pr"),
    )))
    private var held = home
    private val asked = mutableListOf<Asked>()
    private var asks = 0
    private var answer: Boolean? = null
    private var linked = true
    private var dropped = false

    private fun value(repos: JsonElement, move: Move) = repos.list[0][move.field].text
    private fun draw(move: Move) = PhoneSettingPresses.project("buoys", PhoneJson.obj(move.field to JsonPrimitive(move.value)))
    private val shown get() = draws.over(held, "repos")
    /** The press sent and not answered. */
    private val going get() = pressed.firstOrNull { it.sent && it.heard == null }

    fun steps(): List<Step> {
        if (!linked) return listOf(Step.Back)
        val steps = mutableListOf<Step>()
        // A choice that already reads this way is not offered.
        if (pressed.size < script.size && value(shown, script[pressed.size]) != script[pressed.size].value) steps += Step.Press
        if (going != null) { if (answer == null) { steps += Step.Take; steps += Step.Refuse } else steps += Step.Answer }
        // Each answer asks for a reading, and the screen's own arrival asks once more.
        if (asks <= pressed.count { it.heard != null } && asked.size < 2) steps += Step.Ask
        asked.forEachIndexed { at, one -> steps += if (one.holds == null) Step.Serve(at) else Step.Land(at) }
        if (!dropped && going != null) steps += Step.Drop
        return steps
    }

    /** Takes one step, and answers what broke a rule on the way. */
    fun take(next: Step): String? {
        when (next) {
            Step.Press -> {
                val move = script[pressed.size]
                pressed += Pressed(draws.press("repos", draw(move)), move)
                if (value(shown, move) != move.value) return "$move was not drawn at the tap"
            }
            Step.Take -> { val one = going!!; home = draw(one.move)(home); one.made = true; answer = true }
            Step.Refuse -> answer = false
            Step.Answer -> {
                val one = going!!
                one.heard = if (answer == true) Heard.Accepted else Heard.Refused
                if (answer == true) draws.answered(one.id) else draws.refused(one.id)
                answer = null
            }
            Step.Ask -> { asks += 1; asked += Asked(draws.tick(), pressed.filter { it.heard != null }) }
            is Step.Serve -> asked[next.at].holds = home
            is Step.Land -> {
                val one = asked.removeAt(next.at)
                val taken = draws.read("repos", one.begun, one.holds!!)
                if (taken.unmade) said += 1
                if (taken.keep) { held = one.holds!!; one.after.forEach { it.read = true } }
            }
            Step.Drop -> {
                linked = false; dropped = true; asked.clear(); answer = null
                for (one in pressed.filter { it.heard == null }) {
                    one.heard = if (one.sent) Heard.Lost else Heard.Refused
                    if (one.sent) draws.lost(one.id) else draws.refused(one.id)
                }
            }
            Step.Back -> linked = true
        }
        // The next press goes once the one before it is answered.
        if (linked && going == null) pressed.firstOrNull { it.heard == null }?.sent = true
        return broken()
    }

    /**
     * The last press on each field that was not refused is what the screen shows, until a reading asked for after its
     * answer is kept; a field whose every press was refused shows what the computer last said.
     */
    private fun broken(): String? {
        for ((_, here) in pressed.groupBy { it.move.field }) {
            val last = here.lastOrNull { it.heard != Heard.Refused }
            if (last == null) {
                if (value(shown, here.last().move) != value(held, here.last().move)) return "${here.last().move} stays drawn, refused"
            } else if ((last.heard != Heard.Lost || !last.read) && value(shown, last.move) != last.move.value) return "${last.move} was taken back early"
        }
        return null
    }

    /** How the presses ended once everything has landed, and the rule that broke. */
    fun atRest(): Pair<List<String>, String?> =
        pressed.map { "${it.heard}${if (it.made) ", made" else ""}${if (it.read) ", read" else ""}" } to brokenAtRest()

    private fun brokenAtRest(): String? {
        if (pressed.any { it.heard != Heard.Refused && !it.read }) return null
        if (shown != home) return "the screen shows $shown, and the computer holds $home"
        val may = pressed.filter { it.heard == Heard.Lost && !it.made }
        // A later press that was sent on the same field took its place on the screen, and answers for it.
        val never = may.count { press ->
            value(home, press.move) != press.move.value &&
                pressed.drop(pressed.indexOf(press) + 1).none { it.move.field == press.move.field && it.sent }
        }
        return if (said < never || said > may.size) "$never lost presses were never made, and $said were told" else null
    }

    companion object {
        fun everyOrder(script: List<Move>) =
            EveryOrder({ PhoneSettingOrders(script) }, PhoneSettingOrders::steps, PhoneSettingOrders::take, PhoneSettingOrders::atRest).run()
    }
}
