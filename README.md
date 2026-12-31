# Slither Arena for Omarchy

A fast, offline neo-arcade Slither.io arena running natively inside `omarchy-shell` as a centered desktop overlay and top-bar widget.

![Slither Arena preview](preview.png)

## Features

- **Centered overlay + bar widget:** Summon from your top bar icon or a Hyprland keybind; closing pauses the match immediately and stops rendering so idle CPU usage stays at zero.
- **Smart spatial-grid AI bots:** Three difficulty presets (**Easy**, **Medium**, **Hard**) with multi-ray hazard avoidance, loot hunting, cutoff maneuvers, and coiling behavior.
- **Live Omarchy theme integration:** The frame, HUD, arena floor, hex grid, minimap, and **Theme Match** snake skin recolor live whenever you switch Omarchy themes (dark or light), alongside 10 vibrant neon snake skins.
- **Full arcade HUD:** Live score, rank, kills, boost meter, top-5 leaderboard with king crown tracking, kill feed, circular radar minimap, and persistent per-difficulty personal bests stored in `~/.local/state/omarchy-slither/state.json`.
- **Zero external dependencies:** Pure QML and ES module JavaScript running inside `omarchy-shell`. No external packages, background daemons, network requests, or elevated privileges are required.

## Installation

Install and enable directly with the Omarchy CLI:

```bash
omarchy plugin add https://github.com/Guts444/omarchy-slither.git --enable
```

Or add without enabling right away:

```bash
omarchy plugin add https://github.com/Guts444/omarchy-slither.git
omarchy plugin enable io.github.guts444.slither --section right
```

## Usage & Controls

Click the gamepad icon (`󰊖`) in your Omarchy bar, or toggle the overlay from a terminal or Hyprland keybinding:

```bash
omarchy-shell shell toggle io.github.guts444.slither
```

Optional Hyprland keybinding in `~/.config/hypr/bindings.conf`:

```ini
bindd = SUPER SHIFT, G, Slither Arena, exec, omarchy-shell shell toggle io.github.guts444.slither
```

| Action | Controls |
| --- | --- |
| **Steer** | Mouse pointer, `WASD`, or `Arrow` keys |
| **Boost** | `Left Click`, `Right Click`, `Space`, or `Shift` (requires > 18 mass) |
| **FPS and frame time** | `F3` or the **Show FPS** switch in the lobby |
| **Pause / Resume** | `P` (or `Esc` while playing) |
| **Close overlay** | `Esc` (from lobby, pause, or game over) or click outside the arena |

The optional counter starts off and stays set across matches until the plugin reloads.
It shows arena frames per second, average frame time and the longest frame interval
in each one-second sample. It uses raw Canvas timestamps before movement smoothing.
Pausing freezes the last reading. Resuming or changing difficulty starts a fresh sample.

## Dependencies

- Omarchy with `omarchy-shell` (Quickshell / Qt 6)
- No external packages, build steps, or network access required

## Removal

```bash
omarchy plugin remove io.github.guts444.slither
```

To also remove saved personal best scores and preferences:

```bash
rm -rf ~/.local/state/omarchy-slither
```

## License

MIT — see [LICENSE](LICENSE).
