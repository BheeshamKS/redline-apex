import './style.css';
import {
  ACESFilmicToneMapping,
  PCFShadowMap,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three';
import { GameAudio } from './audio/GameAudio.ts';
import { TUNING } from './config/tuning.ts';
import { WallCollision } from './game/Collision.ts';
import { getCircuit } from './game/circuitTrack.ts';
import { AiRider, type RacerSnapshot } from './game/AiRider.ts';
import { InputManager } from './game/Input.ts';
import { applyRiderAids } from './game/assist.ts';
import { Race } from './game/Race.ts';
import { NEUTRAL_INPUT, type BikeInput } from './game/types.ts';
import { CameraRig } from './scene/CameraRig.ts';
import { CircuitView, type Quality } from './scene/CircuitView.ts';
import { BikeModel } from './scene/BikeModel.ts';
import { RaceEffects } from './scene/Effects.ts';
import { Hud } from './ui/Hud.ts';
import { Menus, type Settings } from './ui/Menus.ts';

const FIXED_STEP = 1 / 120;
const MAX_FRAME_TIME = 0.1;
const MAX_STEPS_PER_FRAME = 10;
const SETTINGS_KEY = 'redline-apex-settings';

type AppState = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';

function loadSettings(): Settings {
  const fallback: Settings = { difficulty: 'normal', quality: defaultQuality(), muted: false };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const difficulty = parsed.difficulty === 'easy' || parsed.difficulty === 'hard' ? parsed.difficulty : 'normal';
    const quality: Quality = parsed.quality === 'low' || parsed.quality === 'medium' ? parsed.quality : 'high';
    return { difficulty, quality, muted: parsed.muted === true };
  } catch {
    return fallback;
  }
}

function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be blocked (private mode); settings then last for the session only.
  }
}

/** First-run graphics preset from rough device class. The frame-time watchdog corrects it if needed. */
function defaultQuality(): Quality {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const cores = nav.hardwareConcurrency ?? 4;
  const memory = nav.deviceMemory ?? 4;
  if (coarse) return 'low';
  if (cores <= 4 || memory <= 4) return 'medium';
  return 'high';
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('game');
  const hudRoot = document.getElementById('hud');
  const uiRoot = document.getElementById('ui');
  const touchRoot = document.getElementById('touch-controls');
  if (!(canvas instanceof HTMLCanvasElement) || !hudRoot || !uiRoot) throw new Error('Page is missing #game, #hud or #ui');
  if (uiRoot) uiRoot.innerHTML = '<div class="overlay overlay-start"><div class="title-card"><div class="title-kicker">LOADING</div><h1 class="title-main">REDLINE<span>APEX</span></h1></div></div>';

  const settings = loadSettings();
  const circuit = getCircuit();

  // --- Renderer ---------------------------------------------------------------
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const view = new CircuitView(scene, renderer, circuit);
  scene.add(view.group);

  // --- Race, walls, bikes ------------------------------------------------------
  const walls = await WallCollision.create(circuit.barriers);
  const race = new Race(circuit);
  const bikes: (BikeModel | undefined)[] = [];
  const bikeColors: number[] = [];
  const effects = new RaceEffects(scene);
  let freeCam = false;

  const rig = new CameraRig(window.innerWidth / window.innerHeight);
  rig.setHeightSource((x, z) => circuit.heightAt(x, z));

  // --- Post-processing: none. The scene renders straight to the canvas with ACES tone
  //     mapping, so High / Medium only pay for resolution and shadow map size. -----------

  const hud = new Hud(hudRoot, circuit);
  const audio = new GameAudio();
  const input = new InputManager();
  input.attach(touchRoot);

  // --- State & menus -----------------------------------------------------------
  let state: AppState = 'menu';
  let accumulator = 0;
  let time = 0;
  let lastCountdownNumber = 4;
  let prevCrashed = new Map<number, boolean>();
  // The frame-time watchdog lowers quality once if the GPU cannot hold a playable rate,
  // then trims the render resolution in small steps. Any manual pick turns it off.
  let autoQuality = true;
  let renderScale = 1;
  let slowTime = 0;
  let slowFrames = 0;

  const menus = new Menus(
    uiRoot,
    {
      onStart: () => startRace(),
      onResume: () => resumeRace(),
      onRestart: () => startRace(),
      onMenu: () => showMenu(),
      onDifficulty: (d) => {
        settings.difficulty = d;
        saveSettings(settings);
      },
      onQuality: (q) => {
        settings.quality = q;
        autoQuality = false;
        renderScale = 1;
        slowTime = 0;
        saveSettings(settings);
        applyQuality();
      },
      onMute: (m) => {
        settings.muted = m;
        saveSettings(settings);
        audio.setMuted(m);
      },
    },
    settings,
  );

  function pixelRatio(): number {
    const dpr = window.devicePixelRatio || 1;
    const cap = settings.quality === 'low' ? 0.9 : settings.quality === 'medium' ? 1.15 : 1.5;
    return Math.min(dpr, cap) * renderScale;
  }

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(pixelRatio());
    renderer.setSize(w, h, false);
    rig.resize(w / h);
  }

  function applyQuality(): void {
    view.applyQuality(settings.quality);
    resize();
  }

  function renderFrame(): void {
    renderer.render(scene, rig.camera);
  }

  /** Build shaders ahead of the first frame so the race start does not hitch. */
  function warmShaders(): void {
    try {
      void renderer.compileAsync(scene, rig.camera).catch(() => undefined);
    } catch {
      renderer.compile(scene, rig.camera);
    }
  }

  /** Drop a quality step (and then resolution) when the last seconds ran below about 30 fps. */
  function watchdog(dtMs: number, dt: number): void {
    if (!autoQuality || (state !== 'racing' && state !== 'countdown')) {
      slowTime = 0;
      slowFrames = 0;
      return;
    }
    slowTime += dt;
    slowFrames += 1;
    if (slowTime < 1.5 || slowFrames < 6) return;
    const avgMs = (slowTime / slowFrames) * 1000;
    slowTime = 0;
    slowFrames = 0;
    if (avgMs < 30) return;
    if (settings.quality === 'high' || settings.quality === 'medium') {
      const next: Quality = settings.quality === 'high' ? 'medium' : 'low';
      settings.quality = next;
      saveSettings(settings);
      applyQuality();
      hud.notice(`GRAPHICS LOWERED TO ${next.toUpperCase()} FOR SMOOTHER PLAY`);
      return;
    }
    // Already on Low: trim the render resolution step by step, then stop.
    if (renderScale > 0.68) {
      renderScale = Math.max(0.68, renderScale - 0.14);
      resize();
    } else {
      autoQuality = false;
    }
    void dtMs;
  }

  /** (Re)build a bike for every grid slot with its rider's colour. */
  function syncBikesToRacers(): void {
    for (const r of race.racers) {
      const existing = bikes[r.slot];
      if (existing && bikeColors[r.slot] === r.color) continue;
      if (existing) scene.remove(existing.root);
      const bike = new BikeModel({ color: r.color, number: String(r.slot + 1) });
      scene.add(bike.root);
      bikes[r.slot] = bike;
      bikeColors[r.slot] = r.color;
    }
    for (const r of race.racers) bikes[r.slot]?.update(r.sim.state, 0, r.y);
  }

  function showMenu(): void {
    state = 'menu';
    race.setup(settings.difficulty);
    hud.show(false);
    menus.showStart();
    audio.fadeOut();
    input.releaseAll();
    prevCrashed = new Map();
    effects.reset();
    syncBikesToRacers();
  }

  function startRace(): void {
    audio.unlock();
    audio.setMuted(settings.muted);
    race.setup(settings.difficulty);
    race.begin();
    state = 'countdown';
    accumulator = 0;
    lastCountdownNumber = 4;
    prevCrashed = new Map();
    menus.hideAll();
    hud.show(true);
    rig.cut();
    input.releaseAll();
    effects.reset();
    syncBikesToRacers();
  }

  function pauseGame(): void {
    if (state !== 'racing' && state !== 'countdown') return;
    state = 'paused';
    menus.showPause();
    audio.fadeOut();
  }

  function resumeRace(): void {
    if (state !== 'paused') return;
    state = race.phase === 'countdown' ? 'countdown' : 'racing';
    menus.hideAll();
    accumulator = 0;
    input.releaseAll();
  }

  applyQuality();
  showMenu();

  // --- Frame loop ----------------------------------------------------------------
  let lastTime = performance.now();
  let devFrame: (() => void) | null = null;

  function stepSim(dt: number, command: BikeInput): void {
    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED_STEP && steps < MAX_STEPS_PER_FRAME) {
      race.step(FIXED_STEP, command, walls);
      accumulator -= FIXED_STEP;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) accumulator = 0;
  }

  function frame(now: number): void {
    const dt = Math.min(Math.max((now - lastTime) / 1000, 0), MAX_FRAME_TIME);
    lastTime = now;
    time += dt;
    const pressed = input.poll();
    if (pressed.any) audio.unlock();
    if (pressed.mute) {
      settings.muted = audio.toggleMute();
      saveSettings(settings);
    }

    // --- State transitions --------------------------------------------------------
    if (state === 'menu') {
      if (pressed.confirm) startRace();
    } else if (state === 'countdown') {
      if (pressed.pause) pauseGame();
      else if (pressed.camera) toggleCamera();
    } else if (state === 'racing') {
      if (pressed.pause) pauseGame();
      else if (pressed.restart) startRace();
      else if (pressed.camera) toggleCamera();
    } else if (state === 'paused') {
      if (pressed.pause || pressed.confirm) resumeRace();
      else if (pressed.restart) startRace();
    } else if (state === 'finished') {
      if (pressed.restart || pressed.confirm) startRace();
      else if (pressed.pause) showMenu();
      else if (pressed.camera) toggleCamera();
    }

    // --- Sim ----------------------------------------------------------------------
    const command = state === 'racing' ? applyRiderAids(pressed.bike, race.player.sim.state) : NEUTRAL_INPUT;
    if (state === 'countdown') {
      stepSim(dt, NEUTRAL_INPUT);
      const n = Math.max(1, Math.ceil(race.countdown));
      if (n !== lastCountdownNumber) {
        lastCountdownNumber = n;
        audio.beep('count');
      }
      if (race.phase === 'racing') {
        state = 'racing';
        accumulator = 0;
        audio.beep('go');
      }
    } else if (state === 'racing') {
      stepSim(dt, command);
      // Crash feedback for the player.
      for (const r of race.racers) {
        const was = prevCrashed.get(r.id) ?? false;
        const nowCrashed = r.sim.state.crashed;
        if (r.isPlayer && nowCrashed && !was) {
          audio.crash();
          rig.addShake(TUNING.camera.shakeCrash);
        }
        prevCrashed.set(r.id, nowCrashed);
        if (!r.isPlayer && nowCrashed && !was && r.sim.state.x !== undefined) {
          // Nearby AI crashes add a small thump.
          const dist = Math.hypot(r.sim.state.x - race.player.sim.state.x, r.sim.state.z - race.player.sim.state.z);
          if (dist < 30) rig.addShake(TUNING.camera.shakeCrash * 0.35);
        }
      }
      if (race.phase === 'finished') {
        state = 'finished';
        audio.beep('finish');
        hud.show(false);
        menus.showFinish(race.results(), race.player.bestLap, race.player.position);
      }
    }

    // --- Visuals ------------------------------------------------------------------
    for (const r of race.racers) {
      const bike = bikes[r.slot];
      if (!bike) continue;
      bike.setCameraDistance(Math.hypot(r.sim.state.x - rig.camera.position.x, r.sim.state.z - rig.camera.position.z));
      bike.update(r.sim.state, dt, r.y);
    }
    const playerState = race.player.sim.state;
    const helmet = rig.mode === 'helmet';
    const playerBike = bikes[race.player.slot];
    if (playerBike) {
      // In helmet view the camera sits where the rider's head is: hide the bike.
      const inside = helmet && state !== 'menu';
      playerBike.root.visible = !inside;
      playerBike.setHelmetView(inside);
    }

    if (state === 'menu') {
      const c = circuit.gridPose(2);
      if (!freeCam) rig.cinematic(time, { x: c.x, y: c.y, z: c.z });
      view.update(c.x, c.z, { red: 0, green: false });
    } else {
      if (!freeCam) rig.update(dt, playerState, race.player.sim.speedKmh, time, playerState.surface === 'grass');
      let red = 0;
      let green = false;
      if (state === 'countdown' || (state === 'paused' && race.phase === 'countdown')) {
        const elapsed = TUNING.race.countdownSeconds - race.countdown;
        red = Math.min(3, 1 + Math.floor(elapsed / 0.8));
      } else if (state === 'racing' && race.time < TUNING.race.goDisplaySeconds + 0.4) {
        green = true;
      }
      view.update(playerState.x, playerState.z, { red, green });
    }

    if (state === 'countdown' || state === 'racing' || state === 'paused') hud.update(race, dt);
    audio.update(playerState, race.player.sim.speedKmh, state === 'countdown' || state === 'racing');

    if (state !== 'menu' && state !== 'paused') effects.update(dt, race.racers, rig.camera);
    watchdog(dt * 1000, dt);
    renderFrame();

    devFrame?.();
  }

  function toggleCamera(): void {
    rig.toggleMode();
  }

  warmShaders();
  renderer.setAnimationLoop(frame);
  window.addEventListener('resize', resize);

  // --- Dev hook for automated checks (removed from production builds) --------------
  if (import.meta.env.DEV) {
    const dev = {
      race,
      circuit,
      renderer,
      rig,
      view,
      hud,
      menus,
      audio,
      input,
      walls,
      bikes,
      effects,
      /** Dev only: pin the camera to a fixed point (for close-up screenshots). */
      lookFrom(px: number, py: number, pz: number, tx: number, ty: number, tz: number, fov?: number): void {
        freeCam = true;
        rig.camera.position.set(px, py, pz);
        rig.camera.lookAt(tx, ty, tz);
        if (fov !== undefined) {
          rig.camera.fov = fov;
          rig.camera.updateProjectionMatrix();
        }
      },
      clearLook(): void {
        freeCam = false;
        rig.cut();
      },
      get state() {
        return state;
      },
      startRace,
      showMenu,
      pauseGame,
      resumeRace,
      advance(seconds: number, command: BikeInput = NEUTRAL_INPUT): void {
        const steps = Math.round(seconds / FIXED_STEP);
        const aid = applyRiderAids(command, race.player.sim.state);
        for (let i = 0; i < steps; i++) {
          if (state === 'countdown') {
            race.step(FIXED_STEP, NEUTRAL_INPUT, walls);
            if (race.phase === 'racing') state = 'racing';
          } else {
            race.step(FIXED_STEP, aid, walls);
          }
        }
        lastTime = performance.now();
        accumulator = 0;
      },
      /** Drive the player's bike with the AI controller for screenshots / smoke tests. */
      advanceAuto(seconds: number, skill = 1.05): void {
        const driver = new AiRider(circuit, settings.difficulty, 11, 1.0, skill);
        const snaps = (): RacerSnapshot[] =>
          race.racers.map((r) => ({
            id: r.id,
            s: r.s,
            d: r.d,
            speed: Math.hypot(r.sim.state.vLong, r.sim.state.vLat),
            finished: r.finished,
            passing: r.ai?.passing ?? false,
            passSide: r.ai?.passDirection ?? 0,
          }));
        const steps = Math.round(seconds / FIXED_STEP);
        for (let i = 0; i < steps; i++) {
          if (state === 'countdown') {
            race.step(FIXED_STEP, NEUTRAL_INPUT, walls);
            if (race.phase === 'racing') state = 'racing';
            continue;
          }
          const input = driver.computeInput(race.player.sim.state, snaps(), race.player.id, FIXED_STEP);
          race.step(FIXED_STEP, input, walls);
          if (race.phase === 'finished') {
            state = 'finished';
            hud.show(false);
            menus.showFinish(race.results(), race.player.bestLap, race.player.position);
            break;
          }
        }
        lastTime = performance.now();
        accumulator = 0;
      },
      /** Run the countdown to green without rendering. */
      skipCountdown(): void {
        const steps = Math.ceil(TUNING.race.countdownSeconds / FIXED_STEP) + 1;
        for (let i = 0; i < steps; i++) race.step(FIXED_STEP, NEUTRAL_INPUT, walls);
        state = race.phase === 'finished' ? 'finished' : 'racing';
        lastCountdownNumber = 1;
      },
      onFrame(fn: (() => void) | null): void {
        devFrame = fn;
      },
      renderNow(): void {
        renderFrame();
      },
      get autoQuality(): boolean {
        return autoQuality;
      },
      get renderScale(): number {
        return renderScale;
      },
    };
    (window as unknown as { __REDLINE__: typeof dev }).__REDLINE__ = dev;
  }
}

boot().catch((error: unknown) => {
  const uiRoot = document.getElementById('ui');
  const message = error instanceof Error ? error.message : String(error);
  if (uiRoot) {
    uiRoot.classList.remove('ui-hidden');
    uiRoot.innerHTML = `<div class="overlay overlay-start"><div class="title-card"><div class="title-kicker">ERROR</div><h1 class="title-main">REDLINE<span>APEX</span></h1><p class="title-sub">Could not start the game: ${message.replace(/[<>&]/g, '')}</p></div></div>`;
  }
  console.error(error);
});
