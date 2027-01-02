package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement

/**
 * What [PhoneSession] hears of the sign-ins its computer runs, for the session, which builds one and is its only
 * caller. Used on the session's one thread.
 */
internal class PhoneSessionSignIns {
    /** A sign-in page the computer would open for its view, heard live (docs/android.md, "Google in Settings"). */
    var onPage: ((PhoneSignInPage) -> Unit)? = null
    /** A sign-in there that stopped waiting, heard live or replayed. */
    var onEnded: ((String) -> Unit)? = null
    /** A sign-in some phone or window named, whole after one of its steps (docs/android/subscriptions.md). */
    var onFlow: ((JsonElement) -> Unit)? = null
    /** Whether the computer runs a sign-in under the name this phone gives it (`named-sign-ins`). */
    var named = false; private set

    fun welcomed(changes: Set<String>) { named = PhoneContract.namedSignIns in changes }

    fun pushed(channel: String?, payload: JsonElement?, replayed: Boolean) {
        when (channel) {
            // A page opens only as it is asked; an ending still ends the wait after a reconnect.
            PAGE -> if (!replayed) PhoneSignInPage.read(payload)?.let { onPage?.invoke(it) }
            ENDED -> payload["id"].text?.let { onEnded?.invoke(it) }
            FLOW -> if (payload != null) onFlow?.invoke(payload)
        }
    }

    companion object {
        private const val PAGE = "inf:app:sign-in-page"
        private const val ENDED = "inf:app:sign-in-ended"
        private val FLOW = PhoneRequest.`authFlow`.raw
        val CHANNELS = setOf(PAGE, ENDED, FLOW)
    }
}
