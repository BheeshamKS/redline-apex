import { TUNING } from '../config/tuning.ts';
import type { Circuit } from '../game/circuitTrack.ts';
import { formatLapTime, type Race } from '../game/Race.ts';

const HTML = /* html */ `
  <div class="hud-pos">
    <div class="pos-main"><span class="pos-label">POS</span><span class="pos-num" id="hud-pos">6</span><span class="pos-of" id="hud-pos-of">/6</span></div>
    <div class="lap-main"><span class="pos-label">LAP</span><span class="lap-num" id="hud-lap">1</span><span class="pos-of" id="hud-lap-of">/3</span></div>
  </div>

  <div class="hud-times">
    <div class="time-row time-current"><span>THIS LAP</span><b id="hud-lap-time">0:00.000</b></div>
    <div class="time-row"><span>BEST</span><b id="hud-best-lap">--:--.---</b></div>
    <div class="time-row"><span>LAST</span><b id="hud-last-lap">--:--.---</b></div>
    <div class="time-row time-race"><span>RACE</span><b id="hud-race-time">0:00.000</b></div>
    <div class="final-lap" id="hud-final-lap">FINAL LAP</div>
  </div>

  <div class="hud-map">
    <canvas id="hud-minimap" width="220" height="220" aria-label="Circuit map"></canvas>
    <div class="map-label">REDLINE APEX CIRCUIT <span>3.0 km</span></div>
  </div>

  <div class="hud-cluster">
    <div class="cluster-lean">
      <div class="lean-bar"><span class="lean-centre"></span><span class="lean-marker" id="hud-lean-marker"></span></div>
      <div class="lean-text"><span id="hud-lean">0°</span></div>
    </div>
    <div class="cluster-rpm">
      <div class="rpm-bar"><span class="rpm-fill" id="hud-rpm-fill"></span><span class="rpm-red"></span></div>
      <div class="rpm-numbers"><span id="hud-rpm">1400</span><span class="rpm-unit">RPM</span><span class="rpm-shift" id="hud-shift"></span></div>
    </div>
    <div class="cluster-speed">
      <div class="speed-main"><span id="hud-speed">0</span><span class="speed-unit">KM/H</span></div>
      <div class="gear-box"><span class="gear-label">GEAR</span><span class="gear-num" id="hud-gear">1</span></div>
    </div>
    <div class="cluster-boost">
      <span class="boost-label">BOOST</span>
      <div class="boost-bar"><span id="hud-boost-fill"></span></div>
    </div>
  </div>

  <div class="hud-center" id="hud-center">
    <div class="countdown" id="hud-countdown"></div>
    <div class="crash-toast" id="hud-crash"></div>
    <div class="hud-notice" id="hud-notice"></div>
  </div>

  <div class="hud-hints">
    <span><kbd>W</kbd>/<kbd>S</kbd> Throttle / front brake</span>
    <span><kbd>Space</kbd> Rear brake</span>
    <span><kbd>A</kbd><kbd>D</kbd> Steer</span>
    <span><kbd>Shift</kbd> Boost</span>
    <span><kbd>C</kbd> Camera</span>
    <span><kbd>Esc</kbd> Pause</span>
    <span><kbd>R</kbd> Restart</span>
  </div>
`;

const $ = <T extends HTMLElement>(root: ParentNode, id: string): T => {
  const el = root.querySelector(`#${id}`);
  if (!el) throw new Error(`HUD element #${id} is missing`);
  return el as T;
};

/** Race HUD: position, lap, timing, minimap, speed, gear, RPM, lean, boost, countdown. */
export class Hud {
  private readonly root: HTMLElement;
  private readonly circuit: Circuit;
  private readonly posEl: HTMLElement;
  private readonly posOfEl: HTMLElement;
  private readonly lapEl: HTMLElement;
  private readonly lapOfEl: HTMLElement;
  private readonly lapTimeEl: HTMLElement;
  private readonly bestEl: HTMLElement;
  private readonly lastEl: HTMLElement;
  private readonly raceTimeEl: HTMLElement;
  private readonly finalLapEl: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly gearEl: HTMLElement;
  private readonly rpmEl: HTMLElement;
  private readonly rpmFill: HTMLElement;
  private readonly rpmShift: HTMLElement;
  private readonly leanMarker: HTMLElement;
  private readonly leanText: HTMLElement;
  private readonly boostFill: HTMLElement;
  private readonly countdownEl: HTMLElement;
  private readonly crashEl: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private noticeTimer = 0;
  private readonly map: HTMLCanvasElement;
  private readonly mapCtx: CanvasRenderingContext2D;
  private readonly mapPath: Path2D;
  private readonly mapScale: number;
  private readonly mapOffsetX: number;
  private readonly mapOffsetY: number;
  private lastCountdown = '';

  constructor(root: HTMLElement, circuit: Circuit) {
    this.root = root;
    this.circuit = circuit;
    root.innerHTML = HTML;
    this.posEl = $(root, 'hud-pos');
    this.posOfEl = $(root, 'hud-pos-of');
    this.lapEl = $(root, 'hud-lap');
    this.lapOfEl = $(root, 'hud-lap-of');
    this.lapTimeEl = $(root, 'hud-lap-time');
    this.bestEl = $(root, 'hud-best-lap');
    this.lastEl = $(root, 'hud-last-lap');
    this.raceTimeEl = $(root, 'hud-race-time');
    this.finalLapEl = $(root, 'hud-final-lap');
    this.speedEl = $(root, 'hud-speed');
    this.gearEl = $(root, 'hud-gear');
    this.rpmEl = $(root, 'hud-rpm');
    this.rpmFill = $(root, 'hud-rpm-fill');
    this.rpmShift = $(root, 'hud-shift');
    this.leanMarker = $(root, 'hud-lean-marker');
    this.leanText = $(root, 'hud-lean');
    this.boostFill = $(root, 'hud-boost-fill');
    this.countdownEl = $(root, 'hud-countdown');
    this.crashEl = $(root, 'hud-crash');
    this.noticeEl = $(root, 'hud-notice');
    this.map = $<HTMLCanvasElement>(root, 'hud-minimap');
    const ctx = this.map.getContext('2d');
    if (!ctx) throw new Error('2D canvas not available');
    this.mapCtx = ctx;

    // Pre-build the circuit path for the minimap.
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of circuit.samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    const w = this.map.width;
    const h = this.map.height;
    const pad = 14;
    const scale = Math.min((w - pad * 2) / (maxX - minX), (h - pad * 2) / (maxZ - minZ));
    this.mapScale = scale;
    this.mapOffsetX = (w - (maxX - minX) * scale) / 2 - minX * scale;
    this.mapOffsetY = (h - (maxZ - minZ) * scale) / 2 - minZ * scale;
    const path = new Path2D();
    circuit.samples.forEach((s, i) => {
      const x = this.mapX(s.x);
      const y = this.mapZ(s.z);
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    });
    path.closePath();
    this.mapPath = path;
  }

  private mapX(x: number): number {
    return x * this.mapScale + this.mapOffsetX;
  }

  private mapZ(z: number): number {
    return z * this.mapScale + this.mapOffsetY;
  }

  show(visible: boolean): void {
    this.root.classList.toggle('hud-hidden', !visible);
  }

  /** Short message at the bottom of the screen (for example a graphics change). */
  notice(text: string, seconds = 4): void {
    this.noticeEl.textContent = text;
    this.noticeEl.classList.add('show');
    this.noticeTimer = seconds;
  }

  update(race: Race, frameTime: number): void {
    if (this.noticeTimer > 0) {
      this.noticeTimer -= frameTime;
      if (this.noticeTimer <= 0) this.noticeEl.classList.remove('show');
    }
    const p = race.player;
    const st = p.sim.state;
    const laps = TUNING.race.laps;

    this.posEl.textContent = String(p.position);
    this.posOfEl.textContent = `/${race.racers.length}`;
    const lapNo = Math.min(laps, p.lapsDone + 1);
    this.lapEl.textContent = String(lapNo);
    this.lapOfEl.textContent = `/${laps}`;
    this.lapTimeEl.textContent = formatLapTime(race.playerLapTime);
    this.bestEl.textContent = p.bestLap === null ? '--:--.---' : formatLapTime(p.bestLap);
    this.lastEl.textContent = p.lastLap === null ? '--:--.---' : formatLapTime(p.lastLap);
    this.raceTimeEl.textContent = formatLapTime(race.time);
    this.finalLapEl.classList.toggle('on', lapNo === laps && !p.finished && race.phase === 'racing');

    const speed = Math.round(p.sim.speedKmh);
    this.speedEl.textContent = String(speed);
    this.gearEl.textContent = String(st.gear);
    const rpmFrac = Math.min(1, st.rpm / TUNING.engine.redlineRpm);
    this.rpmEl.textContent = String(Math.round(st.rpm / 50) * 50);
    this.rpmFill.style.width = `${(rpmFrac * 100).toFixed(1)}%`;
    this.rpmFill.classList.toggle('redline', rpmFrac > 0.93);
    this.rpmShift.textContent = st.shiftTimer > 0 ? 'SHIFT' : '';
    const leanDeg = Math.round((st.lean * 180) / Math.PI);
    const leanFrac = Math.max(-1, Math.min(1, st.lean / TUNING.steering.maxLean));
    this.leanMarker.style.left = `${(50 + leanFrac * 46).toFixed(1)}%`;
    this.leanText.textContent = `${Math.abs(leanDeg)}° ${leanDeg > 2 ? 'R' : leanDeg < -2 ? 'L' : ''}`.trim();
    this.boostFill.style.width = `${Math.max(0, Math.min(100, st.boost)).toFixed(0)}%`;
    this.boostFill.classList.toggle('active', st.boosting);
    this.boostFill.classList.toggle('low', st.boost < TUNING.boost.minActivation && !st.boosting);

    // Countdown / GO banner.
    let countText = '';
    let cls = '';
    if (race.phase === 'countdown') {
      countText = String(Math.max(1, Math.ceil(race.countdown)));
      cls = 'count';
    } else if (race.phase === 'racing' && race.time < TUNING.race.goDisplaySeconds) {
      countText = 'GO!';
      cls = 'go';
    }
    if (countText !== this.lastCountdown) {
      this.lastCountdown = countText;
      this.countdownEl.textContent = countText;
      this.countdownEl.className = `countdown ${cls} ${countText ? 'show' : ''}`;
    }

    // Crash toast.
    if (st.crashed && race.phase === 'racing') {
      this.crashEl.textContent = `CRASHED · ${st.crashReason || 'OFF TRACK'} · RESPAWNING`;
      this.crashEl.classList.add('show');
    } else {
      this.crashEl.classList.remove('show');
    }

    this.drawMap(race);
  }

  private drawMap(race: Race): void {
    const ctx = this.mapCtx;
    const w = this.map.width;
    const h = this.map.height;
    ctx.clearRect(0, 0, w, h);
    // Road bed.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(225, 230, 235, 0.16)';
    ctx.lineWidth = 9;
    ctx.stroke(this.mapPath);
    ctx.strokeStyle = 'rgba(240, 242, 245, 0.78)';
    ctx.lineWidth = 2.4;
    ctx.stroke(this.mapPath);
    // Start line tick.
    const sl = this.circuit.startLine;
    const sx = this.mapX(sl.x);
    const sy = this.mapZ(sl.z);
    ctx.fillStyle = '#ffb02e';
    ctx.beginPath();
    ctx.arc(sx, sy, 3.4, 0, Math.PI * 2);
    ctx.fill();

    // Riders: AI first, player on top.
    for (const r of race.racers) {
      if (r.isPlayer) continue;
      const x = this.mapX(r.sim.state.x);
      const y = this.mapZ(r.sim.state.z);
      ctx.fillStyle = `#${r.color.toString(16).padStart(6, '0')}`;
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(8, 10, 12, 0.85)';
      ctx.stroke();
    }
    const p = race.player;
    const px = this.mapX(p.sim.state.x);
    const py = this.mapZ(p.sim.state.z);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-p.sim.state.heading);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#e33b25';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -8.5);
    ctx.lineTo(5.8, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.8, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
