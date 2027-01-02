package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

/**
 * One step of connecting, renewing or managing a subscription, as the computer's script answers it
 * (src/renderer/src/settings/phoneSignIn.ts, `PhoneSignInStep`), the iPhone kit's struct of the same name.
 */
@Serializable
data class PhoneSignInStep(
    val id: String,
    val title: String,
    val lines: List<String>,
    val problem: String? = null,
    val code: String? = null,
    val command: String? = null,
    val choices: List<Choice>,
    val field: Field? = null,
    val links: List<Page>,
    val buttons: List<Button>,
    val waiting: String? = null,
    val foot: String? = null,
) {
    @Serializable data class Choice(val id: String, val label: String, val note: String? = null)
    /** The one sign-in and prompt the typed words are for. */
    @Serializable data class Answer(val signInId: String, val promptId: String)
    @Serializable
    data class Field(
        val label: String,
        val placeholder: String? = null,
        val value: String? = null,
        val secret: Boolean,
        val send: String,
        val sending: Boolean,
        val answer: Answer? = null,
    )
    @Serializable data class Page(val label: String, val url: String)
    @Serializable data class Button(val id: String, val label: String, val tone: Tone, val busy: Boolean = false)
    @Serializable
    enum class Tone {
        @SerialName("primary") Primary,
        @SerialName("plain") Plain,
        @SerialName("danger") Danger,
    }
}

/** Home on a first mate with no usable subscription (`PhoneSignInHome`). */
@Serializable
data class PhoneSignInHome(
    val title: String,
    val line: String,
    val choices: List<PhoneSignInStep.Choice>,
    /** What the message box says while it takes nothing. */
    val box: String,
    val problem: String? = null,
)

/** What the subscriptions read and change through: the session, or a test's stand-in for it. */
interface SubscriptionsHome {
    /** `waits` false leaves a long answer out of the check for a computer that stopped answering. */
    suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement
    val name: String
    val inReach: Boolean
    val canChange: Boolean
    /** The computer runs a sign-in under the name this phone gives it (`named-sign-ins`). */
    val namesSignIns: Boolean
    var onFlow: ((JsonElement) -> Unit)?
}

val PhoneSession.subscriptionsHome: SubscriptionsHome
    get() = object : SubscriptionsHome {
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean) = this@subscriptionsHome.ask(channel, args, waits)
        override val name get() = mac.value.name
        override val inReach get() = this@subscriptionsHome.inReach
        override val canChange get() = this@subscriptionsHome.canChange
        override val namesSignIns get() = signIns.named
        override var onFlow by this@subscriptionsHome.signIns::onFlow
    }

/**
 * Subscriptions from the phone (docs/android/subscriptions.md), the iPhone kit's `PhoneSubscriptions`.
 * The computer's script holds every rule and sentence; this asks the owner's yes, carries requests and hands typed
 * answers to the one sign-in that asked. The sign-in runs and stays on the computer. Everything here is in memory alone,
 * and every member is used on one thread, as the session's are.
 */
class PhoneSubscriptions(
    private val home: SubscriptionsHome,
    private val script: PhoneSettingsScript?,
    private val scope: CoroutineScope,
    /** The owner's own check on this phone, asked with what it is for. */
    private val gate: suspend (reason: String) -> PhoneBrowserGate.Answer,
    private val copy: (String) -> Unit,
) {
    /** Which screen shows the steps, so one sheet is up at a time. */
    enum class Place { Home, Settings }

    data class State(
        val step: PhoneSignInStep? = null,
        val home: PhoneSignInHome? = null,
        val place: Place = Place.Home,
        /** The provider's page to open in a browser over the app, once ([shown]). */
        val page: String? = null,
        /** The prompt whose typed answer left, until the computer's next step takes its place. */
        val answering: String? = null,
    ) {
        /** The typed answer is on its way. */
        val sending: Boolean
            get() = step?.field?.let { it.sending || (answering != null && it.answer?.promptId == answering) } == true
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private var held: JsonElement = JsonNull
    private var accounts: JsonElement = JsonArray(emptyList())
    private var providers: JsonElement = JsonArray(emptyList())
    private var devices: JsonElement = JsonArray(emptyList())
    private var moreAtHome = false
    /** The script runs elsewhere and answers later, so each event waits for the one before it. */
    private val turn = Mutex()

    @Serializable
    private data class Output(val state: JsonElement, val step: PhoneSignInStep? = null, val effects: List<Effect>)
    @Serializable
    private data class Effect(
        @SerialName("do") val kind: String,
        val id: String? = null,
        val reason: String? = null,
        val channel: String? = null,
        val args: List<JsonElement> = emptyList(),
        val url: String? = null,
        val text: String? = null,
    )

    init { home.onFlow = { flow -> happen("flow", "flow" to flow) } }

    /** The computer runs the sign-ins this phone starts, and this phone may start one. */
    val manages: Boolean get() = home.namesSignIns && home.canChange

    // What the person does

    fun connect(provider: String? = null, device: String? = null, from: Place) {
        _state.update { it.copy(place = from) }
        happen("connect", *given("providerId" to provider, "deviceId" to device))
    }

    fun manage(account: String, device: String? = null, from: Place) {
        _state.update { it.copy(place = from) }
        happen("manage", *given("accountId" to account, "deviceId" to device))
    }

    /** A card's Sign in, by the account's key across computers. The account may be one this phone has not read yet. */
    suspend fun signInAgain(key: String) {
        _state.update { it.copy(place = Place.Home) }
        read()
        happen("again", "account" to JsonPrimitive(key))
    }

    fun press(id: String) = happen("press", "id" to JsonPrimitive(id))

    /** One of Home's own choices. */
    fun pressHome(id: String) {
        if (id == "more") { moreAtHome = true; scope.launch { buildHome() }; return }
        connect(from = Place.Home)
        press(id)
    }

    /** Typed words go to the one sign-in and prompt the field names; an address or a name goes to the script. */
    fun enter(text: String) {
        val now = _state.value
        val field = now.step?.field ?: return
        if (now.sending) return
        val answer = field.answer ?: return happen("typed", "value" to JsonPrimitive(text))
        _state.update { it.copy(answering = answer.promptId) }
        scope.launch {
            val back = mutableListOf<Pair<String, JsonElement>>("promptId" to JsonPrimitive(answer.promptId))
            try {
                home.ask(PhoneRequest.`authAnswer`, listOf(JsonPrimitive(answer.promptId), JsonPrimitive(text), JsonPrimitive(answer.signInId)), true)
                back += "ok" to JsonPrimitive(true)
            } catch (error: Exception) {
                back += "ok" to JsonPrimitive(false)
                back += failure(error)
                _state.update { if (it.answering == answer.promptId) it.copy(answering = null) else it }
            }
            happen("answered", *back.toTypedArray())
        }
    }

    fun close() { if (_state.value.step != null) happen("closed") }

    /** The screen opened the page. */
    fun shown() = _state.update { it.copy(page = null) }

    // What the computer says

    /** Reads the accounts, the providers and the other computers again. One out of reach keeps the last reading. */
    suspend fun read() {
        coroutineScope {
            val accounts = async { ask(PhoneRequest.`accounts`) }
            val providers = async { ask(PhoneRequest.`providers`) }
            val devices = async { if (ask(PhoneRequest.`devicesShown`)?.get("shown").flag) ask(PhoneRequest.`deviceSignIns`) else null }
            accounts.await()?.let { this@PhoneSubscriptions.accounts = it }
            providers.await()?.let { this@PhoneSubscriptions.providers = it }
            devices.await()?.let { this@PhoneSubscriptions.devices = JsonArray(it.list) }
        }
        if (_state.value.step != null) happen("look")
        buildHome()
    }

    /** The connection changed, or the app is in front again: a running sign-in is read by its name. */
    fun returned() {
        if (held is JsonNull) return
        happen(if (home.inReach) "reached" else "look")
        scope.launch { buildHome() }
    }

    fun stop() { home.onFlow = null }

    private suspend fun buildHome() = turn.withLock {
        val built = page("signInHome", "facts" to facts(), "more" to JsonPrimitive(moreAtHome)) { PhoneJson.format.decodeFromString(PhoneSignInHome.serializer(), it) }
        if (built != null) _state.update { it.copy(home = built) }
    }

    private fun facts(): JsonElement = PhoneJson.obj(
        "home" to JsonPrimitive(home.name),
        "takes" to JsonPrimitive(home.namesSignIns || !home.inReach),
        "canChange" to JsonPrimitive(home.canChange || !home.inReach),
        "reached" to JsonPrimitive(home.inReach),
        "accounts" to accounts, "providers" to providers, "devices" to devices,
    )

    private fun happen(type: String, vararg fields: Pair<String, JsonElement>) {
        val event = PhoneJson.obj("type" to JsonPrimitive(type), "fresh" to JsonPrimitive(UUID.randomUUID().toString()), *fields)
        scope.launch {
            turn.withLock {
                val out = page("signIn", "state" to held, "event" to event, "facts" to facts()) { PhoneJson.format.decodeFromString(Output.serializer(), it) }
                    ?: return@withLock
                held = out.state
                _state.update { was ->
                    was.copy(
                        step = out.step, page = if (out.step == null) null else was.page,
                        answering = was.answering?.takeIf { out.step?.field?.answer?.promptId == it },
                    )
                }
                out.effects.forEach(::run)
            }
        }
    }

    private suspend fun <T> page(name: String, vararg input: Pair<String, JsonElement>, read: (String) -> T): T? {
        val script = script ?: return null
        return try { read(script.page(name, PhoneJson.write(PhoneJson.obj(*input)))) }
        catch (error: CancellationException) { throw error } catch (_: Exception) { null }
    }

    private fun run(effect: Effect) {
        when (effect.kind) {
            "confirm" -> {
                val id = effect.id ?: return
                val reason = effect.reason ?: return
                scope.launch {
                    val answer = when (gate(reason)) {
                        PhoneBrowserGate.Answer.Yes -> "yes"
                        PhoneBrowserGate.Answer.No -> "no"
                        PhoneBrowserGate.Answer.NoLock -> "no-lock"
                    }
                    happen("confirmed", "id" to JsonPrimitive(id), "answer" to JsonPrimitive(answer))
                }
            }
            "send" -> {
                val id = effect.id ?: return
                val request = PhoneRequest.entries.firstOrNull { it.raw == effect.channel } ?: return
                scope.launch { send(id, request, effect.args) }
            }
            "open" -> effect.url?.takeIf { it.startsWith("https://") || it.startsWith("http://") }?.let { url -> _state.update { it.copy(page = url) } }
            "copy" -> effect.text?.let(copy)
            "refresh" -> scope.launch { read() }
        }
    }

    private suspend fun send(id: String, request: PhoneRequest, args: List<JsonElement>) {
        val back = mutableListOf<Pair<String, JsonElement>>("id" to JsonPrimitive(id))
        try {
            // An install takes minutes, which never counts as a computer that stopped answering.
            back += "value" to home.ask(request, args, request != PhoneRequest.`installClient`)
            back += "ok" to JsonPrimitive(true)
        } catch (error: Exception) {
            back += "ok" to JsonPrimitive(false)
            back += failure(error)
        }
        happen("sent", *back.toTypedArray())
    }

    private suspend fun ask(request: PhoneRequest): JsonElement? = try {
        home.ask(request, emptyList(), true)
    } catch (_: Exception) {
        currentCoroutineContext().ensureActive()
        null
    }

    /** A change the connection dropped may have gone through: its outcome is read again, never guessed. */
    private suspend fun failure(error: Exception): Pair<String, JsonElement> {
        if (error is CancellationException) currentCoroutineContext().ensureActive()
        return when (error) {
            is PhoneError.Unavailable, is PhoneError.Unconfirmed, is CancellationException -> "away" to JsonPrimitive(true)
            else -> "error" to JsonPrimitive(error.message.orEmpty())
        }
    }

    private fun given(vararg fields: Pair<String, String?>): Array<Pair<String, JsonElement>> =
        fields.mapNotNull { (name, value) -> value?.let { name to JsonPrimitive(it) } }.toTypedArray()
}
