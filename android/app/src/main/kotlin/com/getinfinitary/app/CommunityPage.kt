package com.getinfinitary.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCommunity
import com.getinfinitary.kit.PhoneCommunityPage
import kotlinx.coroutines.launch

/**
 * Settings → Community on the phone, the iPhone's `PhoneCommunityView` (docs/android/community.md): a switch between Find,
 * what people share, Added, what this person took, and Mine, what they made, each kind its own section with its rows'
 * presses, and the project's pages under Find. `press` sends a row's press, whose card its owner shows on Home. `changes`
 * is off while this phone may only read or its computer is out of reach.
 */
@Composable
internal fun CommunityPage(
    page: PhoneCommunityPage, community: PhoneCommunity, changes: Boolean, press: (PhoneCommunityPage.Press, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val palette = LocalPalette.current
    val pressing by community.pressing.collectAsState()
    var words by rememberSaveable { mutableStateOf("") }
    var asking by remember { mutableStateOf<Pair<String, PhoneCommunityPage.Press>?>(null) }
    LaunchedEffect(words) { community.find(words) }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4)) {
        page.sides?.let { sides ->
            Pills(sides.choices, sides.value, tag = "community-sides") { choice ->
                PhoneCommunity.Side.entries.find { it.word == choice }?.let { scope.launch { community.choose(it) } }
            }
        }
        page.find?.let { find ->
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
                PhoneField(
                    words, { words = it }, find.label, tag = "community-find", singleLine = true, label = find.label,
                    modifier = Modifier.onPreviewKeyEvent { event ->
                        if (event.key != Key.Escape || words.isEmpty()) return@onPreviewKeyEvent false
                        if (event.type == KeyEventType.KeyDown) words = ""
                        true
                    },
                )
                find.kinds?.let { kinds ->
                    Pills(kinds.choices, kinds.value, tag = "community-kinds") { scope.launch { community.chooseKind(it) } }
                }
            }
        }
        page.notice?.let { notice ->
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                NoteLine(notice.text, tag = "community-notice")
                notice.retry?.let { label -> PhoneButton(label, tag = "community-retry") { scope.launch { community.read(fresh = true) } } }
            }
        }
        page.none?.let { NoteLine(it, tag = "community-none") }
        for (section in page.sections) CommunitySection(
            section, enabled = { changes && it !in pressing },
            press = { one, row -> if (one.ask != null) asking = row to one else press(one, row) },
        ) { scope.launch { community.more(section) } }
        page.links?.let { CommunityLinks(it) }
    }
    asking?.let { (row, one) ->
        val ask = one.ask ?: return@let
        AlertDialog(
            modifier = Modifier.semantics { testTagsAsResourceId = true },
            onDismissRequest = { asking = null },
            containerColor = palette.panel,
            title = { Text(ask.question, style = PhoneFonts.headline, color = palette.text) },
            dismissButton = { PhoneButton(ask.keep, tag = "community-remove-keep") { asking = null } },
            confirmButton = {
                PhoneButton(ask.confirm, danger = true, tag = "community-remove-confirm") {
                    asking = null
                    press(one, row)
                }
            },
        )
    }
}

/** One kind of item on the side shown: its heading, its rows and the way to those left out. */
@Composable
private fun CommunitySection(
    section: PhoneCommunityPage.Section, enabled: (String) -> Boolean, press: (PhoneCommunityPage.Press, String) -> Unit, more: () -> Unit,
) {
    val palette = LocalPalette.current
    Column(Modifier.testTag("community-section-${section.id}"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        SectionLabel(section.label)
        section.empty?.let { NoteLine(it, palette.muted, tag = "community-empty-${section.id}") }
        if (section.rows.isNotEmpty()) Rows(section.rows) { row ->
            @Composable
            fun Presses() {
                for (one in row.presses) PhoneButton(
                    one.label, danger = one.kind == "remove", enabled = enabled(row.id), tag = "community-${one.kind}-${row.id}", spoken = one.name,
                ) { press(one, row.id) }
            }
            // One short button stands beside the row's words. Two, or Mine's long Share new version, would squeeze them, so
            // they go under, and Mine's Share with them to keep its rows alike.
            val beside = row.presses.size == 1 && row.presses[0].kind != "share"
            CommunityRow(
                row.name, row.lines, "community-item-${row.id}",
                below = {
                    row.error?.let {
                        Text(it, style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.warning, modifier = Modifier.testTag("community-error-${row.id}"))
                    }
                    if (!beside && row.presses.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) { Presses() }
                },
            ) {
                row.state?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary, modifier = Modifier.testTag("community-state-${row.id}")) }
                if (beside) Presses()
            }
        }
        section.more?.let { PhoneButton(it.label, tag = "community-more-${section.id}", onClick = more) }
    }
}

/** The project's own pages, each opened in the phone's browser. */
@Composable
private fun CommunityLinks(links: PhoneCommunityPage.Links) {
    // A phone with no app for https links makes openUri throw; the press then does nothing.
    val browser = LocalUriHandler.current
    Column(Modifier.testTag("community-links"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        SectionLabel(links.label)
        Rows(links.rows) { link ->
            CommunityRow(link.title, listOf(link.line), "community-row-${link.id}") {
                PhoneButton(links.open, tag = "community-${link.id}", spoken = link.name) { runCatching { browser.openUri(link.url) } }
            }
        }
    }
}

/** A name over its lines, read as one, with one control or word after them. */
@Composable
private fun CommunityRow(title: String, lines: List<String>, tag: String, below: @Composable () -> Unit = {}, trailing: @Composable () -> Unit) {
    val palette = LocalPalette.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Column(Modifier.semantics(mergeDescendants = true) {}.testTag(tag), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, style = PhoneFonts.body.ownDirectionFromLeading(), color = palette.text)
                for (line in lines) Text(line, style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.secondary)
            }
            below()
        }
        trailing()
    }
}
