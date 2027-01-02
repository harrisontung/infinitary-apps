package com.getinfinitary.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneAllowMenu
import com.getinfinitary.kit.PhoneApprovals
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSecrets
import com.getinfinitary.kit.PhoneSwipeDecision
import com.getinfinitary.kit.get
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonElement

/** The menu on a card's Allow button and where its pick goes: the card's draft, null for the card's own start. */
class AllowChoices(val menu: PhoneAllowMenu, val choose: (String?) -> Unit)

/**
 * Whether this phone can give a card's yes: a Secrets use's by its own signature, any other unless only the computer makes
 * it. While the list does not name the use, a yes that phones usually sign counts, so the button keeps its words as it lands.
 */
internal fun givesHere(yes: JsonElement, card: PhoneCard, use: PhoneApprovals.Use?, secrets: PhoneSecrets?): Boolean =
    if (secrets != null && PhoneSecrets.asksUse(card)) !PhoneSecrets.aside(secrets.choice(yes["id"].text, use), yes["id"].text)
    else !PhoneSwipeDecision.onMac(yes, card)

/**
 * An approval's Allow button with the menu of its yeses, the Mac's `AllowSplit` (docs/android/allow-menu.md). A pick can
 * change how many lines the reach over it takes, so the button comes back into view after one.
 */
@Composable
internal fun AllowButton(
    label: String,
    choices: AllowChoices,
    tag: String,
    muted: Boolean,
    enabled: Boolean,
    armed: Boolean,
    onPress: () -> Unit,
) {
    val place = remember { BringIntoViewRequester() }
    var picks by remember { mutableIntStateOf(0) }
    Box(Modifier.bringIntoViewRequester(place)) {
        MenuSplitButton(
            "allow-menu", AnnotatedString(label), PhoneMessages.`allowMenuChevron`(label), chevronState = null, chevronTag = "allow-menu",
            primary = true, danger = false, muted = muted, enabled = enabled, armed = armed, follows = choices.menu.reach, onPress = onPress, tag = tag,
        ) { close -> AllowMenuRows(AllowChoices(choices.menu) { choices.choose(it); picks += 1 }, close) }
    }
    LaunchedEffect(picks) {
        if (picks == 0) return@LaunchedEffect
        // The first frame lays out the new reach line, which the scroller reads in the second.
        repeat(2) { withFrameNanos {} }
        place.bringIntoView()
    }
}

/** The narrowest yes first, and those that last until the person ends them below a line. */
@Composable
private fun AllowMenuRows(choices: AllowChoices, close: () -> Unit) {
    val palette = LocalPalette.current
    val rows = choices.menu.rows
    DropdownMenu(true, onDismissRequest = close, containerColor = palette.panel,
        modifier = Modifier.sizeIn(minWidth = 240.dp).semantics { testTagsAsResourceId = true }.testTag("allow-menu-rows")) {
        MenuHead(PhoneMessages.`allowMenuHead`())
        rows.forEachIndexed { at, row ->
            if (row.lasting && at > 0 && !rows[at - 1].lasting) HorizontalDivider(color = palette.line)
            MenuChoiceRow("allow-${row.id}", row.title, listOfNotNull(row.detail), row.chosen, row.enabled) { close(); choices.choose(row.pick) }
        }
    }
}

/** What the picked yes covers and when it ends, right over the buttons. */
@Composable
internal fun AllowReach(menu: PhoneAllowMenu, modifier: Modifier = Modifier) {
    menu.reach?.let {
        Text(it, style = PhoneFonts.caption.ownDirectionFromLeading(), color = LocalPalette.current.secondary, modifier = modifier.testTag("allow-reach"))
    }
}
