package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/**
 * The Settings presses drawn before the computer answered them, over the readings they change, as the iPhone kit's
 * `PhoneSettingDraws`. A press is drawn again over every newer reading until one that began after its answer is kept,
 * which already holds it.
 */
internal class PhoneSettingDraws<Reading> {
    private enum class State { Sent, Answered, Lost }
    private class Press<Reading>(val id: Int, val reading: Reading, val draw: (JsonElement) -> JsonElement) {
        var state = State.Sent
        /** When its answer came or was lost. */
        var at = 0
    }

    private val presses = mutableListOf<Press<Reading>>()
    /** Orders presses, answers and the starts of readings; a reading is asked for well before it comes. */
    private var clock = 0
    private val newest = mutableMapOf<Reading, Int>()

    /** The start of one reading, or the id of one press. */
    fun tick(): Int = ++clock

    fun press(reading: Reading, draw: (JsonElement) -> JsonElement): Int =
        tick().also { presses += Press(it, reading, draw) }

    fun answered(id: Int) = set(id, State.Answered)

    /** Its answer was lost, so only a reading that begins from here on can say whether the computer made it. */
    fun lost(id: Int) = set(id, State.Lost)

    fun refused(id: Int) { presses.removeAll { it.id == id } }

    private fun set(id: Int, state: State) {
        val now = tick()
        presses.firstOrNull { it.id == id }?.let { it.state = state; it.at = now }
    }

    /**
     * What a reading that came means: whether to keep it, which one that began before the kept one is not, and whether it
     * shows that the computer never made a press whose answer was lost.
     */
    fun read(reading: Reading, begun: Int, answer: JsonElement): Read {
        if (begun <= (newest[reading] ?: 0)) return Read(keep = false, unmade = false)
        newest[reading] = begun
        val here = presses.filter { it.reading == reading }
        val over = here.filter { it.state != State.Sent && it.at < begun }
        val unmade = over.any { lost ->
            // A later press that settles the same field leaves nothing to tell of this one.
            val later = here.filter { it.id > lost.id }
            fun then(first: JsonElement) = later.fold(first) { shown, press -> press.draw(shown) }
            lost.state == State.Lost && !then(lost.draw(answer)).same(then(answer))
        }
        presses.removeAll(over)
        return Read(keep = true, unmade = unmade)
    }

    data class Read(val keep: Boolean, val unmade: Boolean)

    fun over(answer: JsonElement, reading: Reading): JsonElement =
        presses.fold(answer) { shown, press -> if (press.reading == reading) press.draw(shown) else shown }
}

/**
 * What each drawn Settings press changes in the computer's answer, as its own window draws it
 * (src/renderer/src/settings/automationPresses.ts and projectPresses.ts).
 */
internal object PhoneSettingPresses {
    /**
     * Pause or Resume. A paused rule looks for nothing, so it has no next run and no failing look; a resumed one's next
     * run stays the computer's to say.
     */
    fun rule(id: String, action: String): (JsonElement) -> JsonElement = { list ->
        list.patching("rules") { rule ->
            if (rule["id"].text != id) rule else if (action == "pause") paused(rule) else rule.with("state", JsonPrimitive("enabled"))
        }
    }

    val pauseAll: (JsonElement) -> JsonElement = { list ->
        list.patching("rules") { rule -> if (rule["state"].text == "enabled") paused(rule) else rule }
    }

    /** One standing choice of a project, kept under the name it is sent by. */
    fun project(id: String, patch: JsonObject): (JsonElement) -> JsonElement = { repos ->
        JsonArray(repos.list.map { repo ->
            if (repo["id"].text != id) repo else patch.entries.fold(repo) { next, (key, value) -> next.with(key, value) }
        })
    }

    private fun paused(rule: JsonElement): JsonElement =
        rule.with("state", JsonPrimitive("paused")).with("nextFire", JsonNull).with("failing", null)
}

/**
 * The object with a field set, or gone for null. A field that already reads this way is left as sent, since the computer
 * leaves some empty ones out.
 */
private fun JsonElement.with(key: String, value: JsonElement?): JsonElement {
    if (this !is JsonObject || (this[key] ?: JsonNull).same(value ?: JsonNull)) return this
    return JsonObject(if (value == null) this - key else this + (key to value))
}

private fun JsonElement.patching(key: String, change: (JsonElement) -> JsonElement): JsonElement {
    val rows = (this as? JsonObject)?.get(key) as? JsonArray ?: return this
    return JsonObject(this + (key to JsonArray(rows.map(change))))
}

/** Equal as JSON reads: a number typed here as 25.0 is the 25 the computer writes, which their own equality tells apart. */
private fun JsonElement.same(other: JsonElement): Boolean = when {
    this is JsonObject && other is JsonObject -> keys == other.keys && all { (key, value) -> value.same(other.getValue(key)) }
    this is JsonArray && other is JsonArray -> size == other.size && indices.all { this[it].same(other[it]) }
    this is JsonPrimitive && other is JsonPrimitive && !isString && !other.isString && doubleOrNull != null -> doubleOrNull == other.doubleOrNull
    else -> this == other
}
