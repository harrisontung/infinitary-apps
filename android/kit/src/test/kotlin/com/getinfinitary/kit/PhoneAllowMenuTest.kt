package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * One Allow button with a menu on an approval card (docs/android/allow-menu.md), as the iPhone's `PhoneAllowMenuTests`
 * checks it. The ask: "we should give the "allow" button a dropdown to select "which kind of yes", rather than adding more
 * and more buttons", and on phones, "A yes this phone cannot sign stays listed, dim, saying to choose it on a computer."
 */
class PhoneAllowMenuTest {
    @Before fun words() = EnglishWords.use()

    private val kinds = listOf("once", "task", "always")
    private val words = mapOf("once" to "Allow only this time", "task" to "Allow for this task", "always" to "Always allow")
    private val button = mapOf("once" to "allowButtonOnce", "task" to "secretsAllowTask", "always" to "secretsAllowAlways")

    /** The action each yes runs, named apart from its kind so that neither can stand in for the other. */
    private val runs = mapOf("once" to "run-1", "task" to "run-2", "always" to "run-3")

    /** A yes; one `held` is a decision only the computer makes, as `PhoneSecrets.onComputer` reads it. */
    private fun yes(kind: String, start: Boolean, held: Boolean) = mapOf(
        "id" to runs[kind], "label" to words[kind], "default" to start,
        "effect" to mapOf("kind" to "host", "op" to if (held) "secrets-decision" else "allow-cost"),
        "yes" to mapOf(
            "kind" to kind, "row" to mapOf("m" to "allowRowAlways"), "detail" to mapOf("m" to "secretsApprovalOnce"),
            "button" to mapOf("m" to button[kind]), "reach" to listOf(mapOf("m" to "allowReachRun")),
        ),
    )

    private fun subsets(of: List<String>) = (0 until (1 shl of.size)).map { mask -> of.filterIndexed { at, _ -> mask and (1 shl at) != 0 } }

    /**
     * Formal verification, bounded check (the approved plan's machine rule): "a press always gives the yes the button names,
     * and never one the current card does not offer."
     *
     * Every set of the kinds once, task and always, each of them as the card's start, each of them signable here or not,
     * with nothing picked, any of the three picked or one no card here offers, a call's voice waiting on none or on any of
     * the three, on a computer that shares picks and one that does not. It reads the real footer ([PhoneAllowMenu]) and the
     * real throw ([PhoneSwipeDecision]), and what each should name and run comes from the tables above. The other six kinds,
     * four yeses at once and the computer's own check of the press are outside the bound.
     */
    @Test fun aPressGivesTheYesTheButtonNamesAndOnlyOneTheCardOffers() {
        var cases = 0
        var drawn = 0
        for (offered in subsets(kinds).filter { it.isNotEmpty() }) for (start in offered) for (held in subsets(offered)) {
            val card = PhoneCard.read(json(mapOf(
                "id" to "card-1", "title" to "Let “Label old issues” change octo/meterlab on GitHub?", "author" to "host", "body" to "<p>One change</p>",
                "actions" to listOf(mapOf("id" to "deny", "label" to "Not now", "declines" to true)) + offered.map { yes(it, it == start, it in held) },
            )))
            for (picked in listOf(null) + kinds + "place") for (voice in listOf(null) + kinds) for (takes in listOf(true, false)) {
                cases += 1
                val at = "$offered from $start, held $held, picked $picked, voice $voice, takes $takes"
                val menu = PhoneAllowMenu.of(card, picked, voice?.let(runs::getValue), takes) { !PhoneSwipeDecision.onMac(it, card) }
                if (!takes || offered.size < 2) { assertEquals(at, null, menu); continue }
                drawn += 1
                val here = offered - held.toSet()
                val named = listOf(voice, picked, start).firstOrNull { it in here } ?: here.firstOrNull() ?: start
                val shown = requireNotNull(menu) { at }
                val buttons = shown.card.actions.filter { it["yes"] != null }
                assertEquals(at, listOf(words[named]), buttons.map(shown.card::label))
                assertEquals(at, listOf(runs[named]), buttons.map { it["id"].text })
                assertEquals(at, listOf(named), shown.rows.filter { it.chosen }.map { it.id })
                assertEquals(at, offered, shown.rows.map { it.id })
                assertEquals(at, here, shown.rows.filter { it.enabled }.map { it.id })
                val main = PhoneSwipeDecision.resolve(shown.card, PhoneSwipeSide.TowardMain, PhoneSwipeCardState())
                if (here.isEmpty()) assertEquals(at, PhoneSwipeOutcome.Resist(PhoneSwipeBlockReason.OnComputer), main)
                else assertEquals(at, runs[named], (main as PhoneSwipeOutcome.PressAction).action["id"].text)
                val other = PhoneSwipeDecision.resolve(shown.card, PhoneSwipeSide.TowardOther, PhoneSwipeCardState())
                assertEquals(at, "deny", (other as PhoneSwipeOutcome.PressAction).action["id"].text)
            }
        }
        // 3 cards of one yes over 2 held sets, 6 of two over 4 and 3 of three over 8.
        assertEquals((3 * 2 + 6 * 4 + 3 * 8) * 5 * 4 * 2, cases)
        assertEquals((6 * 4 + 3 * 8) * 5 * 4, drawn)
    }

    /** The approval cards as the first mate's computer builds them, read from the iPhone's own fixture. */
    private fun card(name: String) = PhoneCard.read(requireNotNull(iosFixture("PhoneAllowCards.json")[name]))

    /**
     * "with rows, order and words from the action's typed field", and a row's pick kept as its kind, or as nothing for the
     * card's own start.
     */
    @Test fun theMenusRowsFollowTheCardsTypedYeses() {
        val menu = requireNotNull(PhoneAllowMenu.of(card("integration"), "task", homeTakes = true))
        assertEquals(listOf("once", "task", "place"), menu.rows.map { it.id })
        assertEquals(listOf("Only this time", "For this task", "Always here"), menu.rows.map { it.title })
        assertEquals(listOf(null, "task", "place"), menu.rows.map { it.pick })
        assertEquals(listOf(false, false, true), menu.rows.map { it.lasting })
        assertEquals("Allow for this task", menu.card.label(menu.drawn))
        assertTrue(menu.reach.orEmpty(), menu.reach.orEmpty().contains("octo/harbour-charts"))
    }

    /** "on a Secrets card a phone signs at most a yes for one task, as today": the wider yes stays listed, dim, saying where. */
    @Test fun aYesThisPhoneCannotSignIsADimRowSayingWhere() {
        val menu = requireNotNull(PhoneAllowMenu.of(card("secrets"), "short", homeTakes = true) { it["id"].text?.startsWith("allow-short") != true })
        assertEquals(listOf("once", "short", "task", "always"), menu.rows.map { it.id })
        assertEquals(listOf(true, false, true, false), menu.rows.map { it.enabled })
        assertEquals("Choose this on a computer", menu.rows.first { it.id == "short" }.detail)
        assertEquals("Allow for this task", menu.card.label(menu.drawn))
    }
}
