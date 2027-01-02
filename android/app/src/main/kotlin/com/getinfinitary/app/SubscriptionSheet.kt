package com.getinfinitary.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.app.scene.CrewStage
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSignInHome
import com.getinfinitary.kit.PhoneSignInStep
import com.getinfinitary.kit.PhoneSubscriptions

/** The shown computer's subscriptions; none in the sample, which has no computer to connect one on. */
val LocalSubscriptions = compositionLocalOf<PhoneSubscriptions?> { null }

/** Home's way to a first subscription, while the computer has none that can answer its first mate. */
@Composable
internal fun connectHome(session: PhoneSession): PhoneSignInHome? {
    val subscriptions = LocalSubscriptions.current ?: return null
    val state by subscriptions.state.collectAsState()
    val firstRun by session.firstRun.collectAsState()
    return state.home?.takeIf { firstRun?.gateOpen == true }
}

/**
 * Keeps the subscriptions read while they are needed, opens a provider's page in a browser over the app, and shows the
 * steps over Home or over Settings.
 */
@Composable
internal fun SubscriptionSteps(session: PhoneSession, subscriptions: PhoneSubscriptions, place: PhoneSubscriptions.Place, frosted: Boolean) {
    val context = LocalContext.current
    val state by subscriptions.state.collectAsState()
    val firstRun by session.firstRun.collectAsState()
    val revision by session.settingsRevision.collectAsState()
    val reach by session.reach.collectAsState()
    val reached by session.reachCount.collectAsState()
    val step = state.step?.takeIf { state.place == place }
    val needed = step != null || (place == PhoneSubscriptions.Place.Home && firstRun?.gateOpen == true)
    LaunchedEffect(subscriptions, needed, revision) { if (needed) session.follow { subscriptions.read() } }
    if (place == PhoneSubscriptions.Place.Home) {
        LaunchedEffect(subscriptions, reach, reached) { subscriptions.returned() }
        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { subscriptions.returned() }
        LaunchedEffect(state.page) {
            val page = state.page ?: return@LaunchedEffect
            openSignInPage(context, page)
            subscriptions.shown()
        }
    }
    if (step != null) SubscriptionSheet(subscriptions, step, state.sending, frosted)
}

/** One step, drawn as the computer's script answers it, the iPhone's `PhoneSubscriptionSheet`. */
@Composable
private fun SubscriptionSheet(subscriptions: PhoneSubscriptions, step: PhoneSignInStep, sending: Boolean, frosted: Boolean) {
    val context = LocalContext.current
    // A swipe that slips never stops a sign-in under way: Cancel, Close and Back do.
    PhoneSheet(frosted, onClose = subscriptions::close, tall = true, stays = step.waiting != null || step.field != null) {
        SubscriptionStepBody(step, sending, onPress = subscriptions::press, onEnter = subscriptions::enter) { openSignInPage(context, it) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SubscriptionStepBody(step: PhoneSignInStep, sending: Boolean, onPress: (String) -> Unit, onEnter: (String) -> Unit, onOpen: (String) -> Unit) {
    val palette = LocalPalette.current
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState().also { PhoneMotion.Scroll(it) }).padding(horizontal = PhoneTheme.space5)
            .padding(bottom = PhoneTheme.space5).testTag("sign-in-step-${step.id}"),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
    ) {
        Text(step.title, style = PhoneFonts.title, color = palette.text, modifier = Modifier.semantics { heading() }.testTag("sign-in-title"))
        if (step.lines.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            step.lines.forEachIndexed { at, line ->
                Text(line, style = PhoneFonts.callout, color = palette.secondary, modifier = Modifier.testTag("sign-in-line-$at"))
            }
        }
        step.code?.let { code ->
            SelectionContainer {
                Text(
                    code, style = PhoneFonts.mono.copy(fontSize = 28.sp, lineHeight = 34.sp, textDirection = TextDirection.Ltr), color = palette.text,
                    textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().inset(palette).padding(PhoneTheme.space4).testTag("sign-in-code"),
                )
            }
        }
        step.command?.let { command ->
            SelectionContainer {
                Text(
                    command, style = PhoneFonts.mono.copy(fontSize = 14.sp, lineHeight = 19.sp, textDirection = TextDirection.Ltr, textAlign = TextAlign.Left),
                    color = palette.text, modifier = Modifier.fillMaxWidth().inset(palette).padding(PhoneTheme.space3).testTag("sign-in-command"),
                )
            }
        }
        if (step.choices.isNotEmpty()) SignInChoices(step.choices, onPress = onPress)
        step.field?.let { field -> Entry(step, field, sending, onEnter) }
        for (link in step.links) Text(
            link.label, style = PhoneFonts.callout, color = palette.accent,
            modifier = Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { onOpen(link.url) }.padding(vertical = PhoneTheme.space3),
        )
        step.waiting?.let { waiting ->
            Row(
                Modifier.semantics(mergeDescendants = true) {}.testTag("sign-in-waiting"),
                horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(Modifier.size(16.dp), color = palette.secondary, strokeWidth = 2.dp)
                Text(waiting, style = PhoneFonts.callout, color = palette.secondary)
            }
        }
        step.problem?.let { problem ->
            Text(
                problem, style = PhoneFonts.callout, color = palette.warning,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("sign-in-problem"),
            )
        }
        if (step.buttons.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            for (button in step.buttons) PhoneButton(
                button.label, primary = button.tone == PhoneSignInStep.Tone.Primary, danger = button.tone == PhoneSignInStep.Tone.Danger,
                enabled = !button.busy, tag = "sign-in-${button.id}",
            ) { onPress(button.id) }
        }
        step.foot?.let { NoteLine(it, tag = "sign-in-foot") }
    }
}

private fun Modifier.inset(palette: PhonePalette): Modifier {
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    return background(palette.background, shape).border(1.dp, palette.line, shape)
}

/** What a step asks to be typed. A new step starts from its own words, so nothing typed for one is left for another. */
@Composable
private fun Entry(step: PhoneSignInStep, field: PhoneSignInStep.Field, sending: Boolean, onEnter: (String) -> Unit) {
    val palette = LocalPalette.current
    // Kept in memory alone, never in the window's saved state, since a key or a code may be typed here.
    var draft by remember(step.id) { mutableStateOf(field.value.orEmpty()) }
    val ready = draft.isNotBlank() && !sending
    val send = { if (ready) onEnter(draft) }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(field.label, style = PhoneFonts.caption, color = palette.secondary)
        PhoneField(
            draft, { draft = it }, field.placeholder.orEmpty(), singleLine = true, tag = "sign-in-field", secret = field.secret, label = field.label,
            keyboard = KeyboardOptions(
                keyboardType = if (field.secret) KeyboardType.Password else KeyboardType.Text, autoCorrectEnabled = false, imeAction = ImeAction.Send,
            ),
            actions = KeyboardActions(onSend = { send() }),
        )
        PhoneButton(field.send, primary = step.buttons.none { it.tone == PhoneSignInStep.Tone.Primary }, enabled = ready, tag = "sign-in-send", onClick = send)
    }
}

/** The subscriptions to pick from, one row each, as Home and the sheet list them. */
@Composable
internal fun SignInChoices(choices: List<PhoneSignInStep.Choice>, enabled: Boolean = true, onPress: (String) -> Unit) {
    val palette = LocalPalette.current
    Rows(choices) { choice ->
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button) { onPress(choice.id) }
                .padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3).testTag("sign-in-choice-${choice.id}"),
            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(choice.label, style = PhoneFonts.body, color = if (enabled) palette.text else palette.muted)
                choice.note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
            }
            RowChevron()
        }
    }
}

/** Home on a first mate with no usable subscription: the computer's first launch, on the phone. */
@Composable
internal fun ConnectHome(
    session: PhoneSession, home: PhoneSignInHome, scene: CrewSceneHost, focus: String?, modifier: Modifier, frosted: Boolean, openTask: (String) -> Unit,
) {
    val palette = LocalPalette.current
    val subscriptions = LocalSubscriptions.current ?: return
    val changesOff by session.changesOff.collectAsState()
    Column(
        modifier.verticalScroll(rememberScrollState()).padding(vertical = PhoneTheme.space4).testTag("connect-home"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        CrewStage(session, scene, focus, Modifier.fillMaxWidth().height(176.dp), frosted, openTask)
        val centered = Modifier.padding(horizontal = PhoneTheme.space4)
        Text(home.title, style = PhoneFonts.title, color = palette.text, textAlign = TextAlign.Center,
            modifier = centered.semantics { heading() }.testTag("connect-title"))
        Text(home.line, style = PhoneFonts.subheadline, color = palette.secondary, textAlign = TextAlign.Center, modifier = centered.testTag("connect-line"))
        home.problem?.let {
            Text(it, style = PhoneFonts.callout, color = palette.warning, textAlign = TextAlign.Center, modifier = centered.testTag("connect-problem"))
        }
        if (home.choices.isNotEmpty()) Column(centered.widthIn(max = 420.dp).padding(top = PhoneTheme.space2)) {
            SignInChoices(home.choices, enabled = changesOff == null, onPress = subscriptions::pressHome)
        }
    }
}
