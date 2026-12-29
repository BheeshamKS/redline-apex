# Redline Apex

Browser 3D motorcycle racing game. Three.js + TypeScript + Vite, custom arcade-sim
bike physics, Rapier used only for barrier collisions. Three laps against five AI
riders on one closed 3 km circuit.

## Play online

- Vercel: https://redline-apex.vercel.app/
- GitHub Pages: https://bheeshamks.github.io/redline-apex/

Both serve the same static `dist/` build. The build uses relative asset URLs, so
it works at a domain root and under a sub-path. Every push to `main` deploys both:
GitHub Pages through `.github/workflows/deploy.yml`, and Vercel through its Git
integration for `BheeshamKS/redline-apex`.

## Run

```bash
npm install
npm run dev       # http://127.0.0.1:5173/
npm run check     # physics self-check + race/AI self-check (Node, no browser)
npm run build     # typecheck + production build in dist/
npm run preview   # serve dist/ at http://127.0.0.1:4173/
```

## Controls

| Input | Keyboard | Gamepad | Touch |
| --- | --- | --- | --- |
| Throttle | `W` / `↑` | RT | gas button |
| Brake (front + light rear) | `S` / `↓` | LT | brake button |
| Rear brake | `Space` | A | rear brake button |
| Steer | `A` `D` / `←` `→` | left stick | left / right buttons |
| Boost | `Shift` | X | boost button |
| Camera (chase / helmet) | `C` | Y | camera button |
| Pause | `Esc` | Start | pause button |
| Restart race | `R` | — | — |
| Mute | `M` | — | mute button |
| Confirm in menus | `Enter` | A | tap |

Keyboard input is ramped: a quick tap of steer or brake gives partial input. A rider
aid (traction control) eases the throttle when the bike leans far or the rear tire
starts to spin, so holding the throttle through a corner is safe. Steering and
brakes stay manual: enter a corner too fast or brake hard while leaned and you crash.

## Features

- **Handling** (`src/game/BikeSim.ts`): separate front and rear brakes, weight
  transfer, lean-limited grip, grip loss when braking hard at high lean, 6-speed
  auto gearbox, grass slows the bike, hard barrier hits crash and respawn. All
  values live in `src/config/tuning.ts`.
- **Circuit** (`src/game/circuitTrack.ts`): one closed circuit, 3017 m, long
  straights, sweepers, two hairpins, elevation changes, 6 m half-width road,
  grass run-off, barriers 14 m from the centre line.
- **Race** (`src/game/Race.ts`): 3-lap race, 6 riders, countdown with start lamps,
  lap / best / last / race timing, live positions, finish screen with results.
- **AI** (`src/game/AiRider.ts`): follows a speed profile built from the racing
  line, brakes for corners (lean-aware), overtakes on either side, avoids riders
  ahead, has three difficulty levels: Easy (180 km/h cap, 0.48 g corners),
  Normal (208 km/h, 0.56 g) and Hard (262 km/h, 0.78 g, boost). A rider that is
  alongside holds its lane instead of cutting across. Each rider has a fixed small
  skill/power spread. No rubber-banding.
- **Handling feel** (`src/config/tuning.ts`): steering ramps in over 0.42 s and the
  bike rolls to full lean in about 0.6 s, so a key tap gives a small lean and a held
  key gives a full corner. A slide is forgiven for 1.15 s; sustained wheelspin or
  braking at full lean still lowsides.
- **Bikes and riders** (`src/scene/BikeModel.ts`): high-detail sport bike and rider
  built from smooth lofted bodywork, not primitives: clear-coated paint with a
  per-rider livery (number plates, tank and tail stripes, carbon belly pan,
  cooling vents), slick racing tires on forged wheels, drilled brake rotors with
  gold carriers, anodised upside-down forks, carbon muffler, windscreen, LED tail
  light, leather-suited rider in a racing tuck with carbon-fibre texture, leather
  grain maps (ambientCG CC0), full-face helmet and a soft contact shadow.
  Geometry is shared across all six bikes.
- **Scenery** (`src/scene/CircuitView.ts`, `src/scene/procedural.ts`): HDRI sky and
  PMREM environment, textured rolling meadow terrain, a smooth mountain ring with
  snow caps and aerial haze, fog, PBR asphalt and grass, red/white kerbs, gravel
  traps, rubbered racing line, barriers with sponsor boards, tire walls on corner
  exits, a crowd grandstand and a pit building with garage doors on the start
  straight, start gantry with lamps, and realistic tree billboards (firs, pines,
  broadleaf trees, saplings and shrubs) made from CC0 Poly Haven renders.
- **Rendering and effects** (`src/scene/`): ACES tone mapping, shadow-mapped sun
  that follows the focus, speed FOV, camera shake, vignette, and billboard
  particles for tire smoke, grass dust, crashes and boost (`Effects.ts`). No
  post-processing pass: the scene renders straight to the canvas. Quality presets
  Low / Medium / High (pixel ratio 0.9 / 1.15 / 1.5, shadows off / 1024 / 2048).
  On first run the preset is picked from the device class, and a frame-time
  watchdog lowers it one step (High → Medium → Low) with an on-screen notice when
  the frame rate stays under about 33 fps, then trims the render resolution in
  small steps on Low. Picking a preset in the menu turns the watchdog off. Shaders
  are compiled before the first frame so the race start does not hitch.
- **Audio** (`src/audio/GameAudio.ts`): WebAudio synthesis — engine pitch from
  RPM, wind, tyres, boost, crash thud, countdown beeps. No sample files.
- **HUD** (`src/ui/Hud.ts`): position, lap, timing, minimap, speed, gear, RPM,
  lean, boost, countdown, crash toast.
- **Menus** (`src/ui/Menus.ts`): start screen with difficulty and graphics
  pickers, pause menu, finish results. Settings are saved in `localStorage`.
- **Input** (`src/game/Input.ts`): keyboard, gamepad and on-screen touch controls.

## Project layout

```
redline-apex/
├─ index.html
├─ public/assets/
│  ├─ sky/                   HDRI sky (Poly Haven, CC0)
│  └─ textures/              asphalt, grass and leather maps, tree billboards (CC0)
├─ screenshots/              start menu, countdown, race, helmet view, pause, finish
├─ scripts/
│  ├─ physics-check.ts       handling self-check on the flat test pad
│  └─ race-check.ts          race and AI self-check on the circuit
├─ src/
│  ├─ main.ts                boot, render loop, state machine, quality presets
│  ├─ style.css              HUD and menu styles
│  ├─ config/tuning.ts       ALL physics, race, AI, camera and audio values
│  ├─ game/
│  │  ├─ BikeSim.ts          bike physics (no renderer)
│  │  ├─ circuitTrack.ts     circuit layout, kerbs, barriers, grid
│  │  ├─ AiRider.ts          AI speed profile, traffic, overtaking
│  │  ├─ Race.ts             race state, timing, standings
│  │  ├─ Collision.ts        Rapier barrier bodies
│  │  ├─ Input.ts            keyboard, gamepad, touch
│  │  ├─ assist.ts           rider aid: traction-control throttle trim at lean
│  │  ├─ testTrack.ts        flat pad fixture used by physics-check
│  │  └─ types.ts
│  ├─ scene/
│  │  ├─ CircuitView.ts      sky, lights, terrain, mountains, track, scenery, trees
│  │  ├─ BikeModel.ts        lofted sport bike, rider and race liveries
│  │  ├─ Effects.ts          smoke, dust, crash and boost particles
│  │  ├─ CameraRig.ts        chase and helmet cameras, shake
│  │  └─ procedural.ts       canvas textures (boards, crowd, pit, gravel, carbon, rotor)
│  ├─ ui/
│  │  ├─ Hud.ts              in-race HUD and minimap
│  │  └─ Menus.ts            start, pause and finish screens
│  └─ audio/GameAudio.ts     synthesised audio
├─ CREDITS.md
└─ README.md
```

## Assets

All third-party files are CC0 and listed in `CREDITS.md`: the Poly Haven sky HDRI,
asphalt and grass PBR maps and tree renders, plus a leather normal map from
ambientCG. The bikes, riders, scenery, sponsor boards, crowd, pit facade, track
and sound effects are original work generated in code.

Screenshots of the current build are in `screenshots/`.

## Checks

- `node scripts/physics-check.ts` — handling checks on the flat test pad
  (acceleration, gears, brakes, weight transfer, grip loss, grass, crash and
  respawn, input ramping).
- `node scripts/race-check.ts` — full 3-lap races on the circuit with a
  reference AI rider in the player seat, for each difficulty: finish within 5 s
  of the winner, no AI-AI crashes, no close side contact, position changes on
  track, hard faster than normal faster than easy, countdown holds the grid,
  Rapier wall crash and respawn. AI pace comes from each rider's own speed
  profile and fixed skill; it never reacts to the player's position or lap
  times, so there is no rubber-banding (the player is only treated as traffic
  to avoid and pass, like any other rider).

## Tuning

Every gameplay value is in `src/config/tuning.ts`: engine torque curve and
gearbox, brakes, tyre grip, steering rates, lean limits, surfaces, crash and
respawn rules, AI (passing, following, skill spread), camera and audio levels.
