import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

Panel {
  id: root
  moduleName: "lostcause.ncc-browser"
  ipcTarget: "lostcause.ncc-browser"
  manageIpc: false

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  readonly property string backendPath: String(Qt.resolvedUrl("ncc_mcp.py")).replace(/^file:\/\//, "")
  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color accent: Commons.Color.accent
  readonly property color urgent: bar ? bar.urgent : Commons.Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.45)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  // Live state from ncc_mcp.py
  property bool live: false
  property bool browserRunning: false
  property bool automationEnabled: false
  property bool skillInstalled: true
  property string mode: "offline"
  property string mcpUrl: "http://127.0.0.1:47821/mcp"
  property int port: 47821
  property string profileLabel: "NCC Browser"
  property int tabCount: 0
  property string defaultAgent: "agy"
  property var omarchyAgents: []
  property var browserIdentities: []
  property string feedback: ""
  property bool busy: false
  property var pendingArgs: ["status"]

  // Keyboard cursor state
  property string focusSection: "header"
  property int actionIndex: 0
  property int agentIndex: 0
  property int identityIndex: 0
  property bool cursorActive: false

  readonly property color barIconColor: live || automationEnabled ? barForeground : Qt.darker(barForeground, 1.55)
  readonly property string barTooltipText: live
    ? Model.neutralizeMarkup(strings.t("tooltip.live").arg(mcpUrl))
    : (automationEnabled
      ? Model.neutralizeMarkup(strings.t("tooltip.ready"))
      : Model.neutralizeMarkup(strings.t("tooltip.off")))

  readonly property string heroMetaText: live
    ? strings.t("hero.metaLive").arg("127.0.0.1:" + Commons.I18n.formatNumber(port))
    : (automationEnabled
      ? strings.t("hero.metaReady").arg(Commons.I18n.formatNumber(port))
      : strings.t("hero.metaStopped"))

  readonly property string heroDetailText: live
    ? strings.t("status.liveBadge")
    : (automationEnabled ? strings.t("status.readyBadge") : strings.t("status.offBadge"))

  function applyStatus(rawText) {
    try {
      var parsed = JSON.parse(String(rawText || "{}"))
      var norm = Model.normalizeStatusPayload(parsed)
      live = norm.live
      browserRunning = norm.browserRunning
      automationEnabled = norm.enabled
      skillInstalled = norm.skillInstalled
      mode = norm.mode
      mcpUrl = norm.mcpUrl
      port = norm.port
      profileLabel = norm.profileLabel
      tabCount = norm.tabCount
      defaultAgent = norm.defaultAgent
      omarchyAgents = norm.omarchyAgents
      browserIdentities = norm.browserIdentities
      if (norm.feedback !== "") feedback = norm.feedback
      ensureCursor()
    } catch (e) {
      // Keep previous state on malformed JSON
    }
  }

  function runBackend(args) {
    if (backendProcess.running) return
    pendingArgs = args
    busy = args[0] !== "status"
    backendProcess.command = ["python3", root.backendPath].concat(args)
    backendProcess.running = true
  }

  function refresh() {
    runBackend(["status"])
  }

  function toggleAutomation() {
    var next = !(live || automationEnabled)
    runBackend(["toggle", next ? "on" : "off"])
    if (next && !browserRunning) {
      Qt.callLater(function() {
        var pref = String(setting("preferredMode", "auto"))
        runBackend(["launch-browser", pref])
      })
    }
  }

  function connectAgent(agentId) {
    runBackend(["connect", String(agentId || "all")])
  }

  function launchBrowser(targetMode) {
    var m = targetMode || String(setting("preferredMode", "auto"))
    runBackend(["launch-browser", m])
  }

  function launchAgent(agentId) {
    close()
    runBackend(["launch-agent", String(agentId || "default")])
  }

  function studioAgent(agentId) {
    close()
    runBackend(["studio-agent", String(agentId || "default")])
  }

  function bootstrapNsite(agentId) {
    runBackend(["bootstrap-nsite", String(agentId || "default")])
  }

  function openNsite(agentId) {
    runBackend(["open-nsite", String(agentId || "default")])
  }

  function copyCommand(targetId) {
    runBackend(["copy", String(targetId || "url")])
  }

  function ensureCursor() {
    actionIndex = Model.clampIndex(actionIndex, 6)
    agentIndex = Model.clampIndex(agentIndex, omarchyAgents.length)
    identityIndex = Model.clampIndex(identityIndex, browserIdentities.length)
    if (focusSection === "agents" && omarchyAgents.length === 0) focusSection = "actions"
    if (focusSection === "identities" && browserIdentities.length === 0) {
      focusSection = omarchyAgents.length > 0 ? "agents" : "actions"
    }
  }

  function moveCursor(dx, dy) {
    cursorActive = true
    ensureCursor()
    if (dy !== 0) {
      if (focusSection === "header") {
        if (dy > 0) focusSection = "actions"
      } else if (focusSection === "actions") {
        if (dy < 0) {
          if (actionIndex >= 2) actionIndex -= 2
          else focusSection = "header"
        } else {
          if (actionIndex < 4) actionIndex += 2
          else if (omarchyAgents.length > 0) { focusSection = "agents"; agentIndex = 0 }
          else if (browserIdentities.length > 0) { focusSection = "identities"; identityIndex = 0 }
        }
      } else if (focusSection === "agents") {
        if (dy < 0) {
          if (agentIndex > 0) agentIndex--
          else focusSection = "actions"
        } else {
          if (agentIndex < omarchyAgents.length - 1) agentIndex++
          else if (browserIdentities.length > 0) { focusSection = "identities"; identityIndex = 0 }
        }
      } else if (focusSection === "identities") {
        if (dy < 0) {
          if (identityIndex > 0) identityIndex--
          else if (omarchyAgents.length > 0) { focusSection = "agents"; agentIndex = omarchyAgents.length - 1 }
          else focusSection = "actions"
        } else if (identityIndex < browserIdentities.length - 1) {
          identityIndex++
        }
      }
    } else if (dx !== 0 && focusSection === "actions") {
      actionIndex = Model.clampIndex(actionIndex + (dx > 0 ? 1 : -1), 6)
    }
    ensureCursor()
  }

  function activateCursor() {
    ensureCursor()
    if (focusSection === "header") {
      toggleAutomation()
    } else if (focusSection === "actions") {
      if (actionIndex === 0) connectAgent("all")
      else if (actionIndex === 1) launchAgent("default")
      else if (actionIndex === 2) studioAgent("default")
      else if (actionIndex === 3) bootstrapNsite("all")
      else if (actionIndex === 4) launchBrowser("auto")
      else if (actionIndex === 5) copyCommand("url")
    } else if (focusSection === "agents" && omarchyAgents.length > 0) {
      var a = omarchyAgents[agentIndex]
      if (a) studioAgent(a.id)
    } else if (focusSection === "identities" && browserIdentities.length > 0) {
      var b = browserIdentities[identityIndex]
      if (b) copyCommand(b.id)
    }
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  onOpenedChanged: if (opened) {
    cursorActive = false
    feedback = ""
    refresh()
    Qt.callLater(function() { if (panel.loadedContent) panel.loadedContent.forceActiveFocus() })
  }

  Timer {
    interval: root.opened ? 3500 : 12000
    repeat: true
    running: true
    triggeredOnStart: true
    onTriggered: root.refresh()
  }

  Process {
    id: backendProcess
    command: ["python3", root.backendPath, "status"]
    stdout: StdioCollector {
      id: backendStdout
      waitForEnd: true
      onStreamFinished: {
        root.busy = false
        root.applyStatus(String(text || "").slice(0, 32768))
      }
    }
    onExited: {
      root.busy = false
    }
  }

  ShellIpc {
    target: root.ipcTarget
    function open(): void { root.open() }
    function close(): void { root.close() }
    function show(): void { root.open() }
    function hide(): void { root.close() }
    function toggle(): void { root.toggle() }
    function refresh(): string { root.refresh(); return "ok" }
    function connectAll(): string { root.connectAgent("all"); return "ok" }
    function launchBrowser(): string { root.launchBrowser("auto"); return "ok" }
    function launchAgent(): string { root.launchAgent("default"); return "ok" }
    function studioAgent(): string { root.studioAgent("default"); return "ok" }
    function bootstrapNsites(): string { root.bootstrapNsite("all"); return "ok" }
    function status(): string { return root.mcpUrl }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    tooltipText: root.barTooltipText
    iconComponent: Component {
      Item {
        NccIcon {
          x: (parent.width - width) / 2
          y: (parent.height - height) / 2
          iconSize: button.iconSize
          color: root.barIconColor
          badgeColor: root.accent
          live: root.live
          ready: root.automationEnabled
          fontFamily: root.fontFamily
        }
      }
    }
    onPressed: function(buttonCode) {
      if (buttonCode === Qt.RightButton) root.connectAgent("all")
      else if (buttonCode === Qt.MiddleButton) root.studioAgent("default")
      else root.toggle()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(410))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight, Style.space(660))

    content: PanelKeyCatcher {
      id: keyCatcher
      implicitHeight: column.implicitHeight
      anchors.fill: parent
      onMoveRequested: function(dx, dy) {
        if (!root.cursorActive) { root.cursorActive = true; return }
        root.moveCursor(dx, dy)
      }
      onActivateRequested: if (root.cursorActive) root.activateCursor()
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(t) {
        if (t === "r" || t === "R") root.refresh()
        else if (t === "s" || t === "S") root.connectAgent("all")
        else if (t === "b" || t === "B") root.launchBrowser("auto")
        else if (t === "d" || t === "D") root.launchAgent("default")
        else if (t === "n" || t === "N") root.studioAgent("default")
        else if (t === "p" || t === "P") root.bootstrapNsite("all")
        else if (t === "c" || t === "C") root.copyCommand("url")
      }

      Flickable {
        id: panelFlick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: contentHeight > height
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: column
          width: panelFlick.width
          spacing: Style.space(12)

          // 1. Hero Header
          Item {
            id: header
            width: parent.width
            implicitHeight: hero.implicitHeight
            readonly property bool ringVisible: root.cursorActive && root.focusSection === "header"
            function focusHero() {
              root.cursorActive = true
              root.focusSection = "header"
            }

            PanelHero {
              id: hero
              width: parent.width
              title: Model.neutralizeMarkup(strings.t("hero.title"))
              meta: Model.neutralizeMarkup(root.heroMetaText)
              detail: Model.neutralizeMarkup(root.heroDetailText)
              foreground: root.foreground
              fontFamily: root.fontFamily
              iconOpacity: root.live || root.automationEnabled ? 1.0 : 0.55
              iconComponent: Component {
                NccIcon {
                  iconSize: Style.font.display
                  color: root.live ? root.accent : root.foreground
                  badgeColor: root.accent
                  live: root.live
                  ready: root.automationEnabled
                  fontFamily: root.fontFamily
                }
              }
              trailingControl: Component {
                ToggleSwitch {
                  id: powerSwitch
                  checked: root.live || root.automationEnabled
                  busy: root.busy
                  hasCursor: header.ringVisible
                  foreground: hero.foreground
                  accent: root.accent
                  onHovered: function(on) { if (on) header.focusHero() }
                  onToggled: root.toggleAutomation()

                  PanelToolTip {
                    visible: powerSwitch.containsMouse
                    text: Model.neutralizeMarkup(
                      (root.live || root.automationEnabled)
                        ? strings.t("hero.toggleOff")
                        : strings.t("hero.toggleOn")
                    )
                    fontFamily: hero.fontFamily
                  }
                }
              }
            }
          }

          // 2. Live MCP Endpoint & Telemetry Banner
          BorderSurface {
            width: parent.width
            implicitHeight: telemetryCol.implicitHeight + Style.space(18)
            radius: Style.cornerRadius
            color: Style.normalFillFor(root.foreground, root.live ? root.accent : root.dim)
            borderSpec: Border.controlSpec(root.live ? "selected" : "normal", root.foreground, root.live ? root.accent : root.dim)
            padding: Style.space(9)

            Column {
              id: telemetryCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              anchors.margins: Style.space(10)
              spacing: Style.space(4)

              Row {
                width: parent.width
                spacing: Style.space(8)

                Text {
                  textFormat: Text.PlainText
                  text: root.live ? "󰐥" : (root.automationEnabled ? "󰔟" : "󰅛")
                  color: root.live ? root.accent : root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }

                Text {
                  textFormat: Text.PlainText
                  text: root.mcpUrl
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.bold: true
                  width: Math.max(0, parent.width - Style.space(26))
                  elide: Text.ElideRight
                }
              }

              Row {
                width: parent.width
                spacing: Style.space(8)

                Text {
                  textFormat: Text.PlainText
                  text: strings.t("status.profile") + ": " + root.profileLabel
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }

                Text {
                  textFormat: Text.PlainText
                  text: "·"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }

                Text {
                  textFormat: Text.PlainText
                  text: strings.tn("status.tabs", root.tabCount).arg(Commons.I18n.formatNumber(root.tabCount))
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }

                Text {
                  textFormat: Text.PlainText
                  text: "·"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }

                Text {
                  textFormat: Text.PlainText
                  text: strings.t("status.skillReady")
                  color: root.skillInstalled ? root.accent : root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.bold: true
                }
              }
            }
          }

          // Feedback toast line
          Text {
            visible: root.feedback !== ""
            width: parent.width
            textFormat: Text.PlainText
            text: root.feedback
            color: root.accent
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            font.bold: true
            wrapMode: Text.WordWrap
          }

          // 3. Quick Agent & Nsite Studio Action Grid (3x2)
          Column {
            width: parent.width
            spacing: Style.space(8)

            PanelSectionHeader {
              text: strings.t("section.quickDrive")
              foreground: root.foreground
              fontFamily: root.fontFamily
            }

            Row {
              width: parent.width
              spacing: Style.space(8)

              Button {
                width: Math.floor((parent.width - parent.spacing) / 2)
                text: Model.neutralizeMarkup(strings.t("actions.syncAll"))
                iconText: "󰓦"
                foreground: root.foreground
                accent: root.accent
                active: true
                bordered: true
                hasCursor: root.cursorActive && root.focusSection === "actions" && root.actionIndex === 0
                horizontalPadding: Style.space(10)
                verticalPadding: Style.space(8)
                onHovered: function(on) { if (on) { root.cursorActive = true; root.focusSection = "actions"; root.actionIndex = 0 } }
                onClicked: root.connectAgent("all")
              }

              Button {
                width: parent.width - parent.children[0].width - parent.spacing
                text: Model.neutralizeMarkup(strings.t("actions.startAgent"))
                iconText: "󰚩"
                foreground: root.foreground
                accent: root.accent
                bordered: true
                hasCursor: root.cursorActive && root.focusSection === "actions" && root.actionIndex === 1
                horizontalPadding: Style.space(10)
                verticalPadding: Style.space(8)
                onHovered: function(on) { if (on) { root.cursorActive = true; root.focusSection = "actions"; root.actionIndex = 1 } }
                onClicked: root.launchAgent("default")
              }
            }

            Row {
              width: parent.width
              spacing: Style.space(8)

              Button {
                width: Math.floor((parent.width - parent.spacing) / 2)
                text: Model.neutralizeMarkup(strings.t("actions.studioAgent"))
                iconText: "🎨"
                foreground: root.foreground
                accent: root.accent
                bordered: true
                hasCursor: root.cursorActive && root.focusSection === "actions" && root.actionIndex === 2
                horizontalPadding: Style.space(10)
                verticalPadding: Style.space(8)
                onHovered: function(on) { if (on) { root.cursorActive = true; root.focusSection = "actions"; root.actionIndex = 2 } }
                onClicked: root.studioAgent("default")
              }

              Button {
                width: parent.width - parent.children[0].width - parent.spacing
                text: Model.neutralizeMarkup(strings.t("actions.bootstrapAll"))
                iconText: "🚀"
                foreground: root.foreground
                accent: root.accent
                bordered: true
                hasCursor: root.cursorActive && root.focusSection === "actions" && root.actionIndex === 3
                horizontalPadding: Style.space(10)
                verticalPadding: Style.space(8)
                onHovered: function(on) { if (on) { root.cursorActive = true; root.focusSection = "actions"; root.actionIndex = 3 } }
                onClicked: root.bootstrapNsite("all")
              }
            }

            Row {
              width: parent.width
              spacing: Style.space(8)

              Button {
                width: Math.floor((parent.width - parent.spacing) / 2)
                text: Model.neutralizeMarkup(strings.t("actions.launchBrowser"))
                iconText: "󰈹"
                foreground: root.foreground
                accent: root.accent
                bordered: true
                hasCursor: root.cursorActive && root.focusSection === "actions" && root.actionIndex === 4
                horizontalPadding: Style.space(10)
                verticalPadding: Style.space(8)
                onHovered: function(on) { if (on) { root.cursorActive = true; root.focusSection = "actions"; root.actionIndex = 4 } }
                onClicked: root.launchBrowser("auto")
              }

              Button {
                width: parent.width - parent.children[0].width - parent.spacing
                text: Model.neutralizeMarkup(strings.t("actions.copyEndpoint"))
                iconText: "󰆏"
                foreground: root.foreground
                accent: root.accent
                bordered: true
                hasCursor: root.cursorActive && root.focusSection === "actions" && root.actionIndex === 5
                horizontalPadding: Style.space(10)
                verticalPadding: Style.space(8)
                onHovered: function(on) { if (on) { root.cursorActive = true; root.focusSection = "actions"; root.actionIndex = 5 } }
                onClicked: root.copyCommand("url")
              }
            }
          }

          PanelSeparator {
            foreground: root.foreground
          }

          // 4. Omarchy Agents MCP & Nsite Matrix
          Column {
            width: parent.width
            spacing: Style.space(8)

            PanelSectionHeader {
              text: strings.t("section.omarchyAgents")
              foreground: root.foreground
              fontFamily: root.fontFamily
            }

            Repeater {
              model: root.omarchyAgents

              CursorSurface {
                id: agentRow
                required property var modelData
                required property int index
                width: column.width
                implicitHeight: agentRowContent.implicitHeight + Style.space(16)
                foreground: root.foreground
                accent: root.accent
                bordered: true
                current: modelData.inSync === true
                hasCursor: root.cursorActive && root.focusSection === "agents" && root.agentIndex === index

                MouseArea {
                  anchors.fill: parent
                  hoverEnabled: true
                  onEntered: {
                    root.cursorActive = true
                    root.focusSection = "agents"
                    root.agentIndex = agentRow.index
                  }
                  onClicked: root.studioAgent(agentRow.modelData.id)
                }

                Row {
                  id: agentRowContent
                  anchors.left: parent.left
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  anchors.margins: Style.space(10)
                  spacing: Style.space(8)

                  // Status indicator dot
                  Rectangle {
                    width: Style.space(8)
                    height: width
                    radius: width / 2
                    anchors.verticalCenter: parent.verticalCenter
                    color: agentRow.modelData.inSync
                      ? root.accent
                      : (agentRow.modelData.connected ? Qt.lighter(root.accent, 1.2) : root.dim)
                  }

                  // Agent Name + Config / npub / Nsite & Profile badges
                  Column {
                    width: Math.max(80, parent.width - actionRow.width - Style.space(28))
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(2)

                    Row {
                      spacing: Style.space(6)
                      width: parent.width

                      Text {
                        textFormat: Text.PlainText
                        text: agentRow.modelData.name
                        color: root.foreground
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall
                        font.bold: true
                      }

                      Text {
                        visible: agentRow.modelData.isDefault === true
                        textFormat: Text.PlainText
                        text: "DEFAULT"
                        color: root.accent
                        font.family: root.fontFamily
                        font.pixelSize: Math.max(9, Style.font.caption - 2)
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                      }

                      Text {
                        visible: agentRow.modelData.hasNsite === true
                        textFormat: Text.PlainText
                        text: "NSITE ✓"
                        color: root.accent
                        font.family: root.fontFamily
                        font.pixelSize: Math.max(9, Style.font.caption - 2)
                        font.bold: true
                        anchors.verticalCenter: parent.verticalCenter
                      }
                    }

                    Text {
                      width: parent.width
                      textFormat: Text.PlainText
                      text: (agentRow.modelData.inSync
                        ? strings.t("agent.connected")
                        : (agentRow.modelData.connected ? strings.t("agent.outOfSync") : strings.t("agent.notConnected")))
                        + (agentRow.modelData.hasProfile ? " · " + strings.t("agent.profileReady") : "")
                        + (agentRow.modelData.shortNpub !== "" ? " · " + agentRow.modelData.shortNpub : "")
                      color: agentRow.modelData.inSync ? root.accent : root.dim
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                      elide: Text.ElideRight
                    }
                  }

                  // Per-agent actions: Sync MCP, Launch Nsite Studio (with Skill), Bootstrap Nsite/Profile, Open Nsite
                  Row {
                    id: actionRow
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(4)

                    PanelActionButton {
                      iconText: agentRow.modelData.inSync ? "󰄬" : "󰓦"
                      tooltipText: Model.neutralizeMarkup(strings.t("agent.connectTooltip").arg(agentRow.modelData.name))
                      foreground: agentRow.modelData.inSync ? root.accent : root.foreground
                      fontFamily: root.fontFamily
                      bordered: true
                      onClicked: root.connectAgent(agentRow.modelData.id)
                    }

                    PanelActionButton {
                      iconText: "🎨"
                      tooltipText: Model.neutralizeMarkup(strings.t("agent.studioTooltip").arg(agentRow.modelData.name))
                      foreground: root.accent
                      fontFamily: root.fontFamily
                      bordered: true
                      onClicked: root.studioAgent(agentRow.modelData.id)
                    }

                    PanelActionButton {
                      iconText: "🚀"
                      tooltipText: Model.neutralizeMarkup(strings.t("agent.bootstrapTooltip").arg(agentRow.modelData.name))
                      foreground: root.foreground
                      fontFamily: root.fontFamily
                      bordered: true
                      onClicked: root.bootstrapNsite(agentRow.modelData.id)
                    }

                    PanelActionButton {
                      iconText: "󰖟"
                      tooltipText: Model.neutralizeMarkup(
                        strings.t("agent.openNsiteTooltip")
                          .arg(agentRow.modelData.name)
                          .arg(agentRow.modelData.nsiteAddress || "nsite://")
                      )
                      foreground: agentRow.modelData.hasNsite ? root.accent : root.foreground
                      fontFamily: root.fontFamily
                      bordered: true
                      onClicked: root.openNsite(agentRow.modelData.id)
                    }
                  }
                }
              }
            }
          }

          PanelSeparator {
            visible: root.browserIdentities.length > 0
            foreground: root.foreground
          }

          // 5. Browser Agent Identities (from Nostr Navigator's automation-settings.json)
          Column {
            visible: root.browserIdentities.length > 0
            width: parent.width
            spacing: Style.space(6)

            PanelSectionHeader {
              text: strings.t("section.browserIdentities")
              foreground: root.foreground
              fontFamily: root.fontFamily
            }

            Repeater {
              model: root.browserIdentities

              CursorSurface {
                id: identRow
                required property var modelData
                required property int index
                width: column.width
                implicitHeight: identContent.implicitHeight + Style.space(12)
                foreground: root.foreground
                accent: root.accent
                hasCursor: root.cursorActive && root.focusSection === "identities" && root.identityIndex === index

                MouseArea {
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onEntered: {
                    root.cursorActive = true
                    root.focusSection = "identities"
                    root.identityIndex = identRow.index
                  }
                  onClicked: root.copyCommand(identRow.modelData.id)
                }

                Row {
                  id: identContent
                  anchors.left: parent.left
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  anchors.margins: Style.space(8)
                  spacing: Style.space(8)

                  Text {
                    textFormat: Text.PlainText
                    text: "󰌆"
                    color: root.accent
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.bodySmall
                    anchors.verticalCenter: parent.verticalCenter
                  }

                  Column {
                    width: Math.max(80, parent.width - copyIdentBtn.width - Style.space(32))
                    anchors.verticalCenter: parent.verticalCenter

                    Text {
                      width: parent.width
                      textFormat: Text.PlainText
                      text: identRow.modelData.name
                      color: root.foreground
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                      elide: Text.ElideRight
                    }

                    Text {
                      width: parent.width
                      textFormat: Text.PlainText
                      text: identRow.modelData.shortNpub !== ""
                        ? identRow.modelData.shortNpub
                        : strings.t("identity.npubFallback")
                      color: root.dim
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                      elide: Text.ElideRight
                    }
                  }

                  PanelActionButton {
                    id: copyIdentBtn
                    iconText: "󰆏"
                    tooltipText: Model.neutralizeMarkup(strings.t("agent.copyTooltip").arg(identRow.modelData.name))
                    foreground: root.foreground
                    fontFamily: root.fontFamily
                    anchors.verticalCenter: parent.verticalCenter
                    onClicked: root.copyCommand(identRow.modelData.id)
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
