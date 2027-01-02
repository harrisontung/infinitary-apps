package com.getinfinitary.app

import android.app.ActivityManager
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardDeparture
import com.getinfinitary.kit.PhoneNewWalk
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneShown
import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * Home's row of cards: one card shown, the previous and next cards' edges at its sides, and a pager under it, which steps
 * aside while `pagerAside` holds. A card keeps its body only while it is the one shown or, where the phone's memory class
 * allows, one of its neighbours; the pager composes the neighbours whose edges show either way, so the cap is held here,
 * not by the pager.
 */
@Composable
internal fun CardRow(
    session: PhoneSession, stage: List<PhoneCard>, bodies: MutableMap<String, Int>, fieldPhotos: CardFieldPhotos, modifier: Modifier, panels: PanelsModel?, pagerKeys: PagerKeys?, keeper: CardBodyKeeper?,
    typing: CardTyping?, pagerAside: Boolean, snug: Boolean, inView: (PhoneCard?) -> Unit, onHidePast: () -> Unit,
    scene: CrewSceneHost, hold: PressHold, undo: () -> Unit,
) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val shown by session.shownCard.collectAsState()
    val neighbours = remember {
        // A phone with less memory for the app keeps only the card shown; one with more keeps its neighbours drawn too.
        if (context.getSystemService(ActivityManager::class.java).memoryClass >= 192) 1 else 0
    }
    val pager = rememberPagerState { stage.size }
    PhoneMotion.Scroll(pager)
    val bridge = remember(hold) { CardDeckBridge(hold) }
    LaunchedEffect(pager, hold) { pager.interactionSource.interactions.collect { if (it is DragInteraction.Start) hold.notSent = null } }
    val scope = rememberCoroutineScope()
    // The chevrons and the pager chords go round past either end, as the desktop's card arrows do (docs/keyboard.md).
    fun turn(by: Int) {
        val count = pager.pageCount
        hold.notSent = null
        if (count > 1) scope.launch { pager.animateScrollToPage((pager.currentPage + by + count) % count) }
    }
    DisposableEffect(pagerKeys) {
        val mine: (Int) -> Unit = { by -> turn(by) }
        pagerKeys?.turn = mine
        // A row composed in the window's other layout may have set its own turn before this one leaves.
        onDispose { if (pagerKeys != null && pagerKeys.turn === mine) pagerKeys.turn = null }
    }
    TurnToShown(pager, stage.map { it.id }, shown, keys = stage.map(::pageKey))
    // A past card stands alone in the row; once it is hidden the row turns back to the card it covered.
    val alone = stage.singleOrNull()?.isPast == true
    val rowCards by rememberUpdatedState(stage)
    val covered = remember { arrayOf<String?>(null) }
    LaunchedEffect(alone) {
        if (alone) return@LaunchedEffect
        rowCards.indexOfFirst { it.id == covered[0] }.takeIf { it >= 0 }?.let { pager.scrollToPage(it) }
        // The card is read with the page, so a card that slides into the page a departed one held is the one covered. Read
        // after the row has become the past card alone, the page names the past card, which covers nothing.
        snapshotFlow { rowCards.getOrNull(pager.currentPage) }.collect { card -> card?.takeIf { !it.isPast }?.let { covered[0] = it.id } }
    }
    // Only the shown panel card runs a page; one paged away from is born again from its kept place when it shows again.
    LaunchedEffect(pager.currentPage, stage) { panels?.shownCard = stage.getOrNull(pager.currentPage)?.panelEntryId }
    // "N new" (`PhoneNewWalk`): a card is new until its sighting goes, or, for a panel's card, until it first shows.
    var walk by remember { mutableStateOf(PhoneNewWalk()) }
    val isNew: (PhoneCard) -> Boolean = { card -> card.panelEntryId?.let { panels?.isNew(it) == true } ?: !card.currentUpdateSeen }
    // The card that comes up when the shown one leaves the row, by the Mac's rule (`PhoneCardDeparture`). It is read in the
    // composition that first lacks the shown card, against the row the last one kept, and the pager takes it at its next
    // measure, so the card that slid into the shown one's place never draws in front, nor counts as read.
    val ids = stage.map { it.id }
    val before = remember { RowBefore() }
    var departing = false
    // A past card standing alone leaves for the card it covered, in this same scroll, so the rule cannot pass it over.
    before.shown?.takeIf { it !in ids }?.let { left ->
        val up = covered[0]?.takeIf { before.alone && it in ids }
            ?: PhoneCardDeparture.comesUp(left, before.ids, ids) { id -> stage.firstOrNull { it.id == id }?.let(isNew) == true }
        val index = up?.let(ids::indexOf) ?: -1
        if (index >= 0 && index != pager.currentPage) { pager.requestScrollToPage(index); departing = true }
        if (left == hold.current?.version?.cardId) SideEffect { hold.next = up }
    }
    // The card Undo took back, or whose choice was not sent, stands in front in the same scroll. The scroll is asked for
    // even when it returns to the page's own number: the pager otherwise follows the key of the card that stood there.
    hold.back?.let { back ->
        val index = ids.indexOf(back.card)
        if (index >= 0) {
            covered[0] = back.card
            pager.requestScrollToPage(index); departing = true
        }
        SideEffect { hold.back = null }
    }
    // The card shown is the one on the page the pager last measured as its current page, found by its key. The pager moves
    // its current page to its card's new place only at its next measure, so the composition that first has a changed row
    // reads the old place, where another card or none now stands; had it recorded that, a row replaced before the next
    // composition would lose the card shown, and its first new card would not come up. A departure's own turn names the
    // card coming up, which the pager has not measured yet.
    SideEffect {
        val measured = pager.layoutInfo.visiblePagesInfo.firstOrNull { it.index == pager.currentPage }?.key
        val held = stage.firstOrNull { !departing && pageKey(it) == measured }
        before.ids = ids; before.shown = (held ?: stage.getOrNull(pager.currentPage))?.id; before.alone = alone
    }
    val current = stage.getOrNull(pager.currentPage)
    val keyboardThere = rememberKeyboardUp()
    val awayHere: () -> Boolean = { alone || keyboardThere() || rowCards.getOrNull(pager.currentPage)?.id != hold.next }
    val awayNow by rememberUpdatedState(awayHere)
    DisposableEffect(hold) {
        val mine = { awayNow() }
        hold.wentOn = mine
        onDispose { if (hold.wentOn === mine) hold.wentOn = null }
    }
    fun showNew() {
        val press = walk.press(stage, current, isNew) ?: return
        walk = press.walk
        hold.notSent = null
        val index = stage.indexOfFirst { it.id == press.card.id }
        if (index >= 0) scope.launch { pager.animateScrollToPage(index) }
    }
    // A lambda, never `::showNew`: handed to `rememberUpdatedState`, that reference stayed the one the row's first
    // composition made, so while the row stayed up through a change of its cards, the keys walked the cards it first drew.
    val pressNew: () -> Unit = { showNew() }
    // Ctrl+Alt+Shift+] shows the next new card, as the row's New does and as ⌥⇧⌘] does on the desktop.
    val freshPress by rememberUpdatedState(pressNew)
    DisposableEffect(pagerKeys) {
        val mine: () -> Unit = { freshPress() }
        pagerKeys?.fresh = mine
        onDispose { if (pagerKeys != null && pagerKeys.fresh === mine) pagerKeys.fresh = null }
    }
    DisposableEffect(current) {
        inView(current)
        onDispose { inView(null) }
    }
    // The row keeps the bodies around the page it is on and around the card shown, which a row back from another tab
    // turns to from its first page; every other parked body closes.
    val shownIndex = stage.indexOfFirst { it.id == shown?.card }
    SideEffect {
        val kept = stage.indices.filter { abs(it - pager.currentPage) <= neighbours || (shownIndex >= 0 && abs(it - shownIndex) <= neighbours) }
        // The held card keeps its body, so Undo brings its page back as it was.
        keeper?.keep(only = (kept.map { stage[it].id } + listOfNotNull(hold.current?.version?.cardId)).toSet())
    }
    Column(modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        HorizontalPager(
            state = pager,
            key = { pageKey(stage[it]) },
            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 16.dp),
            pageSpacing = 8.dp,
            beyondViewportPageCount = neighbours,
            flingBehavior = PagerDefaults.flingBehavior(pager),
            modifier = Modifier.weight(1f).widthIn(max = LocalCardRowWidth.current).testTag("card-row"),
        ) { index ->
            val card = stage[index]
            key(card.id) {
                // A panel's card is drawn by its panel's card view, and only while it is the card shown.
                if (card.panelEntryId != null && panels != null) PanelCardPage(panels, card.id, shown = pager.currentPage == index)
                else CardPage(
                    session, card, shown = pager.currentPage == index, keepsBody = abs(pager.currentPage - index) <= neighbours, bodies, keeper, fieldPhotos, typing, snug,
                    atRest = !departing && pager.settledPage == index && !pager.isScrollInProgress, onRead = { walk = walk.reading(card) }, onHidePast = onHidePast,
                    deck = bridge.takeIf { !card.isPast },
                )
            }
        }
        NotSentLine(hold)
        // "N new" sits beside the chevrons, outside their centred group, so they never move under a finger as it comes and goes.
        CardPager(hold, scene, stage, pager.currentPage, pagerAside, walk, isNew, { turn(it) }, { card ->
            hold.notSent = null
            val index = stage.indexOfFirst { it.id == card.id }
            if (index >= 0) scope.launch { pager.animateScrollToPage(index) }
        }, pressNew, undo)
    }
}

/**
 * The key Home's pager keeps a card's page under, and with it the page's saved state, the card's place and its body's last
 * height among it (`KeepCardPlace`), for as long as Home lives. A card that comes back to the stack under its id is a new
 * opening with a new lifecycle (docs/card-evidence.md), so keying by the opening too opens it at its top, as the iPhone
 * draws it anew, while a revision in place and a turn of the phone keep its place.
 */
private fun pageKey(card: PhoneCard): Any = "${card.id} ${card.lifecycleId.orEmpty()}"

/**
 * Turns Home's row to the card another screen or an alert's tap showed (`PhoneSession.shownCard`), once that card is on
 * the row: a card brought back at the tap joins the row a moment after it is shown, so its arrival turns the row too.
 * `row` holds the row's card ids in order, and `keys` the pager's key for each, in the same order.
 */
@Composable
internal fun TurnToShown(pager: PagerState, row: List<String>, shown: PhoneShown?, keys: List<Any> = row) {
    val ids by rememberUpdatedState(row)
    val pageKeys by rememberUpdatedState(keys)
    val onRow = shown != null && shown.card in row
    LaunchedEffect(shown, onRow) {
        val card = shown?.takeIf { onRow }?.card ?: return@LaunchedEffect
        val index = pager.measured({ ids }, { pageKeys }).indexOf(card)
        if (index < 0) return@LaunchedEffect
        // Another scroll of the row cancels this animation, even before its first frame, as can happen while the window
        // comes back for an alert's tap; the row still ends on the card asked for. The effect's own cancellation rethrows.
        try { pager.animateScrollToPage(index) } catch (interrupted: CancellationException) { ensureActive() }
        val now = pager.measured({ ids }, { pageKeys }).indexOf(card)
        if (now >= 0 && pager.currentPage != now) pager.scrollToPage(now)
    }
}

/**
 * The row once the pages in view stand where the row puts them. Cards that come with the ask, as the cards that came
 * while the app was away do with an alert's tap, move the cards' places, and the pager moves its current page to its
 * card's new place, by its key, only at its next measure, which can come after the turn starts while the window comes
 * back. A turn begun before then starts from the old place and stops at once when that is the asked card's new place,
 * leaving the row on the card it showed.
 */
private suspend fun PagerState.measured(row: () -> List<String>, keys: () -> List<Any>): List<String> = snapshotFlow {
    val pages = layoutInfo.visiblePagesInfo
    val pageKeys = keys()
    row().takeIf { pages.any { it.index == currentPage } && pages.all { it.key == pageKeys.getOrNull(it.index) } }
}.filterNotNull().first()

/** The row and its shown card as the last composition of Home's row left them, which no composition reads as state. */
private class RowBefore {
    var ids: List<String> = emptyList()
    var shown: String? = null
    var alone = false
}
