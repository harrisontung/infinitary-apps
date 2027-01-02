package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.app.SubscriptionStepBody
import com.getinfinitary.kit.PhoneSignInStep
import com.getinfinitary.kit.PhoneSignInStep.Button
import com.getinfinitary.kit.PhoneSignInStep.Choice
import com.getinfinitary.kit.PhoneSignInStep.Tone

private const val KEEPS = "harbor finishes the sign-in and keeps it. This phone keeps nothing."

@Composable
private fun Step(step: PhoneSignInStep) = PhoneLook {
    Box(Modifier.fillMaxSize().background(LocalPalette.current.panel)) {
        SubscriptionStepBody(step, sending = false, onPress = {}, onEnter = {}, onOpen = {})
    }
}

/** The subscriptions a phone can connect, one of them asking for something on the computer first. */
@Composable
fun SubscriptionChoicesPicture() = Step(
    PhoneSignInStep(
        id = "choose", title = "Connect a subscription", lines = emptyList(),
        choices = listOf(Choice("openai-codex", "Codex"), Choice("anthropic-claude", "Claude", "install Claude Code first"), Choice("xai", "Grok"), Choice("openrouter", "OpenRouter")),
        links = emptyList(), buttons = listOf(Button("close", "Close", Tone.Plain)), foot = "Sign-ins stay on harbor. This phone keeps nothing.",
    ),
)

/** A code to type on the provider's page, while the computer waits for it. */
@Composable
fun SubscriptionCodePicture() = Step(
    PhoneSignInStep(
        id = "code", title = "Sign in to Codex on harbor", lines = listOf("Enter this code on openai.com."), code = "PHNE-4821", choices = emptyList(), links = emptyList(),
        buttons = listOf(Button("open", "Copy code and open openai.com", Tone.Primary), Button("cancel", "Cancel", Tone.Plain)),
        waiting = "Waiting for openai.com…", foot = KEEPS,
    ),
)

/** The code Claude's page shows, pasted back, after one the computer refused. */
@Composable
fun SubscriptionPastePicture() = Step(
    PhoneSignInStep(
        id = "answer", title = "Sign in to Claude on harbor", lines = listOf("Sign in on Claude's page, then copy the code it shows."),
        problem = "That code was not accepted. Start again.", choices = emptyList(), links = emptyList(),
        field = PhoneSignInStep.Field("Paste the code here", secret = false, send = "Submit", sending = false),
        buttons = listOf(Button("open", "Open the sign-in page", Tone.Primary), Button("cancel", "Cancel", Tone.Plain)), foot = KEEPS,
    ),
)
