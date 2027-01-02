package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone kit's `PhoneIntents.json`, the table every app replays, as this kit reads it. */
internal object PhoneIntentFixture {
    val json: JsonElement = iosFixture("PhoneIntents.json")

    fun named(group: String): Set<String> = (json["windowOnly"][group] as JsonObject).keys

    /** The phones make this press; the table names each kind they do not. */
    fun isPhones(intent: JsonElement): Boolean = intent["kind"].text !in named("kinds")

    /** A message that replaces another is two presses here, the take back made first (`replace`). */
    fun kinds(json: JsonElement): List<PhoneIntent.Kind> {
        val card = json["card"].text.orEmpty()
        val lifecycle = json["lifecycle"].text
        val offer = json["offer"].text
        val task = json["task"].text.orEmpty()
        val before = json["before"]
        fun count() = (before as JsonPrimitive).content.toInt()
        return when (json["kind"].text) {
            "close" -> listOf(PhoneIntent.Kind.Close(card, lifecycle, offer))
            "choose" -> listOf(PhoneIntent.Kind.Choose(card, lifecycle, offer))
            "putAside" -> listOf(PhoneIntent.Kind.PutAside(card, lifecycle, offer))
            "bringBack" -> listOf(PhoneIntent.Kind.BringBack(card))
            "seen" -> listOf(PhoneIntent.Kind.Seen(card, lifecycle, json["update"].text!!))
            "reply" -> listOf(PhoneIntent.Kind.Reply(card, json["text"].text!!, count()))
            "send" -> listOfNotNull(
                json["replaces"].text?.let { PhoneIntent.Kind.TakeBack(it) },
                PhoneIntent.Kind.Send(json["round"]["you"].text!!, before["you"].text?.let { TurnMark(it, before["previous"].text, before["ask"].text) }),
            )
            "takeBack" -> listOf(PhoneIntent.Kind.TakeBack(json["ask"].text!!))
            "start" -> listOf(PhoneIntent.Kind.Start(task, json["move"].text!!))
            "finish" -> listOf(PhoneIntent.Kind.Finish(task, TaskEnding.entries.first { it.raw == json["ending"].text }, json["note"].text))
            "drop" -> listOf(PhoneIntent.Kind.Drop(task))
            "queue" -> listOf(PhoneIntent.Kind.Queue(task))
            "unqueue" -> listOf(PhoneIntent.Kind.Unqueue(task))
            "pin" -> listOf(PhoneIntent.Kind.Pin(task, json["on"] == JsonPrimitive(true)))
            "interrupt" -> listOf(PhoneIntent.Kind.Interrupt(task))
            "steer" -> listOf(PhoneIntent.Kind.Steer(task, json["line"]["text"].text!!, count()))
            else -> error("The table names a kind this phone neither draws nor leaves to the window: ${json["kind"]}")
        }
    }

    fun ledger(intents: List<JsonElement>, at: Long = 0) = PhoneIntentLedger().apply { intents.flatMap(::kinds).forEach { add(it, at) } }

    /** `json` with each field of `fields` in place of its own. */
    fun with(json: JsonElement, fields: JsonElement?): JsonObject = JsonObject((json as JsonObject) + (fields as? JsonObject).orEmpty())

    /** The home's entry `entry` names, with its own fields over it. */
    fun of(home: JsonElement?, entry: JsonElement?): JsonObject = with(home.list.first { it["id"].text == entry["of"].text }, entry["with"])
}

/**
 * "when i use my macbook to control my first mate on mac mini and i'm on a slow network, almost every action i take has a
 * delay", and the approved plan's one fixture: the window and both phones replay every kind's fold and evidence and what
 * becomes of presses, so the three cannot drift. The cards' half is [PhoneIntentsTest].
 */
class PhoneIntentFixtureTest {
    private val table = PhoneIntentFixture.json
    private fun JsonElement?.phones() = this["intents"].list.all(PhoneIntentFixture::isPhones)

    @Test fun drawsTheLastTurnAsTheWindowDoes() {
        val turns = table["turns"]
        for (fold in turns["folds"].list.filter { it.phones() }) {
            val intents = PhoneIntentFixture.ledger(fold["intents"].list).intents
            val sending = intents.count { it.kind is PhoneIntent.Kind.Send }
            val turn = PhoneIntentFold.lastTurn(PhoneIntentFixture.with(turns["home"]!!, fold["with"]), intents)
            val shown = listOfNotNull(turn, turn["previous"].takeUnless { it is JsonNull }).mapIndexed { place, round ->
                listOf(round["you"].text, if (place < sending) "sending" else if (round["takenBack"] == JsonPrimitive(true)) "reverted" else "said")
            }
            assertEquals(fold["name"].text, fold["shows"].list.map { row -> row.list.map { it.text } }, shown)
        }
    }

    @Test fun readsATurnAsTheWindowDoes() {
        for (entry in table["turns"]["evidence"].list.filter { PhoneIntentFixture.isPhones(it["intent"]!!) }) {
            val says = PhoneIntentLedger.evidence(PhoneIntentFixture.kinds(entry["intent"]!!).first(), PhoneSnapshot.Turn(entry["turn"]))
            assertEquals(entry["name"].text, entry["says"].text, says?.name?.lowercase())
        }
    }

    @Test fun drawsATaskAsTheWindowDoes() {
        val tasks = table["tasks"]
        val at = (tasks["at"] as JsonPrimitive).content.toLong()
        for (fold in tasks["folds"].list.filter { it.phones() }) {
            val name = fold["name"].text
            val row = tasks["home"].list.first { it["id"] == fold["task"] }
            val home = PhoneIntentFixture.with(row, fold["moves"]?.let { JsonObject(mapOf("moves" to it)) })
            val shown = PhoneIntentFold.task(PhoneTask.read(home), PhoneIntentFixture.ledger(fold["intents"].list, at).intents)
            val shows = (fold["shows"] as JsonObject).toMutableMap()
            if (shows.remove("stopping") == JsonPrimitive(true)) shows["activity"] = JsonPrimitive("stopping")
            val expected = PhoneTask.read(PhoneIntentFixture.with(home, JsonObject(shows)))
            for (field in shows.keys - PhoneIntentFixture.named("fields")) assertEquals("$name: $field", value(field, expected), value(field, shown))
            for ((move, ok) in (fold["offers"] as? JsonObject).orEmpty()) {
                assertEquals("$name: $move", ok == JsonPrimitive(true), shown.moves?.get(move)?.ok)
            }
        }
    }

    /** Throws for a field this phone's task does not hold. */
    private fun value(field: String, task: PhoneTask): Any? =
        PhoneTask::class.java.getDeclaredField(field).apply { isAccessible = true }.get(task)

    @Test fun readsATaskAsTheWindowDoes() {
        val tasks = table["tasks"]
        for (entry in tasks["evidence"].list.filter { PhoneIntentFixture.isPhones(it["intent"]!!) }) {
            val kind = PhoneIntentFixture.kinds(entry["intent"]!!).first()
            val task = PhoneIntentFixture.with(tasks["home"].list.first { it["id"] == entry["intent"]["task"] }, entry["with"])
            for (snapshot in listOf(PhoneSnapshot.Task(task), PhoneSnapshot.Board(board(task))))
                assertEquals(entry["name"].text, entry["says"].text, PhoneIntentLedger.evidence(kind, snapshot)?.name?.lowercase())
        }
    }

    private fun board(vararg tasks: JsonElement): PhoneBoard =
        PhoneBoard.read(json(mapOf("seq" to 41, "tasks" to emptyList<Any>(), "projects" to emptyList<Any>()))).copy(tasks = tasks.map(PhoneTask::read))

    @Test fun drawsACrewmatesLinesAsTheWindowDoes() {
        val crew = table["crew"]
        val home = PhoneCrew.read(crew["home"]!!)
        for (fold in crew["folds"].list) {
            val shown = PhoneIntentFold.crew(home, PhoneIntentFixture.ledger(fold["intents"].list).intents)
            assertEquals(fold["name"].text, fold["shows"].list,
                shown.lines.map { JsonArray(listOf(JsonPrimitive(it.words ?: it.kind), JsonPrimitive(it.sending))) })
        }
        for (entry in crew["evidence"].list) {
            val held = PhoneCrew.read(PhoneIntentFixture.with(crew["home"]!!, JsonObject(mapOf("lines" to entry["lines"]!!))))
            val says = PhoneIntentLedger.evidence(PhoneIntentFixture.kinds(entry["intent"]!!).first(), PhoneSnapshot.Crew(held))
            assertEquals(entry["name"].text, entry["says"].text, says?.name?.lowercase())
        }
    }

    @Test fun settlesPressesAsTheWindowDoes() {
        val cases = table["settles"]["cases"].list
        assertTrue(cases.isNotEmpty())
        for (entry in cases) {
            val ledger = PhoneIntentLedger()
            val names = mutableMapOf<Int, String>()
            val told = mutableListOf<String?>()
            var welcome = 1
            for ((place, step) in entry["steps"].list.withIndex()) {
                val press = step["press"].text
                val id = names.entries.firstOrNull { it.value == press }?.key ?: 0
                val ended = when (step["do"].text) {
                    "press" -> { names[ledger.add(PhoneIntentFixture.kinds(step["intent"]!!).first())] = press!!; emptyList() }
                    "accept" -> ledger.step(PhoneIntentLedger.Event.Accepted(id, welcome))
                    "refuse" -> ledger.step(PhoneIntentLedger.Event.Refused(id))
                    "lose" -> ledger.step(PhoneIntentLedger.Event.Lost(id, welcome))
                    "wait" -> ledger.step(PhoneIntentLedger.Event.Waited(id))
                    "open" -> { ledger.recordOpened(step["task"].text!!); emptyList() }
                    "close" -> ledger.step(PhoneIntentLedger.Event.RecordClosed(step["task"].text!!))
                    "see" -> {
                        if (step["read"].text == "after") welcome += 1
                        val read = if (step["read"].text == "replayed") PhoneIntentLedger.REPLAYED else welcome
                        ledger.step(PhoneIntentLedger.Event.Heard(snapshot(step), read))
                    }
                    else -> error("This phone knows no step ${step["do"]}")
                }
                told += ended.filter { it.end == IntentEnd.Refused || it.end == IntentEnd.Unconfirmed }.map { names[it.intent.id] }
                val at = "${entry["name"].text}, step ${place + 1}, ${step["do"].text}"
                step["pending"]?.let { drawn -> assertEquals("$at: drawn", drawn.list.map { it.text }, ledger.drawn.map { names[it.id] }) }
                step["told"]?.let { said -> assertEquals("$at: told", said.list.map { it.text }, told) }
            }
        }
    }

    private fun snapshot(step: JsonElement): PhoneSnapshot = when {
        step["cards"] != null -> PhoneSnapshot.Cards(step["cards"].list.map { PhoneCard.read(PhoneIntentFixture.of(table["home"], it)) })
        step["thread"] != null -> {
            val card = step["thread"].text!!
            PhoneSnapshot.Thread(card, json(mapOf("cardId" to card, "messages" to step["messages"].list.map { mapOf("who" to "captain", "text" to it.text) })))
        }
        step["crew"] != null -> PhoneSnapshot.Crew(PhoneCrew.read(json(mapOf(
            "taskId" to step["crew"].text, "earlier" to 0,
            "lines" to step["lines"].list.mapIndexed { place, words -> mapOf("id" to "s-$place", "kind" to "sent", "from" to "captain", "text" to words.text) },
        ))))
        step["turn"] != null -> PhoneSnapshot.Turn(step["turn"])
        step["board"]["without"] != null -> PhoneSnapshot.Board(board())
        step["board"] != null -> PhoneSnapshot.Board(board(PhoneIntentFixture.of(table["tasks"]["home"], step["board"])))
        else -> PhoneSnapshot.Task(PhoneIntentFixture.of(table["tasks"]["home"], step["record"]))
    }
}
