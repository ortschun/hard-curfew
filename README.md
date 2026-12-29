# HARD CURFEW

> **22:00. Streets close. Mechs open.**
>
> **Play now in any desktop browser:** [https://hard-curfew.pages.dev](https://hard-curfew.pages.dev)

![HARD CURFEW Title Screen](docs/screenshots/hero-title.jpg)

**HARD CURFEW** is an open-source, 3D browser mech action-strategy game built with TypeScript, Three.js, and Web Audio.

Every mech, unit, building, wet-asphalt PBR texture, explosion, and sound effect in the game runtime is generated in pure code — **0 bytes of bundled 3D models or external texture files**. Clone it, open it in a browser, and change anything.

---

## Gameplay: Breakthrough Mode

Two transforming war mechs — **Metro Tactical** (cyan) and **NULL SAINT** (crimson) — fight for control of a rain-soaked 2098 floodgate district:

1. **Capture Outposts** (including **Floodgate Square** in the center) to grow your point income.
2. **Build Escort Squads** — spawn Hovertanks (`4 PTS`), Choppers (`5 PTS`), or Dreadnoughts (`12 PTS`) down the **West**, **Center**, or **East** lane. Each team can field up to **10 active units**, with **8 aircraft max** so at least **2 slots are always reserved for Hovertanks**.
3. **Transform on the Fly** — switch between heavy **Walker** mode (strafing, full firepower) and high-speed **Hover** pursuit mode (skims flooded canals, flanks lanes).
4. **Breach Enemy HQ** — escort a single Hovertank into the enemy core (`METRO HQ` or `SAINT CORE`) to win the round.

### Modes

- **Boot Camp (60s):** Four-stage interactive tutorial covering transformation, outpost capture, stopping an enemy breach, and escorting a Hovertank to victory (keeps the center lane locked throughout and unlocks deployment at Stage 4).
- **Couch 2P Split-Screen:** Local 2-player head-to-head on one keyboard or two gamepads, with **two independent oriented radars** (Player 1 North-up, Player 2 rotated 180° South-up) and viewer-scoped tactical alerts.
- **Solo vs NULL SAINT:** Play against the AI in **Rookie** (*"One eye on you"*) or **Veteran** (*"Never blinks"*) difficulty, with identical economies and session score tracking across instant `[R]` rematches.

---

## Screenshots

| Couch 2P Split-Screen (Dual Oriented Radars) | Solo Combat vs NULL SAINT |
|---|---|
| ![Couch 2P Split-Screen](docs/screenshots/split-screen.jpg) | ![Solo Combat](docs/screenshots/solo-combat.jpg) |

| Curfew Breach Alert | Pure-Code Hero Mechs (Walker) |
|---|---|
| ![Curfew Breach Alert](docs/screenshots/breach-alert.jpg) | ![Pure-Code Hero Mechs](docs/screenshots/mechs-showcase.jpg) |

| Hover Mode & Transform | Boot Camp (4-Stage Tutorial) |
|---|---|
| ![Hover Mode & Transform](docs/screenshots/hover-showcase.jpg) | ![Boot Camp](docs/screenshots/boot-camp.jpg) |

---

## Quick Start

Requires **Node.js 18+** (and **Bun** to run `npm test`).

```bash
npm install
npm run dev
```

Open `http://localhost:5173/` in a modern WebGL-capable browser.

### Scripts

```bash
npm run dev      # Start Vite dev server
npm test         # Run engine regression suite (bun test — includes 30/30 6-route symmetry check)
npm run build    # Type-check with tsc and create production bundle in dist/
npm run preview  # Preview production build locally
```

---

## Controls

### Player 1 — Metro Tactical (Blue)

| Action | Keyboard | Gamepad (Slot 0) |
|---|---|---|
| Move / Steer | `W` `A` `S` `D` | Left Stick |
| Aim / Rotate | Mouse (Solo / Boot Camp), otherwise assisted aim | Right Stick |
| Primary Fire | `F` (plus Left Click or `Space` in Solo / Boot Camp) | `RT` / `R2` |
| Heavy / Missiles | `G` (plus Right Click in Solo / Boot Camp) | `LT` / `L2` |
| Transform (Walker / Hover) | `Left Shift` or `E` | `LB` / `L1` or `Y` / `△` |
| Spawn Tank / Chopper / Dreadnought | `1` / `2` / `3` (unlocked at Stage 4 in Boot Camp) | `X` / `A` / `B` |
| Pin Spawn Lane (auto-follows by default; tap again to unpin; center-locked in Boot Camp) | `Z` / `X` / `C` (Left / Mid / Right) | D-Pad Left / Up / Right |

### Player 2 — NULL SAINT (Red, Split-Screen)

| Action | Keyboard | Gamepad (Slot 1) |
|---|---|---|
| Move / Steer | Arrow Keys (`↑` `↓` `←` `→`, screen-relative) | Left Stick (screen-relative) |
| Aim / Rotate | Assisted aim | Right Stick (screen-relative) |
| Primary Fire | `K` or `/` or `,` or `Numpad 1` | `RT` / `R2` |
| Heavy / Missiles | `L` or `.` or `Numpad 2` | `LT` / `L2` |
| Transform (Walker / Hover) | `Right Shift` or `;` or `Numpad 0` | `LB` / `L1` or `Y` / `△` |
| Spawn Tank / Chopper / Dreadnought | `8` / `9` / `0` (or `Numpad 7` / `8` / `9`) | `X` / `A` / `B` |
| Pin Spawn Lane (auto-follows by default; tap again to unpin) | `I` / `O` / `P` (Left / Mid / Right, screen-relative) | D-Pad Left / Up / Right |

### Global Shortcuts

- `M` — Toggle Web Audio SFX mute
- `N` — Toggle procedural 2098 synthwave music (BGM)
- `Esc` — Return to Title / Mode Select (during play)
- `R` — Instant rematch after victory/defeat in Solo or Split-Screen (preserves session score tally)

---

## Pure-Code Architecture

```text
src/
  game/
    engine.ts      # Breakthrough simulation, symmetric 6-route navigation, combat, hit-stop, breach telemetry
    map.ts         # Arena geometry, canals, guard turrets, outposts, and verified symmetric lanes
    ai.ts          # NULL SAINT AI (Rookie & Veteran profiles)
    tutorial.ts    # 4-stage Boot Camp director
    input.ts       # Keyboard, mouse, and dual-gamepad input layer
    types.ts       # Shared state, events, and telemetry contracts
  visuals/
    assets.ts      # Procedural PBR canvas textures (albedo, Sobel normal, roughness, metalness)
    kit.ts         # Beveled procedural geometry kit shared across mechs, units, and city blocks
    mech-kit.ts    # Pure-code Metro Tactical & NULL SAINT Walker/Hover articulated rigs
    mech.ts        # Inverse-kinematics leg stride, hover fold animation, and hit-flash shields
    units.ts       # Distinct procedural silhouettes (wedge Hovertank, twin-ring Chopper, hammerhead Dreadnought)
    arena.ts       # Wet-asphalt planar reflection floor, canals, dimmed 2098 signage, rain
    materials.ts   # Custom puddle wetness, dark-slit building windows, and clamped exhaust glow shaders
    markers.ts     # Viewport-scoped tactical plates with collision-free HUD layout clamping
    camera.ts      # Split-screen & solo chase cameras with transform FOV punch
    vfx.ts         # Procedural muzzle flashes, tracers, explosions, and shockwaves
  audio/
    sfx.ts         # Procedural Web Audio soundtrack (120 BPM dark synthwave) + driven spatial mech SFX
  ui/
    hud.ts         # HARD CURFEW HUD, title screen, Rookie/Veteran cards, LEFT|MID|RIGHT lane bar, curfew breach overlays
    radar.ts       # Dual independent oriented tactical radars with live highlighted active deployment lane
    layout.ts      # Shared HUD bounding-box constants for overlap-free tactical labels
    glyphs.ts      # Vector faction emblems (Metro broken-ring chevron, NULL SAINT split halo)
tests/
  engine.test.ts   # 6 suites, 7 tests, 243 assertions (30/30 routes, P2 parity, AI profiles, lane follow/pin, cap/hints, Boot Camp, hit-stop)
```

---

## Originality & License

HARD CURFEW is inspired by classic late-1990s transforming-mech split-screen action-strategy games. All code, 3D geometry, procedural textures, Web Audio synthesis, faction designs, and copy in this repository are original works created for this project.

Licensed under the [MIT License](LICENSE). Third-party dependency notices live in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). See [CONTRIBUTING.md](CONTRIBUTING.md) if you want to hack on it.
