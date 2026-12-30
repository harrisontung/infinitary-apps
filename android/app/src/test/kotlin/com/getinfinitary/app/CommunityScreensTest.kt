package com.getinfinitary.app

import android.app.Application
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.getinfinitary.kit.CommunityHome
import com.getinfinitary.kit.PhoneCommunity
import com.getinfinitary.kit.PhoneCommunityPage
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneRequest
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
 * add; the link rows work without the computer", and the approved plan for its tabs: "Yes, Find, Added and Mine on both
 * apps." PhoneCommunityTest owns what is sent; this owns what each side offers.
 * Fixture: the pages the Settings script answers for the phone check's shared list, what it added and every way an item the
 * person made can stand (tests/helpers/phoneSettings.ts).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CommunityScreensTest : PhoneScreenFixture() {
    private val asked = mutableListOf<String>()

    private fun show(json: String, changes: Boolean = true, dark: Boolean = false): PhoneCommunity {
        val page = PhoneJson.format.decodeFromString(PhoneCommunityPage.serializer(), json)
        val home = object : CommunityHome {
            override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement = error("Nothing is asked")
            override val canChange = changes
            override val name = mac.name
            override fun reach(side: PhoneCommunity.Side) = PhoneCommunity.Reach.Older
        }
        val community = PhoneCommunity(home, script = null)
        compose.setContent {
            PhoneLook(dark = dark) {
                Column(
                    Modifier.fillMaxSize().background(LocalPalette.current.panel).verticalScroll(rememberScrollState()).padding(PhoneTheme.space4),
                ) { CommunityPage(page, community, changes) { press, row -> asked += "${press.kind} ${press.item} ${press.id} on $row" } }
            }
        }
        return community
    }

    private fun press(tag: String) = compose.onNodeWithTag(tag).performScrollTo().performClick()

    @Test fun addAndUpdateAskForTheirOwnItem() {
        show(FIND_PAGE)
        picture("settings-community-light")
        press("community-add-evening-recap")
        press("community-update-standup-notes")
        assertEquals(listOf("add runbook evening-recap on evening-recap", "update runbook standup-notes on standup-notes"), asked)
    }

    @Test fun theSwitchChoosesASide() {
        val community = show(FIND_PAGE)
        press("community-sides-mine")
        compose.runOnIdle { assertEquals(PhoneCommunity.Side.Mine, community.side.value) }
    }

    @Test fun removeAsksFirst() {
        show(ADDED_PAGE)
        picture("settings-community-added-light")
        press("community-turn-on-added-panel-world-clocks")
        press("community-remove-added-runbook-evening-recap")
        assertEquals(listOf("turn-on panel world-clocks on added-panel-world-clocks"), asked)
        compose.onNodeWithTag("community-remove-keep").performClick()
        press("community-remove-added-runbook-evening-recap")
        compose.onNodeWithTag("community-remove-confirm").performClick()
        assertEquals("remove runbook evening-recap on added-runbook-evening-recap", asked.last())
        assertEquals(2, asked.size)
    }

    @Test fun eachMadeItemOffersWhatItsStateAllows() {
        show(MINE_PAGE)
        picture("settings-community-mine-light")
        press("community-share-mine-runbook-weekly-budget")
        press("community-take-back-mine-runbook-release-checklist")
        assertEquals(
            listOf("share runbook weekly-budget on mine-runbook-weekly-budget", "take-back runbook release-checklist on mine-runbook-release-checklist"),
            asked,
        )
        for (id in listOf("reading-list", "bill-reminder", "inbox-sweeper")) for (kind in listOf("share", "take-back")) {
            compose.onNodeWithTag("community-$kind-mine-runbook-$id").assertDoesNotExist()
        }
    }

    @Test fun aSideWithNothingSaysSo() {
        show(EMPTY_PAGE)
        picture("settings-community-empty")
        compose.onNodeWithTag("community-empty-runbook").assertTextEquals("You added no runbooks yet.")
        compose.onNodeWithTag("community-links").assertDoesNotExist()
    }

    @Test fun anOlderComputerSaysSoInPlaceOfTheRows() {
        show(OLDER_PAGE)
        picture("settings-community-older")
        compose.onNodeWithTag("community-notice").assertTextEquals("Update Infinitary on Test Mac mini to see what you added and made.")
        compose.onNodeWithTag("community-section-runbook").assertDoesNotExist()
    }

    @Test @Config(qualifiers = "+night") fun findInDark() {
        show(FIND_PAGE, dark = true)
        picture("settings-community-dark")
        compose.onNodeWithTag("community-add-world-clocks").assertIsEnabled()
    }

    @Test @Config(qualifiers = "+night") fun mineInDark() {
        show(MINE_PAGE, dark = true)
        picture("settings-community-mine-dark")
        compose.onNodeWithTag("community-share-mine-runbook-weekly-budget").assertIsEnabled()
    }

    @Test @Config(qualifiers = WIDE) fun findOnAWideTablet() {
        show(FIND_PAGE)
        picture("settings-community-wide")
        compose.onNodeWithTag("community-add-world-clocks").assertIsEnabled()
    }

    @Test fun everyPressIsOffWhereNothingMayChangeAndALinkStillOpens() {
        show(FIND_PAGE, changes = false)
        picture("settings-community-read-only")
        for (tag in listOf("add-evening-recap", "update-standup-notes", "add-world-clocks")) compose.onNodeWithTag("community-$tag").assertIsNotEnabled()
        compose.onNodeWithTag("community-github").performScrollTo().performClick()
        val opened = shadowOf(context).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, opened?.action)
        // src/shared/releaseTracking.ts, STAR_PAGE_URL.
        assertEquals("https://github.com/infinitary-labs/infinitary-apps", opened?.dataString)
    }
}

private val FIND_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"find"},
  "find": {"label":"Find a runbook or panel","kinds":{"name":"Which kind","choices":[{"value":"all","label":"All"},{"value":"runbook","label":"Runbooks"},{"value":"panel","label":"Panels"}],"value":"all"}},
  "sections": [
    { "id":"runbook","label":"Newest runbooks","more":{"label":"Show all 27 runbooks","alone":true}, "rows": [
      { "id":"evening-recap","name":"Evening recap","lines":["by ana-r · v1.0.0","Gathers what each task did today into one evening note."], "presses": [
        {"kind":"add","id":"evening-recap","item":"runbook","label":"Add","name":"Add Evening recap"}
      ] },
      { "id":"standup-notes","name":"Standup notes","lines":["by ana-r · v1.0.0","Gathers what each task did yesterday into one morning note."], "presses": [
        {"kind":"update","id":"standup-notes","item":"runbook","label":"Update","name":"Update Standup notes to version 1.1.0"}
      ] }
    ] },
    { "id":"panel","label":"Newest panels","more":{"label":"Show all 14 panels","alone":true}, "rows": [
      { "id":"tokyo-clock","name":"Tokyo clock","lines":["by ana-r · v1.0.0","The time in Tokyo, beside your own."],"state":"Added", "presses": [
      ] },
      { "id":"world-clocks","name":"World clocks","lines":["by ana-r · v1.0.0","Four cities in one row."],"error":"Its files could not be fetched. Try again later.", "presses": [
        {"kind":"add","id":"world-clocks","item":"panel","label":"Add","name":"Add World clocks"}
      ] }
    ] }
  ],
  "links": { "label":"GitHub, Discord and X","open":"Open", "rows": [
    {"id":"github","title":"Infinitary on GitHub","line":"Star the project to help other people find it.","url":"https://github.com/infinitary-labs/infinitary-apps","name":"Open GitHub"},
    {"id":"discord","title":"Discord","line":"Join to ask questions and see what people build.","url":"https://discord.gg/Wsy2NpnZDu","name":"Open Discord"},
    {"id":"x","title":"X","line":"Follow for news and new releases.","url":"https://x.com/getinfinitary","name":"Open X"}
  ] }
}
"""

private val ADDED_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"added"},
  "sections": [
    { "id":"runbook","label":"Runbooks", "rows": [
      { "id":"added-runbook-evening-recap","name":"Evening recap","lines":["By ana-r · https://github.com/ana-r/desk/evening-recap · version 1.0.0"], "presses": [
        {"kind":"remove","id":"evening-recap","item":"runbook","label":"Remove","name":"Remove Evening recap","ask":{"question":"Remove Evening recap? Its files and its panels' saved data go with it.","confirm":"Remove","keep":"Keep"}}
      ] },
      { "id":"added-runbook-standup-notes","name":"Standup notes","lines":["By ana-r · https://github.com/ana-r/desk/standup-notes · version 1.0.0","Version 1.1.0 is in Community."], "presses": [
        {"kind":"update","id":"standup-notes","item":"runbook","label":"Update","name":"Update Standup notes to version 1.1.0"},
        {"kind":"remove","id":"standup-notes","item":"runbook","label":"Remove","name":"Remove Standup notes","ask":{"question":"Remove Standup notes? Its files and its panels' saved data go with it.","confirm":"Remove","keep":"Keep"}}
      ] }
    ] },
    { "id":"panel","label":"Panels", "rows": [
      { "id":"added-panel-world-clocks","name":"World clocks","lines":["By ana-r · https://github.com/ana-r/desk/world-clocks · version 1.0.0"],"error":"Stopped: it was withdrawn from Community as harmful. It does nothing until you turn it back on.", "presses": [
        {"kind":"turn-on","id":"world-clocks","item":"panel","label":"Turn back on","name":"Turn World clocks back on"},
        {"kind":"remove","id":"world-clocks","item":"panel","label":"Remove","name":"Remove World clocks","ask":{"question":"Remove World clocks? Its files and saved data go with it.","confirm":"Remove","keep":"Keep"}}
      ] }
    ] }
  ]
}
"""

private val MINE_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"mine"},
  "sections": [
    { "id":"runbook","label":"Runbooks", "rows": [
      { "id":"mine-runbook-release-checklist","name":"Release checklist","lines":["Shared as version 1.1.0."], "presses": [
        {"kind":"share","id":"release-checklist","item":"runbook","label":"Share new version","name":"Share a new version of Release checklist"},
        {"kind":"take-back","id":"release-checklist","item":"runbook","label":"Take back","name":"Take Release checklist back"}
      ] },
      { "id":"mine-runbook-weekly-budget","name":"Weekly budget","lines":["Not shared."], "presses": [
        {"kind":"share","id":"weekly-budget","item":"runbook","label":"Share","name":"Share Weekly budget"}
      ] },
      { "id":"mine-runbook-reading-list","name":"Reading list","lines":["Being shared. A card asks you before anything is public."], "presses": [
      ] },
      { "id":"mine-runbook-bill-reminder","name":"Bill reminder","lines":["Being taken back. A card asks you before anything changes."], "presses": [
      ] },
      { "id":"mine-runbook-trip-planner","name":"Trip planner","lines":["You took it back. People who added it keep their copy."], "presses": [
        {"kind":"share","id":"trip-planner","item":"runbook","label":"Share new version","name":"Share a new version of Trip planner"}
      ] },
      { "id":"mine-runbook-garden-log","name":"Garden log","lines":["Its files are gone from your repository, so Community no longer offers it."], "presses": [
        {"kind":"share","id":"garden-log","item":"runbook","label":"Share new version","name":"Share a new version of Garden log"}
      ] },
      { "id":"mine-runbook-inbox-sweeper","name":"Inbox sweeper","lines":["Withdrawn from Community as harmful."], "presses": [
      ] },
      { "id":"mine-runbook-news-digest","name":"News digest","lines":["Sign in to GitHub in Settings to see whether it is shared."], "presses": [
        {"kind":"share","id":"news-digest","item":"runbook","label":"Share","name":"Share News digest"}
      ] }
    ] },
    { "id":"panel","label":"Panels","empty":"You made no panels yet. Ask the first mate to make one.", "rows": [
    ] }
  ]
}
"""

private val EMPTY_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"added"},
  "sections": [
    { "id":"runbook","label":"Runbooks","empty":"You added no runbooks yet.", "rows": [
    ] },
    { "id":"panel","label":"Panels","empty":"You added no panels yet.", "rows": [
    ] }
  ]
}
"""

private val OLDER_PAGE = """
{
  "summary": "Runbooks and panels people share",
  "sides": {"name":"Community","choices":[{"value":"find","label":"Find"},{"value":"added","label":"Added"},{"value":"mine","label":"Mine"}],"value":"mine"},
  "notice": {"text":"Update Infinitary on Test Mac mini to see what you added and made."},
  "sections": [
  ]
}
"""
