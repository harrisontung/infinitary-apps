package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import com.getinfinitary.app.AllowChoices
import com.getinfinitary.app.ApprovalFoot
import com.getinfinitary.app.CardChoices
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneFonts
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.app.PhoneTheme
import com.getinfinitary.app.givesHere
import com.getinfinitary.kit.ApprovalKey
import com.getinfinitary.kit.ApprovalKeys
import com.getinfinitary.kit.PhoneAllowMenu
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneDecision
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSecrets
import com.getinfinitary.kit.SecretsHome
import com.getinfinitary.kit.get
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import java.io.File

/** The three cards whose yeses differ only in how far they reach, as the computer builds each (`PhoneAllowCards.json`). */
internal fun allowCard(name: String): PhoneCard =
    PhoneCard.read(PhoneJson.parse(File(System.getProperty("infinitary.iosFixtures"), "PhoneAllowCards.json").readText())[name]!!)

/** A computer with one use waiting on the Secrets card, which this phone's enrolled key may allow once its list is read (`listed`). */
internal fun enrolledSecrets(scope: CoroutineScope, listed: Boolean = true): PhoneSecrets {
    val keys = object : ApprovalKeys {
        override suspend fun load() = ApprovalKey("pixel-device", "key") { _, _ -> error("A picture signs nothing") }
        override suspend fun create(): ApprovalKey = error("The phone holds its key")
        override suspend fun replace(damage: ApprovalKey.Damage): ApprovalKey = error("The phone holds its key")
        override val confirmation: String get() = "your fingerprint, face or screen lock"
    }
    val home = SecretsHome { channel, _ ->
        require(channel == PhoneRequest.`secretApprovals`) { "No answer for $channel" }
        PhoneJson.parse(
            """{"availability":"available","home":"c41a5779-70bc-400b-929d-19f4c4ed06ea","offered":false,
                "device":{"label":"Pixel","generation":1,"key":"key"},"formats":["${PhoneDecision.taskFormat}"],
                "waiting":[{"request":"7f3a","card":"card-secrets-use-7f3a","digest":"digest-7f3a","expires":1798270492922,
                "nonce":"nonce-7f3a","reason":"Read my next planning meeting","recipient":"Calendar","task":"Prepare the harbour meeting",
                "secrets":[{"ref":"calendar","label":"Planning calendar","version":1,"environment":""}],"facts":[]}]}""",
        )
    }
    return PhoneSecrets(home, "Pixel", keys, scope).also { if (listed) runBlocking { it.read() } }
}

/** The menu a card's page draws on its Allow button, which `picked` moves off the card's own start. */
internal fun allowMenu(card: PhoneCard, picked: String?, secrets: PhoneSecrets): PhoneAllowMenu? =
    PhoneAllowMenu.of(card, picked, homeTakes = true) { givesHere(it, card, secrets.use(card.id), secrets) }

/** The feet of a held change on GitHub, a task past its cost limit and a Secrets use, each under its card's title. */
@Composable
fun AllowFeetPicture() = PhoneLook {
    val scope = rememberCoroutineScope()
    val secrets = remember { enrolledSecrets(scope) }
    Column(
        Modifier.fillMaxSize().background(LocalPalette.current.background).padding(vertical = PhoneTheme.space4),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space5),
    ) {
        for (name in listOf("integration", "cost", "secrets")) {
            val sent = remember(name) { allowCard(name) }
            val allow = allowMenu(sent, null, secrets)?.let { AllowChoices(it) {} }
            val card = allow?.menu?.card ?: sent
            Column(Modifier.background(LocalPalette.current.raised)) {
                Text(card.title, style = PhoneFonts.headline, color = LocalPalette.current.text, modifier = Modifier.padding(PhoneTheme.space4))
                val use = secrets.use(card.id)
                if (use != null) ApprovalFoot(card, use, secrets, "Studio", enabled = true, onChoose = {}, allow = allow)
                else CardChoices(card, null, enabled = true, onChoose = {}, onNoteDone = {}, allow = allow)
            }
        }
    }
}
