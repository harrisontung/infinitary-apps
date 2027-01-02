package com.getinfinitary.kit

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The card the person is typing in, whose version stays up while a newer one waits, ported from the iPhone's
 * `PhoneTypedCard` (docs/android/typing-through-a-revision.md). A revised body draws from its start, which closes the
 * keyboard and drops the letters that follow, so the phone shows the revision once the typing stops. The computer takes a
 * press made on an earlier version of the same opening, so nothing pressed on the standing version may go while a newer
 * one waits: [takesPress] turns it into showing that one. Used on one thread, the session's.
 */
class PhoneTypedCard internal constructor(
    /** Runs as a version that waited comes up, with its card's id. */
    private val comesUp: (String) -> Unit = {},
) {
    /** The version typed in, and whether a newer version of it waits for the typing to stop. */
    data class Held(val standing: PhoneCard, val waiting: Boolean)

    private val _held = MutableStateFlow<Held?>(null)
    /** Null while no text box of a card is typed in. */
    val held: StateFlow<Held?> = _held.asStateFlow()
    private var latest = emptyMap<String, PhoneCard>()

    /** A text box on the drawn card took the caret. */
    fun types(card: PhoneCard) {
        _held.value?.standing?.takeIf { it.id != card.id }?.let { stops(it.id) }
        if (card.isPast || _held.value != null) return
        _held.value = follow(card)
    }

    /** The typing stopped, or the card left the front: the newest version comes up. */
    fun stops(cardId: String) {
        val held = _held.value?.takeIf { it.standing.id == cardId } ?: return
        _held.value = null
        if (held.waiting) comesUp(cardId)
    }

    /**
     * Whether what the person pressed on the drawn card may go. One pressed on a version that is no longer the newest does
     * not, and the newest comes up in its place.
     */
    fun takesPress(drawn: PhoneCard): Boolean {
        val newest = latest[drawn.id]
        if (drawn.isPast || newest == null || same(newest, drawn)) return true
        stops(drawn.id)
        return false
    }

    internal fun cards(cards: List<PhoneCard>) {
        latest = cards.associateBy { it.id }
        _held.value?.let { _held.value = follow(it.standing) }
    }

    /**
     * Follows the computer's cards: what changed without a new face is taken, and a version that may not wait ends the hold.
     */
    private fun follow(standing: PhoneCard): Held? {
        val newest = latest[standing.id] ?: return null
        return when {
            waits(newest, standing) -> Held(standing, waiting = true)
            same(newest, standing) && newest.value["ended"].isNull -> Held(newest, waiting = false)
            else -> null
        }
    }

    companion object {
        /** How long after the last box lets go a version that waited comes up. */
        const val ENDS_MS = 300L

        private fun same(one: PhoneCard, other: PhoneCard) = one.faceId == other.faceId && one.lifecycleId == other.lifecycleId

        /**
         * Whether [newest] waits behind the version typed in: only a revision of the same opening does. A card that ended or
         * opened anew under its id shows at once, and one whose face is unchanged builds nothing again.
         */
        fun waits(newest: PhoneCard, standing: PhoneCard): Boolean =
            newest.id == standing.id && !standing.isPast && !newest.isPast && newest.value["ended"].isNull &&
                newest.lifecycleId == standing.lifecycleId && newest.faceId != standing.faceId

        /** The version of a card to show. */
        fun shown(newest: PhoneCard, held: Held?): PhoneCard = held?.standing?.takeIf { waits(newest, it) } ?: newest
    }
}

/**
 * Whether what the person pressed on the drawn card may go. One pressed while a newer version waits for their typing to
 * stop sends nothing: that version comes up, and the notice says why ([PhoneTypedCard]).
 */
fun PhoneSession.takesPress(drawn: PhoneCard): Boolean {
    if (drafts.typed.takesPress(drawn)) return true
    say(PhoneMessages.`phoneCardsSwipeNotSentChanged`(), drawn.id)
    return false
}
