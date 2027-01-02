package com.getinfinitary.kit

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A revision that lands while the person types on a card waits for the typing to stop
 * (docs/android/typing-through-a-revision.md), and no press answers a version they have not seen, as the iPhone's
 * `PhoneTypedCardTests` checks.
 */
class PhoneTypedCardTest {
    /** What can happen to a card, one step at a time. */
    private enum class Step { Type, TypeElsewhere, Stop, Revise, ReviseBack, Note, End, Reopen, Leave, Press }

    /** The card as the computer last said it, and what the rules say the phone shows. It reads nothing of the code's own. */
    private class Expected {
        var face = 0
        var opening = 1
        var note = 0
        var ended = false
        var present = true
        /** The face typed in since the caret took a box, while nothing but revisions happened. */
        var typedIn: Int? = null
        val newest get() = card("offer-$face", opening, note, ended)
        val waits get() = typedIn.let { it != null && it != face }
    }

    /**
     * Formal verification, bounded check of three rules, over every order of up to five steps from the first typing or
     * revision on:
     * while the person types in a card, the version they type in stays up, unless the card ends, opens anew or leaves;
     * once the typing stops, the newest version shows;
     * a press goes only from the newest version, and one that does not go shows that version.
     */
    @Test fun theVersionTypedInStandsAndNoPressAnswersAnUnseenOne() {
        val failures = mutableListOf<String>()
        var cases = 0
        fun follow(steps: List<Step>) {
            var brought = 0
            var broughtUp = 0
            val typed = PhoneTypedCard { brought++ }
            val expected = Expected()
            var standing: PhoneCard? = null
            fun shown() = PhoneTypedCard.shown(expected.newest, typed.held.value)
            typed.cards(listOf(expected.newest))
            cases++
            for (step in steps) {
                when (step) {
                    Step.Type -> {
                        if (!expected.present) continue
                        typed.types(shown())
                        if (expected.typedIn == null && !expected.ended) { expected.typedIn = expected.face; standing = expected.newest }
                    }
                    Step.TypeElsewhere, Step.Stop -> {
                        if (step == Step.Stop) typed.stops("card-1") else typed.types(card("other", id = "card-2"))
                        if (expected.waits) broughtUp++
                        expected.typedIn = null
                    }
                    Step.Press -> {
                        if (!expected.present) continue
                        val goes = typed.takesPress(shown())
                        if (goes == expected.waits) failures += "$steps: a press ${if (goes) "went" else "was refused"}"
                        if (expected.waits) { broughtUp++; expected.typedIn = null }
                    }
                    else -> {
                        if (step == Step.Reopen) { expected.opening++; expected.ended = false; expected.present = true; expected.typedIn = null }
                        if (!expected.present) continue
                        when (step) {
                            Step.Revise -> expected.face++
                            Step.ReviseBack -> expected.face = 0
                            Step.Note -> expected.note++
                            Step.End -> { expected.ended = true; expected.typedIn = null }
                            Step.Leave -> { expected.present = false; expected.typedIn = null }
                            else -> Unit
                        }
                        typed.cards(if (expected.present) listOf(expected.newest) else emptyList())
                    }
                }
                if (!expected.present) continue
                if (expected.typedIn != null && !expected.waits) standing = expected.newest
                if (shown().value != (if (expected.waits) standing!! else expected.newest).value) failures += "$steps: the wrong version shows after $step"
                if ((typed.held.value?.waiting == true) != expected.waits) failures += "$steps: the update mark is wrong after $step"
                if (brought != broughtUp) failures += "$steps: $brought versions came up, not $broughtUp, after $step"
            }
        }
        fun every(steps: List<Step>, left: Int) {
            if (left == 0) follow(steps) else for (step in Step.entries) every(steps + step, left - 1)
        }
        // An order's shorter beginnings are checked as it goes, so the longest orders cover them all.
        for (first in listOf(Step.Type, Step.Revise)) every(listOf(first), 4)
        assertEquals(20_000, cases)
        assertEquals("${failures.size} failed", emptyList<String>(), failures.take(3))
    }

    /**
     * Another screen's answer to a question only the waiting version asks starts that version, though the one typed in
     * reads its own answers back without it.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun anotherScreensAnswerToTheWaitingVersionIsKeptForIt() = runTest {
        val drafts = PhoneCardDrafts(send = { _, _ -> json(emptyMap<String, Any>()) }, canSend = { true }, later = { PhoneDraftTimer {} }, scope = backgroundScope)
        fun draft(revision: Int, answers: List<Any>) = PhoneCardDraft.read(json(mapOf(
            "cardId" to "card-1", "lifecycle" to "open-1", "revision" to revision, "answers" to answers, "words" to "", "notes" to emptyList<Any>(),
        )))!!
        val note = json(mapOf("name" to "crew_note", "values" to listOf("Bring the chart"), "changed" to true))
        val north = json(mapOf("name" to "harbour", "values" to listOf("north"), "labels" to listOf("North"), "changed" to true))
        drafts.cards(listOf(card("offer-0")))
        drafts.welcome(listOf(draft(1, emptyList())))
        drafts.typed.types(card("offer-0"))
        drafts.read("card-1", JsonArray(listOf(note)))
        drafts.cards(listOf(card("offer-1")))
        drafts.heard(draft(2, listOf(north)))
        drafts.read("card-1", JsonArray(listOf(note)))
        drafts.typed.stops("card-1")
        assertEquals(listOf("crew_note", "harbour"), drafts.fill("card-1").list.mapNotNull { it["name"].text }.sorted())
    }

    private companion object {
        fun card(face: String, opening: Int = 1, note: Int = 0, ended: Boolean = false, id: String = "card-1") = PhoneCard.read(json(mapOf(
            "id" to id, "lifecycleId" to "open-$opening", "offerId" to face, "title" to "Pick one", "author" to "firstmate",
            "body" to "<p>Pick one</p>", "actions" to emptyList<Any>(), "note" to note, "ended" to if (ended) mapOf("at" to 1) else null,
        )))
    }
}
