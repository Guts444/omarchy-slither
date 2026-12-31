import QtQuick
import QtQuick.Layouts
import qs.Commons
import qs.Commons as Commons
import "engine/config.mjs" as Config
import "engine/gameEngine.mjs" as Engine
import "engine/renderer.mjs" as Renderer

Item {
  id: root
  focus: true

  property bool autoRun: false
  property bool showPerformance: false

  property string fontFamily: "sans-serif"
  property color colBackground: "#101315"
  property color colSurface: "#14181c"
  property color colForeground: "#e2e8f0"
  property color colAccent: "#00f5d4"
  property color colUrgent: "#ff2a54"
  property color colWarning: "#ffd166"
  property color colMuted: "#707880"

  property string playerName: "Player"
  property string selectedDifficultyId: "medium"
  property string selectedSkinId: "theme-match"
  property var bestScores: ({ easy: 0, medium: 0, hard: 0 })

  signal preferencesChanged(string name, string diffId, string skinId)
  signal bestScoreRecorded(string diffId, int score)
  signal closeRequested()

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  // ------------------------------------------------------------- theme helpers

  readonly property real bgLuminance: 0.299 * colBackground.r + 0.587 * colBackground.g + 0.114 * colBackground.b
  readonly property bool isDark: bgLuminance < 0.5

  readonly property color colSubtext: root.rgba(root.colForeground, 0.68)

  function rgba(c, alpha) {
    return Qt.rgba(c.r, c.g, c.b, alpha)
  }

  function contrastOn(c) {
    var lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b
    return lum > 0.55 ? "#0b1018" : "#ffffff"
  }

  function currentTheme() {
    return {
      bg: String(root.colBackground),
      fg: String(root.colForeground),
      accent: String(root.colAccent),
      urgent: String(root.colUrgent),
      warning: String(root.colWarning),
      muted: String(root.colMuted),
      fontFamily: root.fontFamily
    }
  }

  function skinPreviewColor(skin, idx) {
    if (skin.id === "theme-match" || skin.isThemeMatch) {
      return idx === 0 ? root.colAccent : root.colForeground
    }
    var colors = skin.colors || ["#00f5d4"]
    return colors[Math.min(idx, colors.length - 1)]
  }

  function formatDuration(seconds) {
    var total = Math.max(0, Math.floor(seconds || 0))
    var mins = Math.floor(total / 60)
    var secs = total % 60
    return String(mins) + ":" + (secs < 10 ? "0" : "") + String(secs)
  }

  function currentBest() {
    return (root.bestScores && root.bestScores[root.selectedDifficultyId]) || 0
  }

  // ----------------------------------------------------------- engine state

  property var _engine: null
  property var _renderer: null
  property var _latestState: null

  property string mode: "menu" // "menu" | "playing" | "paused" | "gameover"
  property int hudScore: 0
  property int hudRank: 1
  property int hudTotalSnakes: 0
  property int hudKills: 0
  property bool hudBoosting: false
  property bool hudCanBoost: true
  property real hudBoostRatio: 1.0
  property var summaryData: null
  property bool isNewBest: false
  readonly property var arenaTheme: currentTheme()

  onArenaThemeChanged: {
    // The frame loop sleeps during pause, but the theme is still live.
    if (autoRun && mode === "paused") {
      arenaCanvas.requestPaint()
      minimapCanvas.requestPaint()
    }
  }

  ListModel { id: leaderboardModel }
  ListModel { id: killFeedModel }

  // Input state
  property real pointerAngle: 0
  property bool mouseBoosting: false
  property bool keyBoost: false
  property bool keyUp: false
  property bool keyDown: false
  property bool keyLeft: false
  property bool keyRight: false
  property bool useKeyboardSteer: false
  property real _lastMouseX: -1
  property real _lastMouseY: -1
  property real _minimapElapsed: 0
  property real _hudElapsed: 0

  readonly property var difficultiesList: [
    { id: "easy", labelKey: "difficulty.easy", descKey: "difficulty.easyDesc" },
    { id: "medium", labelKey: "difficulty.medium", descKey: "difficulty.mediumDesc" },
    { id: "hard", labelKey: "difficulty.hard", descKey: "difficulty.hardDesc" }
  ]

  readonly property var skinsList: Config.SKINS

  Component.onCompleted: {
    _engine = new Engine.GameEngine()
    _renderer = new Renderer.GameRenderer()
    _engine.startAttractMode({ difficultyId: root.selectedDifficultyId })
    _latestState = _engine.getState()
    syncHudFromState(_latestState)
  }

  onAutoRunChanged: {
    if (!autoRun) {
      resetInputs()
      pauseIfPlaying()
    } else if (_engine) {
      _latestState = _engine.getState()
      arenaCanvas.requestPaint()
      minimapCanvas.requestPaint()
    }
  }

  function focusArena() {
    nameField.focus = false
    keyCatcher.forceActiveFocus()
  }

  function pauseIfPlaying() {
    if (_engine && _engine.mode === "playing") {
      _engine.setPaused(true)
      _latestState = _engine.getState()
      syncHudFromState(_latestState)
    }
  }

  function resetInputs() {
    mouseBoosting = false
    keyBoost = false
    keyUp = false
    keyDown = false
    keyLeft = false
    keyRight = false
  }

  function startRun() {
    if (!_engine) return
    var cleanName = String(nameField.text || root.playerName || "Player")
      .replace(/[\u0000-\u001f\u007f<>]/g, "")
      .trim()
      .slice(0, 18) || "Player"
    root.playerName = cleanName
    root.isNewBest = false
    root.preferencesChanged(cleanName, root.selectedDifficultyId, root.selectedSkinId)
    resetInputs()
    _lastMouseX = -1
    _lastMouseY = -1
    _renderer.resetCamera()
    _minimapElapsed = 1 / 16
    _engine.startNewGame({
      playerName: cleanName,
      difficultyId: root.selectedDifficultyId,
      skinId: root.selectedSkinId
    })
    _latestState = _engine.getState()
    syncHudFromState(_latestState)
    focusArena()
  }

  function togglePause() {
    if (!_engine) return
    if (_engine.mode === "playing" || _engine.mode === "paused") {
      _engine.togglePause()
      resetInputs()
      _latestState = _engine.getState()
      syncHudFromState(_latestState)
      focusArena()
    }
  }

  function resumeRun() {
    if (!_engine) return
    if (_engine.mode === "paused") {
      _engine.setPaused(false)
      _latestState = _engine.getState()
      syncHudFromState(_latestState)
      focusArena()
    }
  }

  function goToLobby() {
    if (!_engine) return
    if (_engine.player && _engine.player.alive) {
      var peak = Math.max(_engine.player.score || 0, _engine._peakPlayerScore || 0)
      if (peak > root.currentBest()) {
        root.bestScoreRecorded(root.selectedDifficultyId, peak)
      }
    }
    resetInputs()
    _engine.startAttractMode({ difficultyId: root.selectedDifficultyId })
    _latestState = _engine.getState()
    syncHudFromState(_latestState)
    focusArena()
  }

  function selectDifficulty(diffId) {
    if (root.selectedDifficultyId === diffId) return
    root.selectedDifficultyId = diffId
    root.preferencesChanged(root.playerName, diffId, root.selectedSkinId)
    if (_engine && _engine.mode === "menu") {
      _engine.startAttractMode({ difficultyId: diffId })
      _latestState = _engine.getState()
      syncHudFromState(_latestState)
    }
  }

  function selectSkin(skinId) {
    if (root.selectedSkinId === skinId) return
    root.selectedSkinId = skinId
    root.preferencesChanged(root.playerName, root.selectedDifficultyId, skinId)
  }

  function computeSteeringAngle() {
    if (useKeyboardSteer) {
      var kx = (keyRight ? 1 : 0) - (keyLeft ? 1 : 0)
      var ky = (keyDown ? 1 : 0) - (keyUp ? 1 : 0)
      if (kx !== 0 || ky !== 0) {
        pointerAngle = Math.atan2(ky, kx)
      }
    }
    return pointerAngle
  }

  function stepFrame(dt) {
    if (!_engine || !_renderer) return

    if (_engine.mode === "playing") {
      _engine.setPlayerInput({
        targetAngle: computeSteeringAngle(),
        boosting: mouseBoosting || keyBoost
      })
    }

    var state = _engine.step(dt)
    _latestState = state

    // Check player death event for best score recording
    if (state.events && state.events.length > 0) {
      for (var i = 0; i < state.events.length; i++) {
        var ev = state.events[i]
        if (ev && ev.type === "playerDied" && ev.summary) {
          var peak = Math.max(ev.summary.score || 0, ev.summary.peakScore || 0)
          var diffId = ev.summary.difficultyId || root.selectedDifficultyId
          var prevBest = (root.bestScores && root.bestScores[diffId]) || 0
          root.isNewBest = peak > prevBest
          if (root.isNewBest) {
            root.bestScoreRecorded(diffId, peak)
          }
          syncHudFromState(state)
        }
      }
    }

    // Keep HUD and radar work independent of the monitor refresh rate.
    _hudElapsed += dt
    if (_hudElapsed >= 1 / 8 || state.mode !== root.mode) {
      _hudElapsed %= 1 / 8
      syncHudFromState(state)
    }

    _minimapElapsed += dt
    if (_minimapElapsed >= 1 / 16 && state.mode === "playing") {
      _minimapElapsed %= 1 / 16
      minimapCanvas.requestPaint()
    }
  }

  function syncHudFromState(state) {
    if (!state) return
    root.mode = state.mode || "menu"

    if (state.player) {
      root.hudScore = Math.floor(state.player.score || state.player.mass || 0)
      root.hudKills = state.player.kills || 0
      root.hudBoosting = Boolean(state.player.boosting)
      var mass = state.player.mass || 0
      root.hudCanBoost = mass > Config.MIN_BOOST_MASS
      root.hudBoostRatio = Math.max(0, Math.min(1, (mass - Config.MIN_BOOST_MASS) / 60))
    }

    var lb = state.leaderboard || []
    root.hudTotalSnakes = lb.length
    var rank = lb.length
    for (var i = 0; i < lb.length; i++) {
      if (lb[i].isPlayer) {
        rank = lb[i].rank
        break
      }
    }
    root.hudRank = Math.max(1, rank)

    // Update leaderboard ListModel in-place (avoids Repeater delegate churn!)
    var topN = Math.min(5, lb.length)
    for (var r = 0; r < topN; r++) {
      var row = lb[r]
      var entry = {
        rank: row.rank || (r + 1),
        name: String(row.name || ""),
        score: Math.floor(row.score || 0),
        isPlayer: Boolean(row.isPlayer)
      }
      if (r < leaderboardModel.count) {
        leaderboardModel.set(r, entry)
      } else {
        leaderboardModel.append(entry)
      }
    }
    while (leaderboardModel.count > topN) {
      leaderboardModel.remove(leaderboardModel.count - 1)
    }

    // Update kill feed ListModel in-place
    var kf = state.killFeed || []
    var recent = []
    var now = state.time || 0
    for (var j = 0; j < kf.length && recent.length < 3; j++) {
      if (now - (kf[j].time || 0) < 6.0) {
        recent.push(kf[j])
      }
    }
    for (var k = 0; k < recent.length; k++) {
      var item = recent[k]
      var kfEntry = {
        reason: String(item.reason || ""),
        killerName: String(item.killerName || ""),
        victimName: String(item.victimName || ""),
        killerIsPlayer: Boolean(item.killerIsPlayer),
        victimIsPlayer: Boolean(item.victimIsPlayer)
      }
      if (k < killFeedModel.count) {
        killFeedModel.set(k, kfEntry)
      } else {
        killFeedModel.append(kfEntry)
      }
    }
    while (killFeedModel.count > recent.length) {
      killFeedModel.remove(killFeedModel.count - 1)
    }

    root.summaryData = state.summary || null
  }

  // Measure the intervals between arena frames before simulation smoothing.
  // Only publish once per second so text layout doesn't affect every frame.
  QtObject {
    id: meter
    property real start: 0
    property int frames: 0
    property real longest: 0
    property real fps: 0
    property real averageMs: 0
    property real maxMs: 0
    readonly property string readout: fps > 0
      ? strings.t("hud.performance")
          .arg(Commons.I18n.formatNumber(fps, 1))
          .arg(Commons.I18n.formatNumber(averageMs, 2))
          .arg(Commons.I18n.formatNumber(maxMs, 0))
      : "— FPS  ·  — ms"

    function reset() {
      start = 0
      fps = 0
    }

    function sample(timestamp, elapsed) {
      if (!start || elapsed < 0) {
        start = timestamp
        frames = 0
        longest = 0
        return
      }
      frames++
      longest = Math.max(longest, elapsed)
      var duration = timestamp - start
      if (duration < 1000) return
      fps = 1000 * frames / duration
      averageMs = duration / frames
      maxMs = longest
      start = timestamp
      frames = 0
      longest = 0
    }
  }

  onShowPerformanceChanged: meter.reset()
  onSelectedDifficultyIdChanged: meter.reset()
  onModeChanged: if (mode !== "paused") meter.reset()

  // --------------------------------------------------------------- keyboard

  // Handle F3 even when the lobby's name field has keyboard focus.
  Keys.onPressed: function(event) {
    if (event.key === Qt.Key_F3) {
      if (!event.isAutoRepeat) root.showPerformance = !root.showPerformance
      event.accepted = true
    }
  }

  // Always-visible dedicated key catcher so Wayland focus never lands on a hidden TextInput.
  Item {
    id: keyCatcher
    anchors.fill: parent
    focus: true
    Keys.priority: Keys.BeforeItem

    onActiveFocusChanged: {
      if (!activeFocus) root.resetInputs()
    }

    Keys.onPressed: function(event) {
      if (event.key === Qt.Key_Up || event.key === Qt.Key_W) {
        root.keyUp = true; root.useKeyboardSteer = true; event.accepted = true; return
      }
      if (event.key === Qt.Key_Down || event.key === Qt.Key_S) {
        root.keyDown = true; root.useKeyboardSteer = true; event.accepted = true; return
      }
      if (event.key === Qt.Key_Left || event.key === Qt.Key_A) {
        root.keyLeft = true; root.useKeyboardSteer = true; event.accepted = true; return
      }
      if (event.key === Qt.Key_Right || event.key === Qt.Key_D) {
        root.keyRight = true; root.useKeyboardSteer = true; event.accepted = true; return
      }
      if (event.key === Qt.Key_Shift) {
        root.keyBoost = true; event.accepted = true; return
      }
      if (event.key === Qt.Key_Space && root.mode === "playing") {
        root.keyBoost = true; event.accepted = true; return
      }

      if (event.isAutoRepeat) {
        event.accepted = true
        return
      }

      if (event.key === Qt.Key_Escape) {
        if (root.mode === "playing") {
          root.togglePause()
        } else {
          root.closeRequested()
        }
        event.accepted = true
        return
      }

      if (event.key === Qt.Key_P) {
        if (root.mode === "playing" || root.mode === "paused") {
          root.togglePause()
          event.accepted = true
          return
        }
      }

      if (root.mode === "menu" || root.mode === "gameover") {
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
          root.startRun()
          event.accepted = true
          return
        }
      }

      if (root.mode === "paused") {
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
          root.resumeRun()
          event.accepted = true
          return
        }
      }
    }

    Keys.onReleased: function(event) {
      if (event.isAutoRepeat) return
      if (event.key === Qt.Key_Up || event.key === Qt.Key_W) {
        root.keyUp = false; event.accepted = true
      } else if (event.key === Qt.Key_Down || event.key === Qt.Key_S) {
        root.keyDown = false; event.accepted = true
      } else if (event.key === Qt.Key_Left || event.key === Qt.Key_A) {
        root.keyLeft = false; event.accepted = true
      } else if (event.key === Qt.Key_Right || event.key === Qt.Key_D) {
        root.keyRight = false; event.accepted = true
      } else if (event.key === Qt.Key_Space || event.key === Qt.Key_Shift) {
        root.keyBoost = false; event.accepted = true
      }
    }
  }

  // GPU-composited themed arena backdrop (avoids software full-screen gradient every frame)
  Rectangle {
    anchors.fill: parent
    gradient: Gradient {
      GradientStop {
        position: 0.0
        color: root.isDark
          ? Qt.tint(root.colBackground, root.rgba(root.colAccent, 0.06))
          : Qt.lighter(root.colBackground, 1.03)
      }
      GradientStop {
        position: 1.0
        color: root.isDark
          ? Qt.darker(root.colBackground, 1.25)
          : Qt.darker(root.colBackground, 1.05)
      }
    }
  }

  // ------------------------------------------------------------- main canvas

  Canvas {
    id: arenaCanvas
    anchors.fill: parent
    renderTarget: Canvas.Image
    renderStrategy: Canvas.Threaded

    // FrameAnimation can run on a different clock from the game window when
    // the shell has multiple surfaces. Simulate and draw once per canvas frame.
    readonly property bool animating: available && visible && root.autoRun && root.mode !== "paused" && !!root._engine
    property int pendingFrame: -1
    property real lastTimestamp: 0
    property real stepSeconds: 0

    onAnimatingChanged: {
      if (animating) {
        meter.reset()
        lastTimestamp = 0
        stepSeconds = 1 / (root.Screen.refreshRate || 60)
        pendingFrame = requestAnimationFrame(drawFrame)
      } else if (pendingFrame !== -1) {
        cancelRequestAnimationFrame(pendingFrame)
        pendingFrame = -1
      }
    }

    function drawFrame(timestamp) {
      pendingFrame = -1
      if (!animating) return
      var elapsed = timestamp - lastTimestamp
      if (root.showPerformance) meter.sample(timestamp, elapsed)
      if (lastTimestamp && elapsed > 0) {
        stepSeconds += (Math.min(elapsed, 50) / 1000 - stepSeconds) * 0.25
      }
      lastTimestamp = timestamp
      root.stepFrame(stepSeconds)
      drawArena()
      if (animating) pendingFrame = requestAnimationFrame(drawFrame)
    }

    // Non-animated repaints (resize, paused theme change) only draw.
    onPaint: drawArena()
    function drawArena() {
      var ctx = getContext("2d")
      if (!ctx || !root._renderer || !root._latestState) return
      root._renderer.render(ctx, width, height, root._latestState, root.arenaTheme)
    }
  }

  // Pointer steering + click boost over the playfield
  MouseArea {
    id: steerArea
    anchors.fill: parent
    enabled: root.mode === "playing"
    hoverEnabled: true
    acceptedButtons: Qt.LeftButton | Qt.RightButton
    cursorShape: Qt.CrossCursor

    function updateAngle(mx, my, force) {
      if (!force && root.useKeyboardSteer && root._lastMouseX >= 0) {
        var mdx = mx - root._lastMouseX
        var mdy = my - root._lastMouseY
        if (mdx * mdx + mdy * mdy < 64) return
      }
      root._lastMouseX = mx
      root._lastMouseY = my
      var dx = mx - width * 0.5
      var dy = my - height * 0.5
      if (dx * dx + dy * dy > 16) {
        root.pointerAngle = Math.atan2(dy, dx)
        root.useKeyboardSteer = false
      }
    }

    onPositionChanged: function(mouse) {
      updateAngle(mouse.x, mouse.y, false)
    }

    onPressed: function(mouse) {
      root.focusArena()
      updateAngle(mouse.x, mouse.y, true)
      root.mouseBoosting = true
    }

    onReleased: {
      root.mouseBoosting = false
    }

    onCanceled: {
      root.mouseBoosting = false
    }
  }

  // ---------------------------------------------------------------- live HUD

  Item {
    id: hudLayer
    anchors.fill: parent
    visible: root.mode === "playing" || root.mode === "paused"

    // Top-left stats + boost meter
    Rectangle {
      id: statsCard
      anchors.top: parent.top
      anchors.left: parent.left
      anchors.margins: Style.space(14)
      width: statsCol.implicitWidth + Style.space(24)
      height: statsCol.implicitHeight + Style.space(18)
      radius: Math.max(8, Style.cornerRadius)
      color: root.rgba(root.colSurface, 0.84)
      border.width: 1
      border.color: root.rgba(root.colAccent, 0.35)

      Column {
        id: statsCol
        anchors.centerIn: parent
        spacing: Style.space(8)

        Row {
          spacing: Style.space(16)

          Column {
            spacing: 2
            Text {
              textFormat: Text.PlainText
              text: strings.t("hud.score")
              color: root.colSubtext
              font.family: root.fontFamily
              font.pixelSize: 10
              font.bold: true
            }
            Text {
              textFormat: Text.PlainText
              text: Commons.I18n.formatNumber(root.hudScore)
              color: root.colAccent
              font.family: root.fontFamily
              font.pixelSize: 16
              font.bold: true
            }
          }

          Column {
            spacing: 2
            Text {
              textFormat: Text.PlainText
              text: strings.t("hud.rank")
              color: root.colSubtext
              font.family: root.fontFamily
              font.pixelSize: 10
              font.bold: true
            }
            Text {
              textFormat: Text.PlainText
              text: "#" + Commons.I18n.formatNumber(root.hudRank) + "/" + Commons.I18n.formatNumber(root.hudTotalSnakes)
              color: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 16
              font.bold: true
            }
          }

          Column {
            spacing: 2
            Text {
              textFormat: Text.PlainText
              text: strings.t("hud.kills")
              color: root.colSubtext
              font.family: root.fontFamily
              font.pixelSize: 10
              font.bold: true
            }
            Text {
              textFormat: Text.PlainText
              text: Commons.I18n.formatNumber(root.hudKills)
              color: root.colWarning
              font.family: root.fontFamily
              font.pixelSize: 16
              font.bold: true
            }
          }

          Column {
            spacing: 2
            Text {
              textFormat: Text.PlainText
              text: strings.t("hud.best")
              color: root.colSubtext
              font.family: root.fontFamily
              font.pixelSize: 10
              font.bold: true
            }
            Text {
              textFormat: Text.PlainText
              text: Commons.I18n.formatNumber(Math.max(root.hudScore, root.currentBest()))
              color: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 16
              font.bold: true
            }
          }
        }

        // Boost status bar
        Row {
          spacing: Style.space(8)
          Text {
            textFormat: Text.PlainText
            text: root.hudBoosting
              ? strings.t("hud.boosting")
              : (root.hudCanBoost ? strings.t("hud.boostReady") : strings.t("hud.boostLow"))
            color: root.hudBoosting ? root.colWarning : (root.hudCanBoost ? root.colAccent : root.colMuted)
            font.family: root.fontFamily
            font.pixelSize: 10
            font.bold: true
            anchors.verticalCenter: parent.verticalCenter
          }
          Rectangle {
            width: Style.space(100)
            height: 6
            radius: 3
            color: root.rgba(root.colForeground, 0.14)
            anchors.verticalCenter: parent.verticalCenter

            Rectangle {
              width: Math.round(parent.width * root.hudBoostRatio)
              height: parent.height
              radius: 3
              color: root.hudBoosting ? root.colWarning : (root.hudCanBoost ? root.colAccent : root.colMuted)
            }
          }
        }
      }
    }

    Rectangle {
      visible: root.showPerformance
      anchors.top: statsCard.bottom
      anchors.topMargin: Style.space(6)
      anchors.left: statsCard.left
      anchors.right: statsCard.right
      height: performanceText.implicitHeight + Style.space(12)
      radius: Math.max(6, Style.cornerRadius)
      color: root.rgba(root.colSurface, 0.88)
      border.width: 1
      border.color: root.rgba(root.colAccent, 0.35)

      Text {
        id: performanceText
        anchors.centerIn: parent
        width: parent.width - Style.space(16)
        horizontalAlignment: Text.AlignHCenter
        fontSizeMode: Text.HorizontalFit
        minimumPixelSize: 8
        textFormat: Text.PlainText
        text: meter.readout
        font.family: root.fontFamily
        font.pixelSize: 11
        font.bold: true
        color: root.colForeground
      }
    }

    // Top-right leaderboard + quick pause/close controls
    Column {
      anchors.top: parent.top
      anchors.right: parent.right
      anchors.margins: Style.space(14)
      spacing: Style.space(8)

      Row {
        anchors.right: parent.right
        spacing: Style.space(6)

        Rectangle {
          width: pauseLabel.implicitWidth + Style.space(18)
          height: Style.space(28)
          radius: Math.max(6, Style.cornerRadius)
          color: pauseMouse.containsMouse ? root.rgba(root.colAccent, 0.22) : root.rgba(root.colSurface, 0.84)
          border.width: 1
          border.color: root.rgba(root.colForeground, 0.22)

          Text {
            id: pauseLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: strings.t("hud.pause") + " (P)"
            color: root.colForeground
            font.family: root.fontFamily
            font.pixelSize: 11
            font.bold: true
          }

          MouseArea {
            id: pauseMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.togglePause()
          }
        }

        Rectangle {
          width: closeLabel.implicitWidth + Style.space(18)
          height: Style.space(28)
          radius: Math.max(6, Style.cornerRadius)
          color: closeMouse.containsMouse ? root.rgba(root.colUrgent, 0.28) : root.rgba(root.colSurface, 0.84)
          border.width: 1
          border.color: root.rgba(root.colForeground, 0.22)

          Text {
            id: closeLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: "✕"
            color: root.colForeground
            font.family: root.fontFamily
            font.pixelSize: 12
            font.bold: true
          }

          MouseArea {
            id: closeMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.closeRequested()
          }
        }
      }

      Rectangle {
        width: Style.space(196)
        height: lbCol.implicitHeight + Style.space(18)
        radius: Math.max(8, Style.cornerRadius)
        color: root.rgba(root.colSurface, 0.82)
        border.width: 1
        border.color: root.rgba(root.colForeground, 0.16)

        Column {
          id: lbCol
          anchors.fill: parent
          anchors.margins: Style.space(10)
          spacing: Style.space(4)

          Text {
            textFormat: Text.PlainText
            text: strings.t("hud.leaderboard")
            color: root.colSubtext
            font.family: root.fontFamily
            font.pixelSize: 10
            font.bold: true
          }

          Repeater {
            model: leaderboardModel

            RowLayout {
              width: lbCol.width
              spacing: Style.space(6)

              Text {
                textFormat: Text.PlainText
                text: model.rank === 1 ? "♛" : ("#" + model.rank)
                color: model.rank === 1 ? root.colWarning : (model.isPlayer ? root.colAccent : root.colSubtext)
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: true
                Layout.preferredWidth: 22
              }

              Text {
                textFormat: Text.PlainText
                text: model.name
                elide: Text.ElideRight
                color: model.isPlayer ? root.colAccent : root.colForeground
                font.family: root.fontFamily
                font.pixelSize: 12
                font.bold: model.isPlayer
                Layout.fillWidth: true
              }

              Text {
                textFormat: Text.PlainText
                text: Commons.I18n.formatNumber(model.score)
                color: model.isPlayer ? root.colAccent : root.colSubtext
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: model.isPlayer
              }
            }
          }
        }
      }
    }

    // Bottom-left kill feed
    Column {
      anchors.bottom: parent.bottom
      anchors.left: parent.left
      anchors.margins: Style.space(14)
      spacing: Style.space(5)

      Repeater {
        model: killFeedModel

        Rectangle {
          width: kfText.implicitWidth + Style.space(16)
          height: kfText.implicitHeight + Style.space(8)
          radius: 6
          color: root.rgba(root.colSurface, 0.78)
          border.width: 1
          border.color: (model.killerIsPlayer || model.victimIsPlayer)
            ? root.rgba(root.colAccent, 0.5)
            : root.rgba(root.colForeground, 0.14)

          Text {
            id: kfText
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: model.reason === "boundary"
              ? strings.t("hud.boundaryDeath").arg(model.victimName)
              : strings.t("hud.killedBy").arg(model.killerName).arg(model.victimName)
            color: model.killerIsPlayer ? root.colAccent : (model.victimIsPlayer ? root.colUrgent : root.colForeground)
            font.family: root.fontFamily
            font.pixelSize: 11
          }
        }
      }
    }

    // Bottom-right circular radar minimap
    Canvas {
      id: minimapCanvas
      anchors.bottom: parent.bottom
      anchors.right: parent.right
      anchors.margins: Style.space(14)
      width: Style.space(132)
      height: Style.space(132)
      renderTarget: Canvas.Image
      renderStrategy: Canvas.Immediate

      onPaint: {
        var ctx = getContext("2d")
        if (!ctx || !root._renderer || !root._latestState) return
        root._renderer.renderMinimap(ctx, width, root._latestState, root.arenaTheme)
      }
    }
  }

  // ----------------------------------------------------------- lobby overlay

  Rectangle {
    id: lobbyBackdrop
    anchors.fill: parent
    visible: root.mode === "menu"
    color: root.rgba(root.colBackground, 0.42)

    // Top-right close button on lobby
    Rectangle {
      anchors.top: parent.top
      anchors.right: parent.right
      anchors.margins: Style.space(14)
      width: Style.space(30)
      height: Style.space(30)
      radius: Math.max(6, Style.cornerRadius)
      color: lobbyCloseMouse.containsMouse ? root.rgba(root.colUrgent, 0.28) : root.rgba(root.colSurface, 0.86)
      border.width: 1
      border.color: root.rgba(root.colForeground, 0.2)

      Text {
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: "✕"
        color: root.colForeground
        font.family: root.fontFamily
        font.pixelSize: 13
        font.bold: true
      }

      MouseArea {
        id: lobbyCloseMouse
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.closeRequested()
      }
    }

    Rectangle {
      id: lobbyCard
      anchors.centerIn: parent
      width: Math.min(parent.width - Style.space(36), Style.space(470))
      height: lobbyCol.implicitHeight + Style.space(36)
      radius: Math.max(10, Style.cornerRadius)
      color: root.rgba(root.colSurface, 0.94)
      border.width: 1
      border.color: root.rgba(root.colAccent, 0.45)

      Column {
        id: lobbyCol
        anchors.fill: parent
        anchors.margins: Style.space(20)
        spacing: Style.space(14)

        // Header
        Column {
          width: parent.width
          spacing: Style.space(4)

          Text {
            anchors.horizontalCenter: parent.horizontalCenter
            textFormat: Text.PlainText
            text: strings.t("title")
            color: root.colAccent
            font.family: root.fontFamily
            font.pixelSize: 24
            font.bold: true
            font.letterSpacing: 2.0
          }

          Text {
            anchors.horizontalCenter: parent.horizontalCenter
            width: parent.width
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.WordWrap
            textFormat: Text.PlainText
            text: strings.t("subtitle")
            color: root.colSubtext
            font.family: root.fontFamily
            font.pixelSize: 12
          }
        }

        // Pilot name field
        Column {
          width: parent.width
          spacing: Style.space(5)

          RowLayout {
            width: parent.width
            Text {
              textFormat: Text.PlainText
              text: strings.t("lobby.playerName")
              color: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 12
              font.bold: true
              Layout.fillWidth: true
            }
            Text {
              textFormat: Text.PlainText
              text: strings.t("lobby.best")
                .arg(strings.t("difficulty." + root.selectedDifficultyId))
                .arg(Commons.I18n.formatNumber(root.currentBest()))
              color: root.colWarning
              font.family: root.fontFamily
              font.pixelSize: 11
              font.bold: true
            }
          }

          Rectangle {
            width: parent.width
            height: Style.space(34)
            radius: Math.max(6, Style.cornerRadius)
            color: root.rgba(root.colBackground, 0.85)
            border.width: nameField.activeFocus ? 2 : 1
            border.color: nameField.activeFocus ? root.colAccent : root.rgba(root.colForeground, 0.24)

            TextInput {
              id: nameField
              anchors.fill: parent
              anchors.leftMargin: Style.space(10)
              anchors.rightMargin: Style.space(10)
              verticalAlignment: TextInput.AlignVCenter
              text: root.playerName
              maximumLength: 18
              color: root.colForeground
              selectionColor: root.rgba(root.colAccent, 0.35)
              selectedTextColor: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 13
              clip: true

              Keys.onReturnPressed: root.startRun()
              Keys.onEnterPressed: root.startRun()
              Keys.onEscapePressed: root.focusArena()
            }
          }
        }

        // Difficulty selector
        Column {
          width: parent.width
          spacing: Style.space(6)

          RowLayout {
            width: parent.width

            Text {
              Layout.fillWidth: true
              textFormat: Text.PlainText
              text: strings.t("lobby.difficulty")
              color: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 12
              font.bold: true
            }

            MouseArea {
              id: meterMouse
              implicitWidth: toggleRow.implicitWidth
              implicitHeight: toggleRow.implicitHeight + Style.space(4)
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.showPerformance = !root.showPerformance

              Row {
                id: toggleRow
                anchors.centerIn: parent
                spacing: Style.space(6)

                Text {
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: root.showPerformance ? meter.readout : strings.t("lobby.performance")
                  color: root.showPerformance || meterMouse.containsMouse ? root.colAccent : root.colSubtext
                  font.family: root.fontFamily
                  font.pixelSize: 11
                }

                Rectangle {
                  width: Style.space(26)
                  height: Style.space(14)
                  radius: height / 2
                  color: root.showPerformance ? root.colAccent : root.rgba(root.colForeground, 0.26)

                  Rectangle {
                    x: root.showPerformance ? parent.width - width - 2 : 2
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.height - 4
                    height: width
                    radius: width / 2
                    color: root.showPerformance ? root.contrastOn(root.colAccent) : root.colForeground
                  }
                }
              }
            }
          }

          Row {
            width: parent.width
            spacing: Style.space(8)

            Repeater {
              model: root.difficultiesList

              Rectangle {
                property bool chosen: root.selectedDifficultyId === modelData.id
                width: Math.floor((lobbyCol.width - Style.space(16)) / 3)
                height: Style.space(34)
                radius: Math.max(6, Style.cornerRadius)
                color: chosen
                  ? root.rgba(root.colAccent, 0.22)
                  : (diffMouse.containsMouse ? root.rgba(root.colForeground, 0.1) : root.rgba(root.colBackground, 0.7))
                border.width: chosen ? 1.5 : 1
                border.color: chosen ? root.colAccent : root.rgba(root.colForeground, 0.18)

                Text {
                  anchors.centerIn: parent
                  textFormat: Text.PlainText
                  text: strings.t(modelData.labelKey)
                  color: chosen ? root.colAccent : root.colForeground
                  font.family: root.fontFamily
                  font.pixelSize: 12
                  font.bold: chosen
                }

                MouseArea {
                  id: diffMouse
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: root.selectDifficulty(modelData.id)
                }
              }
            }
          }

          Text {
            textFormat: Text.PlainText
            text: strings.t("difficulty." + root.selectedDifficultyId + "Desc")
            color: root.colSubtext
            font.family: root.fontFamily
            font.pixelSize: 11
          }
        }

        // Skin swatches
        Column {
          width: parent.width
          spacing: Style.space(6)

          Text {
            textFormat: Text.PlainText
            text: strings.t("lobby.skin")
            color: root.colForeground
            font.family: root.fontFamily
            font.pixelSize: 12
            font.bold: true
          }

          Flow {
            width: parent.width
            spacing: Style.space(7)

            Repeater {
              model: root.skinsList

              Rectangle {
                property bool chosen: root.selectedSkinId === modelData.id
                width: skinRow.implicitWidth + Style.space(14)
                height: Style.space(26)
                radius: 13
                color: chosen
                  ? root.rgba(root.colAccent, 0.2)
                  : (skinMouse.containsMouse ? root.rgba(root.colForeground, 0.1) : root.rgba(root.colBackground, 0.7))
                border.width: chosen ? 1.5 : 1
                border.color: chosen ? root.colAccent : root.rgba(root.colForeground, 0.18)

                Row {
                  id: skinRow
                  anchors.centerIn: parent
                  spacing: Style.space(5)

                  Row {
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: -3
                    Rectangle {
                      width: 10; height: 10; radius: 5
                      color: root.skinPreviewColor(modelData, 0)
                      border.width: 1
                      border.color: root.rgba(root.colBackground, 0.6)
                    }
                    Rectangle {
                      width: 10; height: 10; radius: 5
                      color: root.skinPreviewColor(modelData, 1)
                      border.width: 1
                      border.color: root.rgba(root.colBackground, 0.6)
                    }
                  }

                  Text {
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: modelData.id === "theme-match" ? strings.t("skin.themeMatch") : modelData.name
                    color: chosen ? root.colAccent : root.colForeground
                    font.family: root.fontFamily
                    font.pixelSize: 11
                    font.bold: chosen
                  }
                }

                MouseArea {
                  id: skinMouse
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: root.selectSkin(modelData.id)
                }
              }
            }
          }
        }

        // Play button
        Rectangle {
          width: parent.width
          height: Style.space(42)
          radius: Math.max(8, Style.cornerRadius)
          color: playMouse.pressed
            ? root.rgba(root.colAccent, 0.8)
            : (playMouse.containsMouse ? root.rgba(root.colAccent, 0.92) : root.colAccent)
          scale: playMouse.pressed ? 0.985 : 1.0
          Behavior on scale { NumberAnimation { duration: Style.duration(100); easing.type: Easing.OutCubic } }

          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: strings.t("lobby.play")
            color: root.contrastOn(root.colAccent)
            font.family: root.fontFamily
            font.pixelSize: 15
            font.bold: true
            font.letterSpacing: 1.5
          }

          MouseArea {
            id: playMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.startRun()
          }
        }

        // Controls hint
        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          wrapMode: Text.WordWrap
          textFormat: Text.PlainText
          text: strings.t("lobby.controls")
          color: root.colSubtext
          font.family: root.fontFamily
          font.pixelSize: 11
        }
      }
    }
  }

  // ----------------------------------------------------------- pause overlay

  Rectangle {
    anchors.fill: parent
    visible: root.mode === "paused"
    color: root.rgba(root.colBackground, 0.56)

    Rectangle {
      anchors.centerIn: parent
      width: Style.space(300)
      height: pauseCol.implicitHeight + Style.space(36)
      radius: Math.max(10, Style.cornerRadius)
      color: root.rgba(root.colSurface, 0.96)
      border.width: 1
      border.color: root.rgba(root.colAccent, 0.45)

      Column {
        id: pauseCol
        anchors.fill: parent
        anchors.margins: Style.space(20)
        spacing: Style.space(10)

        Text {
          anchors.horizontalCenter: parent.horizontalCenter
          textFormat: Text.PlainText
          text: strings.t("pause.title")
          color: root.colAccent
          font.family: root.fontFamily
          font.pixelSize: 20
          font.bold: true
          font.letterSpacing: 1.5
        }

        Text {
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          wrapMode: Text.WordWrap
          textFormat: Text.PlainText
          text: strings.t("pause.subtitle")
          color: root.colMuted
          font.family: root.fontFamily
          font.pixelSize: 11
        }

        Item { width: 1; height: 4 }

        // Resume
        Rectangle {
          width: parent.width
          height: Style.space(36)
          radius: Math.max(6, Style.cornerRadius)
          color: resumeMouse.containsMouse ? root.rgba(root.colAccent, 0.9) : root.colAccent

          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: strings.t("pause.resume")
            color: root.contrastOn(root.colAccent)
            font.family: root.fontFamily
            font.pixelSize: 13
            font.bold: true
          }

          MouseArea {
            id: resumeMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.resumeRun()
          }
        }

        // Restart
        Rectangle {
          width: parent.width
          height: Style.space(34)
          radius: Math.max(6, Style.cornerRadius)
          color: restartMouse.containsMouse ? root.rgba(root.colForeground, 0.14) : root.rgba(root.colBackground, 0.75)
          border.width: 1
          border.color: root.rgba(root.colForeground, 0.2)

          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: strings.t("pause.restart")
            color: root.colForeground
            font.family: root.fontFamily
            font.pixelSize: 12
            font.bold: true
          }

          MouseArea {
            id: restartMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.startRun()
          }
        }

        // Lobby + Close row
        Row {
          width: parent.width
          spacing: Style.space(8)

          Rectangle {
            width: Math.floor((pauseCol.width - Style.space(8)) / 2)
            height: Style.space(32)
            radius: Math.max(6, Style.cornerRadius)
            color: pLobbyMouse.containsMouse ? root.rgba(root.colForeground, 0.14) : root.rgba(root.colBackground, 0.75)
            border.width: 1
            border.color: root.rgba(root.colForeground, 0.2)

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: strings.t("pause.lobby")
              color: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 12
            }

            MouseArea {
              id: pLobbyMouse
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.goToLobby()
            }
          }

          Rectangle {
            width: Math.floor((pauseCol.width - Style.space(8)) / 2)
            height: Style.space(32)
            radius: Math.max(6, Style.cornerRadius)
            color: pCloseMouse.containsMouse ? root.rgba(root.colUrgent, 0.25) : root.rgba(root.colBackground, 0.75)
            border.width: 1
            border.color: root.rgba(root.colUrgent, 0.35)

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: strings.t("pause.close")
              color: root.colUrgent
              font.family: root.fontFamily
              font.pixelSize: 12
            }

            MouseArea {
              id: pCloseMouse
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.closeRequested()
            }
          }
        }
      }
    }
  }

  // ------------------------------------------------------- game over overlay

  Rectangle {
    anchors.fill: parent
    visible: root.mode === "gameover"
    color: root.rgba(root.colBackground, 0.56)

    Rectangle {
      anchors.centerIn: parent
      width: Style.space(360)
      height: overCol.implicitHeight + Style.space(36)
      radius: Math.max(10, Style.cornerRadius)
      color: root.rgba(root.colSurface, 0.96)
      border.width: 1
      border.color: root.rgba(root.colUrgent, 0.5)

      Column {
        id: overCol
        anchors.fill: parent
        anchors.margins: Style.space(20)
        spacing: Style.space(12)

        Text {
          anchors.horizontalCenter: parent.horizontalCenter
          textFormat: Text.PlainText
          text: strings.t("gameover.title")
          color: root.colUrgent
          font.family: root.fontFamily
          font.pixelSize: 22
          font.bold: true
          font.letterSpacing: 1.5
        }

        Rectangle {
          anchors.horizontalCenter: parent.horizontalCenter
          visible: root.isNewBest
          width: nbText.implicitWidth + Style.space(16)
          height: Style.space(22)
          radius: 11
          color: root.rgba(root.colWarning, 0.2)
          border.width: 1
          border.color: root.colWarning

          Text {
            id: nbText
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: strings.t("gameover.newBest")
            color: root.colWarning
            font.family: root.fontFamily
            font.pixelSize: 10
            font.bold: true
          }
        }

        Text {
          anchors.horizontalCenter: parent.horizontalCenter
          textFormat: Text.PlainText
          text: root.summaryData && root.summaryData.reason === "boundary"
            ? strings.t("gameover.boundary")
            : strings.t("gameover.eliminatedBy").arg(String((root.summaryData && root.summaryData.eliminatedBy) || "Bot"))
          color: root.colMuted
          font.family: root.fontFamily
          font.pixelSize: 12
        }

        GridLayout {
          width: parent.width
          columns: 2
          columnSpacing: Style.space(10)
          rowSpacing: Style.space(8)

          Repeater {
            model: [
              {
                label: strings.t("gameover.finalScore"),
                value: Commons.I18n.formatNumber((root.summaryData && root.summaryData.score) || 0),
                tint: root.colAccent
              },
              {
                label: strings.t("gameover.peakScore"),
                value: Commons.I18n.formatNumber((root.summaryData && root.summaryData.peakScore) || 0),
                tint: root.colForeground
              },
              {
                label: strings.t("gameover.bestRank"),
                value: "#" + Commons.I18n.formatNumber((root.summaryData && root.summaryData.bestRank) || 1),
                tint: root.colWarning
              },
              {
                label: strings.t("gameover.kills"),
                value: Commons.I18n.formatNumber((root.summaryData && root.summaryData.kills) || 0),
                tint: root.colForeground
              }
            ]

            Rectangle {
              Layout.fillWidth: true
              height: Style.space(48)
              radius: Math.max(6, Style.cornerRadius)
              color: root.rgba(root.colBackground, 0.72)
              border.width: 1
              border.color: root.rgba(root.colForeground, 0.14)

              Column {
                anchors.centerIn: parent
                spacing: 2

                Text {
                  anchors.horizontalCenter: parent.horizontalCenter
                  textFormat: Text.PlainText
                  text: modelData.label
                  color: root.colMuted
                  font.family: root.fontFamily
                  font.pixelSize: 10
                }

                Text {
                  anchors.horizontalCenter: parent.horizontalCenter
                  textFormat: Text.PlainText
                  text: modelData.value
                  color: modelData.tint
                  font.family: root.fontFamily
                  font.pixelSize: 16
                  font.bold: true
                }
              }
            }
          }
        }

        Text {
          anchors.horizontalCenter: parent.horizontalCenter
          textFormat: Text.PlainText
          text: strings.t("gameover.time") + ": " + root.formatDuration(root.summaryData && root.summaryData.survivalTime)
          color: root.colMuted
          font.family: root.fontFamily
          font.pixelSize: 11
        }

        Row {
          width: parent.width
          spacing: Style.space(8)

          Rectangle {
            width: Math.floor((overCol.width - Style.space(8)) * 0.62)
            height: Style.space(38)
            radius: Math.max(6, Style.cornerRadius)
            color: againMouse.containsMouse ? root.rgba(root.colAccent, 0.9) : root.colAccent

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: strings.t("gameover.playAgain")
              color: root.contrastOn(root.colAccent)
              font.family: root.fontFamily
              font.pixelSize: 13
              font.bold: true
            }

            MouseArea {
              id: againMouse
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.startRun()
            }
          }

          Rectangle {
            width: Math.floor((overCol.width - Style.space(8)) * 0.38)
            height: Style.space(38)
            radius: Math.max(6, Style.cornerRadius)
            color: oLobbyMouse.containsMouse ? root.rgba(root.colForeground, 0.14) : root.rgba(root.colBackground, 0.75)
            border.width: 1
            border.color: root.rgba(root.colForeground, 0.2)

            Text {
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: strings.t("gameover.lobby")
              color: root.colForeground
              font.family: root.fontFamily
              font.pixelSize: 13
            }

            MouseArea {
              id: oLobbyMouse
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.goToLobby()
            }
          }
        }
      }
    }
  }
}
