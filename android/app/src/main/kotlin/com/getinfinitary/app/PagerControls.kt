package com.getinfinitary.app

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages

/**
 * The way the workspace's pager chords reach Home's card row, as the iPhone's `PhonePagerKeys` anchor does: the row sets
 * `turn` while it is on screen and clears it as it leaves, so a chord finds nothing to turn while no row shows.
 */
class PagerKeys {
    /** Turns the row one card, 1 forward or -1 back. */
    var turn: ((Int) -> Unit)? = null
    /** Home's Ctrl+Z: takes back the choice that waits for Undo, false with none held. */
    var undo: (() -> Boolean)? = null
    /** Shows the next new card, as the row's New does; nothing while none is new. */
    var fresh: (() -> Unit)? = null
}

/**
 * A pager arrow, carrying the new-card dot at its glyph's top end while a new card lies its way, as the iPhone's chevrons
 * and the desktop's arrows do (INF-4541). The dot stands on the drawn arrow, not the corner of its 48 dp touch area, where
 * it would stand alone on the pill's rim; 2 dp out from the glyph box's corner it clears the arrow's tip, as on the iPhone.
 */
@Composable
internal fun PagerArrow(icon: ImageVector, newThatWay: Boolean, dotTag: String, onClick: () -> Unit) {
    val palette = LocalPalette.current
    IconButton(onClick = onClick) {
        Box {
            Icon(icon, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(18.dp))
            if (newThatWay) Box(Modifier.align(Alignment.TopEnd).offset(x = 2.dp, y = (-2).dp).size(6.dp).background(palette.accent, CircleShape).testTag(dotTag))
        }
    }
}

/**
 * "N new" beside the pager: the count of new cards besides the shown one, in the stack's badge look, as a press that shows
 * the next one (`PhoneNewWalk`). Its words are read whole, so a screen reader says the count rather than spelling it.
 */
@Composable
internal fun NewCards(count: Int, onPress: () -> Unit) {
    val palette = LocalPalette.current
    val words = PhoneMessages.`uiCardStackNew`(`count` = count)
    Box(
        Modifier.testTag("card-new").heightIn(min = 48.dp).clip(RoundedCornerShape(PhoneTheme.controlRadius))
            .clickable(role = Role.Button, onClick = onPress)
            // A pressable node with a description and children of its own hands the description to a stand-in child,
            // away from its tag. Clearing the label's own words keeps the tag, the press and the words on one node,
            // which a test finds and a screen reader reads once. It sits inside the press, which it would clear.
            .clearAndSetSemantics { contentDescription = words }
            // The pill's own 4 dp follow, so the badge ends 14 dp inside it, as far as it stands from its top and foot.
            .padding(start = PhoneTheme.space2, end = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            // Digits of one width: Space Grotesk's own differ, so the pill beside the message box would move as the count changes.
            words, style = PhoneFonts.caption.copy(fontFeatureSettings = "tnum"), fontWeight = FontWeight.Medium, color = palette.accent, maxLines = 1, softWrap = false,
            modifier = Modifier.background(palette.accentDim, RoundedCornerShape(6.dp)).padding(horizontal = PhoneTheme.space2, vertical = 3.dp),
        )
    }
}
