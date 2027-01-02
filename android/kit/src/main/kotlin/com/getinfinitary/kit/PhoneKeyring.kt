package com.getinfinitary.kit

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/**
 * What a Linux computer's own secret store needs before Secrets can open there (docs/secrets.md, "From a phone"), the
 * iPhone's `PhoneApprovals.Store`: `checking`, `locked`, `no-keyring`, `no-store`, `unanswered`, `empty` or
 * `restart`; one this phone does not know reads as unanswered.
 */
@Serializable
data class PhoneSecretStore(
    val state: String,
    /** Whether a typed keyring password opens it or makes its keyring. */
    val takesPassword: Boolean = false,
    /** The exact line that installs a store there. */
    val install: String? = null,
    val installRestarts: Boolean? = null,
    /** While the computer waits locked since its start. */
    val restart: String? = null,
) {
    /** Whether the password asked for makes a keyring, or null where this store takes none now. */
    val makes: Boolean?
        get() = when {
            !takesPassword -> null
            state == "locked" -> false
            state == "no-keyring" -> true
            else -> null
        }

    /** Whether the form offers to read the store again: where it takes no password and something still has to change there. */
    val checksAgain: Boolean get() = makes == null && state != "empty"

    /** What it needs, said over the form, and where only the computer's own screen opens it, that too. */
    fun words(computer: String): String {
        val screenOnly = !takesPassword && (state == "locked" || state == "no-keyring")
        return if (screenOnly) needs(computer) + "\n" + PhoneMessages.`settingsSecretsUnlockScreenThere`(`mac` = computer) else needs(computer)
    }

    private fun needs(computer: String): String = when (state) {
        "checking" -> PhoneMessages.`phoneSecretsKeyringChecking`(`computer` = computer)
        "locked" -> PhoneMessages.`phoneSecretsKeyringLocked`(`computer` = computer)
        "no-keyring" -> PhoneMessages.`phoneSecretsKeyringNotSetUp`(`computer` = computer)
        "no-store" -> if (install == null) PhoneMessages.`phoneSecretsKeyringNoStoreOther`(`computer` = computer)
            else PhoneMessages.`phoneSecretsKeyringNoStore`(`computer` = computer)
        "empty" -> PhoneMessages.`phoneSecretsKeyringOpen`(`computer` = computer)
        "restart" -> PhoneMessages.`settingsSecretsRestartToUseThere`(`mac` = computer)
        else -> PhoneMessages.`secretsKeyringUnanswered`(`computer` = computer)
    }

    /** The Secrets approvals row in a few words. */
    val summary: String
        get() = when (state) {
            "locked" -> PhoneMessages.`settingsSecretsStorageLocked`()
            "no-keyring" -> PhoneMessages.`settingsSecretsStorageNoKeyring`()
            "no-store" -> PhoneMessages.`settingsSecretsStorageNoStore`()
            "checking", "empty" -> PhoneMessages.`phoneSettingsStateOff`()
            "restart" -> PhoneMessages.`settingsSecretsStorageUnavailable`()
            else -> PhoneMessages.`settingsSecretsStorageUnanswered`()
        }
}

/**
 * The person's own check on this phone before it sends a keyring password: a fingerprint, a face or the screen lock,
 * asked for that one request with the sentence that says what it does.
 */
fun interface PhoneKeyringGate {
    suspend fun confirm(reason: String): PhoneBrowserGate.Answer
}

/** Whether the computer waits locked since its start and this phone can unlock it. */
val PhoneSecrets.waitsForKeyring: Boolean get() = approvals.value?.store.let { it?.restart != null && it.makes == false }

/**
 * Whether this card asks to keep a secret while the store needs its keyring first: the form then takes the place of the
 * card's fields and, where it takes the password, of the button that saves or opens a prompt. With no store the card
 * keeps its own Check again, which its words name.
 */
fun PhoneSecrets.keyringFirst(card: PhoneCard): Boolean {
    val store = approvals.value?.store ?: return false
    return !card.isPast && card.author == "host" && card.id.startsWith(PhoneContract.secretAskCardPrefix) &&
        (store.makes != null || store.install != null)
}

/** Whether the form stands in for this button of the card: its default, never the one that declines. */
fun PhoneSecrets.replaces(action: JsonElement, card: PhoneCard): Boolean =
    keyringFirst(card) && approvals.value?.store?.makes != null && action["default"].flag && !action["declines"].flag

/**
 * Sends a typed keyring password once the person confirmed this one request, and answers what to say, or null once the
 * keyring is open. Nothing is sent without a password, with two that differ, where the store takes none, or without the
 * confirmation. Nothing here keeps the password after the call.
 */
suspend fun PhoneSecrets.openKeyring(password: String, again: String, gate: PhoneKeyringGate): String? {
    val computer = computerName
    val makes = approvals.value?.store?.makes ?: return null
    if (password.isEmpty()) return null
    if (makes && password != again) return PhoneMessages.`settingsSecretsKeyringDiffer`()
    val reason = if (makes) PhoneMessages.`phoneSecretsKeyringConfirmMake`(`computer` = computer)
        else PhoneMessages.`phoneSecretsKeyringConfirmUnlock`(`computer` = computer)
    when (gate.confirm(reason)) {
        PhoneBrowserGate.Answer.Yes -> Unit
        PhoneBrowserGate.Answer.No -> return PhoneMessages.`phoneSecretsKeyringNotConfirmed`()
        PhoneBrowserGate.Answer.NoLock -> return PhoneMessages.`phoneSecretsKeyringNoLock`()
    }
    val words = try {
        when (sendKeyring(password, makes)) {
            "unlocked" -> null
            "wrong" -> PhoneMessages.`settingsSecretsKeyringWrong`(`mac` = computer)
            "changed" -> PhoneMessages.`settingsSecretsKeyringChanged`(`mac` = computer)
            "elsewhere" -> PhoneMessages.`settingsSecretsUnlockScreenThere`(`mac` = computer)
            "restart" -> PhoneMessages.`settingsSecretsRestartToUseThere`(`mac` = computer)
            else -> PhoneMessages.`settingsSecretsKeyringUnanswered`(`mac` = computer)
        }
    } catch (stopped: kotlinx.coroutines.CancellationException) {
        throw stopped
    } catch (error: Exception) {
        // Out of reach, a read would fail too; the next reach reads again.
        return error.message ?: PhoneMessages.`settingsSecretsKeyringUnanswered`(`mac` = computer)
    }
    read()
    return words
}
