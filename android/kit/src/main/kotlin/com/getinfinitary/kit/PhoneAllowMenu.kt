package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The menu on a host card's Allow button (docs/android/allow-menu.md): two or more yeses to one ask that differ only in
 * reach draw as one button and a menu of them, as the Mac's `allowMenu` (src/shared/allowMenu.ts) and the iPhone's
 * `PhoneAllowMenu` draw them. Each stays its own card action with its own id and effect. The button's words, the reach
 * line, the press and the throw toward the main side all read [drawn], so none can name one yes and give another.
 */
class PhoneAllowMenu private constructor(
    val rows: List<Row>,
    /** The yes the button names and its press gives, marked as the card's default: the Mac's footer draws it so. */
    val drawn: JsonElement,
    /** The card with that one button in place of its yeses, which the footer, a tap and a throw read. */
    val card: PhoneCard,
    /** What the picked yes covers and when it ends; null where this phone's catalog cannot word all of it. */
    val reach: String?,
) {
    data class Row(
        /** The yes's kind, such as `task`. */
        val id: String,
        val title: String,
        /** How far the yes reaches, or why it cannot be picked here. */
        val detail: String?,
        val chosen: Boolean,
        val enabled: Boolean,
        /** The yes lasts until the person ends it; the menu sets those apart. */
        val lasting: Boolean,
        /** What picking the row keeps in the card's draft; null is the card's own start. */
        val pick: String?,
    )

    companion object {
        /**
         * Null where the card's own buttons stand: fewer than two rows, two yeses of one kind or a kind this phone does
         * not know, or a computer that shares no pick (`homeTakes`).
         *
         * `signs` says whether this phone can give a yes; one it cannot stays a dim row, and a pick of it reads as the
         * start. Where it can give none, the button names the card's own start and its press says where to give it.
         * `armed` is the button a call's voice waits on a yes for, which is then the one the button names.
         */
        fun of(card: PhoneCard, picked: String?, armed: String? = null, homeTakes: Boolean, signs: (JsonElement) -> Boolean = { true }): PhoneAllowMenu? {
            if (!homeTakes || card.isPast) return null
            val yeses = card.actions.filter { it["yes"] is JsonObject }
            val kinds = yeses.map(::kind)
            if (kinds.toSet().size != kinds.size || kinds.any { rank(it) < 0 }) return null
            val offered = yeses.sortedBy { rank(kind(it)) }
            val given = offered.filter(signs)
            val usual = offered.firstOrNull { it["default"].flag } ?: offered.firstOrNull() ?: return null
            val start = given.firstOrNull { it["default"].flag } ?: given.firstOrNull() ?: usual
            val drawn = given.firstOrNull { armed != null && it["id"].text == armed } ?: given.firstOrNull { kind(it) == picked } ?: start
            val rows = offered.map { action ->
                val id = kind(action)
                val enabled = signs(action)
                Row(
                    id, words(action["yes"]["row"]) ?: card.label(action).orEmpty(),
                    if (enabled) words(action["yes"]["detail"]) else PhoneMessages.`phoneCardsChooseOnComputer`(),
                    chosen = id == kind(drawn), enabled = enabled, lasting = id in PhoneContract.allowLasting, pick = id.takeIf { it != kind(usual) },
                )
            }.toMutableList()
            for (held in offered.flatMap { it["yes"]["without"].list }) {
                val id = held["kind"].text ?: continue
                if (rank(id) < 0 || rows.any { it.id == id }) continue
                val title = words(held["row"]) ?: continue
                rows += Row(id, title, words(held["why"]), chosen = false, enabled = false, lasting = id in PhoneContract.allowLasting, pick = null)
            }
            if (rows.size < 2) return null
            val button = drawnButton(drawn)
            return PhoneAllowMenu(
                rows.sortedBy { rank(it.id) }, button,
                card.with("actions", JsonArray(card.actions.filter { it["yes"] !is JsonObject } + button)),
                sentence(drawn["yes"]["reach"].list),
            )
        }

        /**
         * The card's body as a view that draws the menu shows it: without the lines that say how far each yes reaches,
         * which the rows and the reach line say. The card alone decides it, never what this phone can sign, so a phone set
         * up for approvals while the card shows keeps the body it drew.
         */
        fun body(card: PhoneCard, homeTakes: Boolean): String =
            if (of(card, null, homeTakes = homeTakes) == null) card.body else "${card.body}<style>${PhoneContract.allowLinesHidden}</style>"

        private fun rank(kind: String): Int = PhoneContract.allowKinds.indexOf(kind)
        private fun kind(action: JsonElement): String = action["yes"]["kind"].text.orEmpty()

        private fun drawnButton(action: JsonElement): JsonElement = JsonObject((action as JsonObject) + mapOf(
            "default" to JsonPrimitive(true), "variant" to JsonPrimitive("primary"), "labelSaid" to (action["yes"]["button"] ?: JsonNull),
        ))

        private fun words(said: JsonElement?): String? =
            (said as? JsonObject)?.let { runCatching { PhoneSaid.read(it) }.getOrNull() }?.let(PhoneWords::word)

        /** Several facts as one line, as the Mac's `wordSentence` joins them; null when any of them cannot be worded. */
        private fun sentence(parts: List<JsonElement>): String? {
            val worded = parts.mapNotNull(::words)
            return if (worded.isEmpty() || worded.size != parts.size) null else PhoneWords.sentence(worded.joinToString(" "))
        }
    }
}
