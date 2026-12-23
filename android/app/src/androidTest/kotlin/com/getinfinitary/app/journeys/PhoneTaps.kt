package com.getinfinitary.app.journeys

import android.graphics.Bitmap
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2

/** A node can move again as the computer answers, even after Compose reports no scroll or inset animation. */
private fun <T : Any> stableTarget(read: () -> T?) {
    CardNodes.awaitSettled()
    var last: T? = null
    // Let a stale node escape to withLatest, which can find it again. No tap is sent in this loop.
    check(CardNodes.waitUntil(10_000, 100) {
        val now = read()
        (now != null && now == last && CardNodes.settled()).also { last = now }
    }) { "Tap target never stood still: $last" }
}

/** Stretch at a scroll end moves the pixels without changing accessibility bounds. */
private fun stablePixels(area: () -> Rect) {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    var last: Bitmap? = null
    stableTarget {
        val bounds = Rect(area())
        val shot = CardNodes.screen(instrumentation) ?: return@stableTarget null
        if (!bounds.intersect(0, 0, shot.width, shot.height) || bounds.isEmpty) return@stableTarget null
        val now = Bitmap.createBitmap(shot, bounds.left, bounds.top, bounds.width(), bounds.height())
        val same = last?.sameAs(now) == true
        last = now
        bounds.takeIf { same }
    }
}

internal fun UiObject2.whenStill(pixels: Boolean = false): UiObject2 = apply {
    if (pixels) stablePixels { visibleBounds } else stableTarget { visibleBounds.takeUnless { it.isEmpty } }
}

internal fun UiObject2.tapWhenStill(duration: Long? = null, before: () -> Unit = {}) {
    whenStill()
    before()
    if (duration == null) click() else click(duration)
}

internal fun UiObject2.holdWhenStill() {
    whenStill()
    longClick()
}

internal fun waitForPoint(x: Int, y: Int) {
    stablePixels { Rect(x - 8, y - 8, x + 9, y + 9) }
}

internal fun AccessibilityNodeInfo.tapWhenStill(): Boolean {
    // A replaced node must not redirect a press to the control that took its place.
    var gone = false
    stableTarget {
        gone = !refresh()
        if (gone) Rect() else Rect().also(::getBoundsInScreen)
    }
    return !gone && performAction(AccessibilityNodeInfo.ACTION_CLICK)
}

internal fun UiDevice.tapWhenStill(x: Int, y: Int): Boolean {
    waitForPoint(x, y)
    return click(x, y)
}

internal fun SemanticsNodeInteraction.tapWhenStill(): SemanticsNodeInteraction {
    stableTarget { fetchSemanticsNode().boundsInWindow.takeUnless { it.isEmpty } }
    return performClick()
}

internal fun SemanticsNodeInteraction.holdWhenStill() {
    stableTarget { fetchSemanticsNode().boundsInWindow.takeUnless { it.isEmpty } }
    performTouchInput { longClick() }
}
