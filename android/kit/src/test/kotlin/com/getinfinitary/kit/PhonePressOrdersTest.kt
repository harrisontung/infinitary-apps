package com.getinfinitary.kit

import com.getinfinitary.kit.PhonePressOrders.Move
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The captain's ask that a press shows at the tap, with INF-2553's answers for a refused and a lost one, and INF-20506's
 * finding that a later line could be credited to an earlier refused one (INF-20509). The iPhone's `PhonePressOrdersTests`
 * names the rules and what they do not reach, and holds the same ones on its own ledger.
 */
class PhonePressOrdersTest {
    /** Bounded check, on the real ledger: every order in which presses are made, taken or refused, answered, shown and cut off by one drop. */
    @Test fun everyOrderKeepsTheRules() {
        val lines = listOf(Move.Reply, Move.Steer, Move.Send).map { listOf(it, it) } + listOf(Move.Reply, Move.Steer).map { listOf(it, it, it) }
        val tasks = listOf(listOf(Move.Queue, Move.Unqueue), listOf(Move.Unqueue, Move.Queue), listOf(Move.Pin, Move.Unpin), listOf(Move.Unpin, Move.Pin), listOf(Move.Queue, Move.Pin))
        for (script in lines + tasks) {
            val found = PhonePressOrders.everyOrder(script)
            assertNull("$script", found.broken)
            val missed = listOf("Accepted Held", "Refused Refused", "Lost Held", "Lost Unconfirmed") - found.ends
            assertTrue("$script never ended $missed", missed.isEmpty())
        }
    }

    /**
     * Bounded check, on the real drawn Settings presses: every order of one or two presses, their answers, one drop and up
     * to two readings at once.
     */
    @Test fun everyOrderOfSettingsPressesKeepsTheRules() {
        val reviewed = PhoneSettingOrders.Move.Reviewed
        for (script in listOf(listOf(reviewed), listOf(reviewed, PhoneSettingOrders.Move.Standard), listOf(reviewed, PhoneSettingOrders.Move.Queued))) {
            val found = PhoneSettingOrders.everyOrder(script)
            assertNull("$script", found.broken)
            val missed = listOf("Accepted, made, read", "Refused, read", "Lost, made, read", "Lost, read") - found.ends
            assertTrue("$script never ended $missed", missed.isEmpty())
        }
    }
}
