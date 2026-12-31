import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

Item {
  id: root

  property bool opened: false
  readonly property string selfId: "io.github.guts444.slither"

  // Injected by the Omarchy shell host after Loader resolves.
  property var shell: null
  onShellChanged: {
    if (!root.opened && root.shell && root.shell.openPanelIds
        && root.shell.openPanelIds[root.selfId] === true) {
      root.open("{}")
    }
  }

  // ------------------------------------------------------------------ theme

  function opaque(c) {
    return Qt.rgba(c.r, c.g, c.b, 1.0)
  }

  readonly property color cabinetBg: root.opaque(Commons.Color.menu.background)
  readonly property color cabinetBorder: root.opaque(Commons.Color.accent)
  readonly property int frameWidth: 2
  readonly property int cornerRadius: Style.cornerRadius
  readonly property var borderSpec: Border.flat(root.cabinetBorder, root.frameWidth)

  // ------------------------------------------------------------ persistence

  readonly property string stateDir:
    (Quickshell.env("XDG_STATE_HOME") || (Quickshell.env("HOME") + "/.local/state"))
    + "/omarchy-slither"
  readonly property string statePath: root.stateDir + "/state.json"
  readonly property int stateCap: 16384

  property bool stateLoaded: false
  property string savedName: "Player"
  property string savedDifficulty: "medium"
  property string savedSkin: "theme-match"
  property var bestScores: ({ easy: 0, medium: 0, hard: 0 })

  function sanitizeName(value) {
    var clean = String(value || "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 18)
    return clean.length > 0 ? clean : "Player"
  }

  function applyState(text) {
    try {
      if (typeof text === "string" && text.length > 0 && text.length <= root.stateCap) {
        var parsed = JSON.parse(text)
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.playerName === "string") {
            root.savedName = root.sanitizeName(parsed.playerName)
          }
          if (parsed.difficultyId === "easy" || parsed.difficultyId === "medium" || parsed.difficultyId === "hard") {
            root.savedDifficulty = parsed.difficultyId
          }
          if (typeof parsed.skinId === "string" && /^[a-z0-9-]{1,32}$/.test(parsed.skinId)) {
            root.savedSkin = parsed.skinId
          }
          if (parsed.bestScores && typeof parsed.bestScores === "object") {
            var nextBest = { easy: 0, medium: 0, hard: 0 }
            var diffs = ["easy", "medium", "hard"]
            for (var i = 0; i < diffs.length; i++) {
              var k = diffs[i]
              var val = parsed.bestScores[k]
              if (typeof val === "number" && isFinite(val) && val >= 0) {
                nextBest[k] = Math.min(9999999, Math.floor(val))
              }
            }
            root.bestScores = nextBest
          }
        }
      }
    } catch (e) {
      // Missing or malformed state file simply falls back to defaults.
    }
    root.stateLoaded = true
  }

  function saveState() {
    if (!root.stateLoaded) return
    stateFile.setText(JSON.stringify({
      playerName: root.savedName,
      difficultyId: root.savedDifficulty,
      skinId: root.savedSkin,
      bestScores: root.bestScores
    }, null, 2))
  }

  FileView {
    id: stateFile
    path: root.statePath
    preload: false
    atomicWrites: true
    printErrors: false
  }

  Process {
    id: stateDirMaker
    command: ["mkdir", "-p", root.stateDir]
    onExited: stateReader.running = true
  }

  Process {
    id: stateReader
    command: ["head", "-c", String(root.stateCap + 1), root.statePath]
    stdout: StdioCollector {
      onStreamFinished: root.applyState(this.text)
    }
    onExited: function(exitCode) {
      if (exitCode !== 0 && !root.stateLoaded) {
        root.stateLoaded = true
      }
    }
  }

  Component.onCompleted: stateDirMaker.running = true

  // ------------------------------------------------------------- open/close

  function open(payloadJson) {
    root.opened = true
    Qt.callLater(function() { game.focusArena() })
    focusRetry.restart()
  }

  Timer {
    id: focusRetry
    interval: 60
    repeat: false
    onTriggered: {
      if (root.opened) game.focusArena()
    }
  }

  function close() {
    if (!root.opened) return
    game.pauseIfPlaying()
    root.opened = false
    if (root.shell && typeof root.shell.hide === "function") {
      root.shell.hide(root.selfId)
    }
  }

  function toggle() {
    if (root.opened) root.close()
    else root.open("{}")
  }

  // ----------------------------------------------------------------- window

  OverlayWindow {
    id: panel
    shown: root.opened
    WlrLayershell.namespace: "omarchy-slither"

    onContentRevealedChanged: {
      if (contentRevealed && root.opened) {
        game.focusArena()
      }
    }

    Rectangle {
      anchors.fill: parent
      color: Qt.rgba(0, 0, 0, 0.36)
    }

    // Clicking outside the cabinet pauses and dismisses the overlay.
    MouseArea {
      anchors.fill: parent
      onClicked: root.close()
    }

    BorderSurface {
      id: surface
      anchors.centerIn: parent
      width: cabinet.width + 2 * root.frameWidth + root.cornerRadius
      height: cabinet.height + 2 * root.frameWidth + root.cornerRadius
      radius: root.cornerRadius
      color: root.cabinetBg
      borderSpec: root.borderSpec
      clip: true

      // Keep clicks inside the cabinet from falling through to the backdrop.
      MouseArea {
        anchors.fill: parent
        onClicked: {}
      }

      Item {
        id: cabinet
        anchors.centerIn: parent

        readonly property real availW: Math.max(480, panel.width - Style.gapsOut * 6)
        readonly property real availH: Math.max(360, panel.height - Style.bar.sizeHorizontal - Style.gapsOut * 6)

        width: Math.round(Math.min(Math.max(720, availW * 0.72), Math.min(availW, 1120)))
        height: Math.round(Math.min(Math.max(480, availH * 0.76), Math.min(availH, 720)))

        Game {
          id: game
          anchors.fill: parent
          autoRun: root.opened

          fontFamily: Style.font.family
          colBackground: root.opaque(Commons.Color.background)
          colSurface: root.opaque(Commons.Color.menu.background)
          colForeground: Commons.Color.foreground
          colAccent: Commons.Color.accent
          colUrgent: Commons.Color.urgent
          colWarning: Commons.Color.warning
          colMuted: Commons.Color.muted

          playerName: root.savedName
          selectedDifficultyId: root.savedDifficulty
          selectedSkinId: root.savedSkin
          bestScores: root.bestScores

          onPreferencesChanged: function(name, diffId, skinId) {
            root.savedName = root.sanitizeName(name)
            root.savedDifficulty = diffId
            root.savedSkin = skinId
            root.saveState()
          }

          onBestScoreRecorded: function(diffId, score) {
            var nextBest = Object.assign({}, root.bestScores)
            if (score > (nextBest[diffId] || 0)) {
              nextBest[diffId] = Math.floor(score)
              root.bestScores = nextBest
              root.saveState()
            }
          }

          onCloseRequested: root.close()
        }
      }
    }
  }
}
