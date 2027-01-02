package com.getinfinitary.app

import android.app.KeyguardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneBrowserGate
import com.getinfinitary.kit.PhoneKeyringGate
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSecrets
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.openKeyring
import com.getinfinitary.kit.waitsForKeyring
import kotlinx.coroutines.launch

/** A fingerprint, a face or the screen lock, asked afresh each time: no earlier answer is reused. */
internal suspend fun askTheOwner(context: Context, reason: String): PhoneBrowserGate.Answer {
    val app = context.applicationContext
    if (app.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return PhoneBrowserGate.Answer.NoLock
    val yes = (app as? PhoneApp)?.approvalPrompt?.confirm(PhoneMessages.phoneApprovalPromptTitle(), reason, anyStrength = true)
    return if (yes == true) PhoneBrowserGate.Answer.Yes else PhoneBrowserGate.Answer.No
}

/**
 * What a Linux computer's keyring needs, and its password typed here (docs/android/keyring-password.md),
 * the iPhone's `PhoneKeyringForm`: on Secrets approvals, on an ask to keep a secret, and from the notice under the message
 * box after a restart. An ask's card with no store keeps its own Check again, so the form there (`onCard`) adds none. The
 * fields live in this composition alone, never saved, and empty as they are sent.
 */
@Composable
internal fun KeyringForm(session: PhoneSession, secrets: PhoneSecrets, modifier: Modifier = Modifier, onCard: Boolean = false, onOpened: () -> Unit = {}) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val computer = session.mac.collectAsState().value.name
    val canChange = session.changesOff.collectAsState().value == null
    // The live connection, which `changesOff` just above redraws for; `reach` says In reach for a while after it drops.
    val inReach = session.inReach
    val store = secrets.approvals.collectAsState().value?.store ?: return
    val makes = store.makes
    var password by remember(makes) { mutableStateOf("") }
    var again by remember(makes) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf<String?>(null) }
    val second = remember { FocusRequester() }

    fun empty() { password = ""; again = "" }

    fun send() {
        if (busy || makes == null || password.isEmpty()) return
        if (makes && password != again) { said = PhoneMessages.`settingsSecretsKeyringDiffer`(); empty(); return }
        val typed = password to again
        empty()
        busy = true
        said = null
        scope.launch {
            try {
                said = secrets.openKeyring(typed.first, typed.second) { askTheOwner(context, it) }
            } finally { busy = false }
            if (said == null) onOpened()
        }
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(store.words(computer), style = PhoneFonts.callout, color = palette.secondary, modifier = Modifier.testTag("keyring-state"))
        store.install?.let { line ->
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                val shape = RoundedCornerShape(PhoneTheme.controlRadius)
                SelectionContainer(Modifier.fillMaxWidth().background(palette.panel, shape).border(1.dp, palette.line, shape).padding(PhoneTheme.space3)) {
                    Text(line, style = PhoneFonts.mono, color = palette.text, modifier = Modifier.testTag("keyring-install"))
                }
            }
            if (store.installRestarts == true) {
                Text(PhoneMessages.`phoneSecretsKeyringInstallRestart`(`computer` = computer), style = PhoneFonts.callout, color = palette.secondary)
            }
        }
        if (makes != null) {
            Text(
                if (makes) PhoneMessages.`settingsSecretsKeyringSetUpHow`(`mac` = computer) else PhoneMessages.`settingsSecretsKeyringUnlockHow`(`mac` = computer),
                style = PhoneFonts.callout, color = palette.secondary,
            )
            KeyringField(PhoneMessages.`settingsSecretsKeyringPassword`(), password, "keyring-password", !busy && canChange, last = !makes,
                onNext = { second.requestFocus() }, onDone = ::send) { password = it }
            if (makes) {
                KeyringField(PhoneMessages.`settingsSecretsKeyringPasswordAgain`(), again, "keyring-again", !busy && canChange, last = true,
                    focus = second, onDone = ::send) { again = it }
            }
            PhoneButton(
                if (busy) PhoneMessages.`phoneCommonSending`() else if (makes) PhoneMessages.`secretsAskSetUpKeyring`() else PhoneMessages.`secretsAskUnlock`(),
                primary = true, enabled = !busy && canChange && password.isNotEmpty() && (!makes || again.isNotEmpty()), tag = "keyring-send", onClick = ::send,
            )
        } else if (store.checksAgain && !onCard) {
            // A read out of reach fails and takes this page away; the phone reads again by itself once it reconnects.
            PhoneButton(PhoneMessages.`secretsAskCheckAgain`(), enabled = !busy && inReach, tag = "keyring-check-again") {
                busy = true
                scope.launch { try { secrets.read() } finally { busy = false } }
            }
        }
        said?.let { Text(it, style = PhoneFonts.callout, color = palette.warning, modifier = Modifier.testTag("keyring-said")) }
    }
}

@Composable
private fun KeyringField(
    label: String, value: String, tag: String, enabled: Boolean, last: Boolean,
    focus: FocusRequester? = null, onNext: () -> Unit = {}, onDone: () -> Unit, onValue: (String) -> Unit,
) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = PhoneFonts.callout.copy(fontWeight = FontWeight.Medium), color = palette.text)
        BasicTextField(
            value = value, onValueChange = onValue, enabled = enabled, singleLine = true,
            textStyle = PhoneFonts.callout.copy(color = palette.text), cursorBrush = SolidColor(palette.accent),
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false,
                imeAction = if (last) ImeAction.Done else ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { onNext() }, onDone = { onDone() }),
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).then(if (focus != null) Modifier.focusRequester(focus) else Modifier)
                .semantics { contentDescription = label }.testTag(tag),
            decorationBox = { inner ->
                Box(
                    Modifier.fillMaxWidth().background(palette.panel, shape).border(1.dp, palette.line, shape)
                        .padding(horizontal = PhoneTheme.space3, vertical = 13.dp),
                    contentAlignment = Alignment.CenterStart,
                ) { inner() }
            },
        )
    }
}

/** Under the message box while the computer waits locked since its start: what waits, and Unlock, which opens the form. */
@Composable
internal fun KeyringNotice(session: PhoneSession) {
    val secrets = LocalSecrets.current ?: return
    val computer = session.mac.collectAsState().value.name
    secrets.approvals.collectAsState().value
    if (!secrets.waitsForKeyring) return
    // Kept only while the notice stands, so the next lock starts with the sheet closed.
    var open by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(
            PhoneMessages.`phoneSecretsKeyringLocked`(`computer` = computer), style = PhoneFonts.caption, color = LocalPalette.current.secondary,
            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().testTag("keyring-notice"),
        )
        PhoneButton(PhoneMessages.`secretsAskUnlock`(), tag = "keyring-notice-unlock") { open = true }
    }
    if (open) PhoneSheet(frosted = false, onClose = { open = false }) {
        KeyringForm(session, secrets, Modifier.verticalScroll(rememberScrollState()).padding(PhoneTheme.space4)) { open = false }
    }
}
