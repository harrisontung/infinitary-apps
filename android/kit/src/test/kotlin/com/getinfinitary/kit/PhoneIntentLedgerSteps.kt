package com.getinfinitary.kit

/** The ledger's steps by the names the tests on both phones use. */
internal fun PhoneIntentLedger.accept(id: Int, welcome: Int = Int.MAX_VALUE) = step(PhoneIntentLedger.Event.Accepted(id, welcome))

internal fun PhoneIntentLedger.lose(id: Int, welcome: Int) = step(PhoneIntentLedger.Event.Lost(id, welcome))

internal fun PhoneIntentLedger.drop(id: Int): PhoneIntent? = step(PhoneIntentLedger.Event.Refused(id)).firstOrNull()?.intent

/** The changes a snapshot contradicts, which the session says were taken back. */
internal fun PhoneIntentLedger.saw(snapshot: PhoneSnapshot, welcome: Int): List<PhoneIntent> =
    step(PhoneIntentLedger.Event.Heard(snapshot, welcome)).filter { it.end == IntentEnd.Unconfirmed }.map { it.intent }
