# Midway of Madness — Antique Codex & In-Game HUD Overlay

Standalone companion app and always-on-top borderless HUD overlay for **Dota 2 — Dark Carnival Act II: Midway of Madness (PvE)**.

Tracks which Antiques you've unlocked on each hero, plans the fewest runs to finish the achievement, reads your live game through Valve's official Game State Integration, and can highlight the items you need in the shop. **Windows only.** Read-only and VAC-safe: it never touches game memory or game files.

> Fan-made, non-commercial, and not affiliated with Valve. Code is MIT-licensed; Dota 2 art and data belong to Valve.

---

## Install (2 minutes)

1. Install **Node.js LTS** from <https://nodejs.org> (one time).
2. Download this repo: green **Code** button → **Download ZIP**, then extract it anywhere (or `git clone`).
3. Double-click **`Install.bat`**. It downloads Electron and starts the Dota 2 watcher.
4. Launch Dota 2. The Codex opens by itself, and closes when you quit Dota.
5. In the Codex, click **Enable Dota 2 GSI (1-Click)** once, then restart Dota 2 so live hero/inventory tracking turns on.

Your unlock progress is saved in `%APPDATA%\midway-antique-codex\` and survives updates. To update, download the new version over the old folder and run `Install.bat` again.

**Fonts (optional):** the Dark Carnival `Reaver`/`Radiance` typefaces are commercial and not included. The app uses system fonts instead; if you own them, put the `.otf` files in `assets/fonts/` (names listed in `src/renderer/styles.css`).

---

## Quick Launch (Windows)

Double-click any launcher in this folder:
- **`Start Dota 2 Watcher (Background).vbs`** — Starts the lightweight invisible `wscript.exe` watcher (`scripts/dota_watcher.vbs`); Electron does **not** run until `dota2.exe` starts, and quits completely when Dota 2 exits.
- **`Launch Midway Codex (No Console).vbs`** — Launches the standalone desktop app silently (no command prompt window).
- **`Launch Midway Codex.bat`** — Launches in Full Codex Companion mode (`1260 × 840`).
- **`Launch In-Game HUD Overlay.bat`** — Launches directly in Compact In-Game HUD Overlay mode (`420 × 700`, always-on-top).

Or from a terminal:
```powershell
npm start
# or launch directly in overlay mode:
npm run overlay
# or start the invisible watcher that opens/closes the Codex with Dota 2:
npm run watch
```

### Start & Close with Dota 2 (Auto-Launch)
Enabled by default (configurable in `⚙` Settings → **Automation & Dota 2 Lifecycle**):
- Registers a lightweight invisible `wscript.exe //B` watcher (`scripts/dota_watcher.vbs`) at Windows login — **Electron does not launch at PC startup**.
- Launches the Codex automatically only when **`dota2.exe`** starts.
- Quits the Codex and any active shop highlight overlay completely when **`dota2.exe`** exits.

---

## Live Dota 2 Detection (Game State Integration)

1. Click **`Enable Dota 2 GSI (1-Click)`** in the top bar (or open `⚙` Settings → **`✦ Install 1-Click GSI Config`**).
2. This writes Valve's official `gamestate_integration_midway_codex.cfg` into your local `game/dota/cfg/gamestate_integration/` directory (100% passive HTTP telemetry to `127.0.0.1:43821` — never reads process memory or modifies game files).
3. Start (or restart once) Dota 2 in **Borderless Window** mode:
   - **Auto-detects your picked hero** (including `_dc` Midway of Madness hero variants).
   - Shows which Antiques you still need for the selected hero and which ones can never roll for that hero.
   - **Highlights held components live** from your inventory & backpack, elevating any Antique whose prerequisite components you hold to the top with a **`✦ COMPONENTS HELD — RECIPE CAN NOW ROLL IN SHOP!`** alert.
   - **Auto-marks Antiques as Unlocked** the moment you craft them in-game.

### Browse another hero’s Antique pool

Use the hero picker to inspect another hero during a match. The tracker stays on your selection as your gold and inventory change. Only your own hero’s pool shows held components and recipe alerts based on your live inventory.

Click **↺ Back to my hero** beside the picker to return. The tracker also switches back automatically when you pick a different hero in Dota 2 or the live connection resumes.

---

## Global In-Game Hotkeys

| Hotkey | Action |
| :--- | :--- |
| **`Alt + M`** | Show / Hide the window anytime without alt-tabbing |
| **`Alt + O`** | Toggle **Compact In-Game HUD Overlay** ↔ **Full Codex Companion** |
| **`Alt + L`** | Toggle **Click-Through Ghost Lock** (mouse clicks pass straight to Dota 2) |

---

## Showcase / Conference Simulator

Click **`✦ Live Demo Sim`** in the top bar to test or demonstrate real-time GSI telemetry without Dota 2 running — step manually through Hero Pick → Partial Components → All Components Held (*Recipe Ready to Roll!*) → Crafted Auto-Unlock, or click **`▶ Auto-Play Run`**.

---

## Uninstall

Open `⚙` Settings and turn off **Start with Dota 2** (this removes the Windows login entry and stops the watcher), then delete the folder. Optionally delete `game/dota/cfg/gamestate_integration/gamestate_integration_midway_codex.cfg` from your Dota 2 install.

## Contributing

Issues and pull requests welcome. Run `node scripts/launch.js --smoke-test` before submitting. Game data lives in `src/data/codexData.js` — if a Dota patch changes the Antique pools, that file is what needs updating.
