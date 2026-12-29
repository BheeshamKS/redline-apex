import type { Difficulty } from '../game/AiRider.ts';
import { formatLapTime, type RaceResultRow } from '../game/Race.ts';
import type { Quality } from '../scene/CircuitView.ts';

export type Screen = 'none' | 'start' | 'pause' | 'finish';

export interface Settings {
  difficulty: Difficulty;
  quality: Quality;
  muted: boolean;
}

export interface MenuHandlers {
  onStart(): void;
  onResume(): void;
  onRestart(): void;
  onMenu(): void;
  onDifficulty(d: Difficulty): void;
  onQuality(q: Quality): void;
  onMute(m: boolean): void;
}

const DIFFICULTIES: { id: Difficulty; name: string; blurb: string }[] = [
  { id: 'easy', name: 'Easy', blurb: 'Relaxed pace · 180 km/h cap' },
  { id: 'normal', name: 'Normal', blurb: 'Race pace · 208 km/h cap' },
  { id: 'hard', name: 'Hard', blurb: 'Full attack · 262 km/h cap · boost' },
];

const QUALITIES: { id: Quality; name: string }[] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
];

const hex = (color: number): string => `#${color.toString(16).padStart(6, '0')}`;

const CONTROLS_HTML = /* html */ `
  <div class="controls-grid">
    <div><kbd>W</kbd> / <kbd>↑</kbd><span>Throttle</span></div>
    <div><kbd>S</kbd> / <kbd>↓</kbd><span>Brake</span></div>
    <div><kbd>Space</kbd><span>Rear brake</span></div>
    <div><kbd>A</kbd><kbd>D</kbd> / <kbd>←</kbd><kbd>→</kbd><span>Steer</span></div>
    <div><kbd>Shift</kbd><span>Boost</span></div>
    <div><kbd>C</kbd><span>Chase / helmet view</span></div>
    <div><kbd>R</kbd><span>Restart race</span></div>
    <div><kbd>Esc</kbd><span>Pause</span></div>
    <div><kbd>M</kbd><span>Mute</span></div>
  </div>
  <p class="pad-note">Riding aid: traction control eases the throttle when the bike leans far. Gamepad: left stick steers, RT throttle, LT brake, A rear brake, X boost, Y camera, Start pause. Touch: on-screen controls appear on phones and tablets.</p>
`;

/** Start, pause and results overlays. */
export class Menus {
  private readonly root: HTMLElement;
  private readonly handlers: MenuHandlers;
  private readonly settings: Settings;
  private current: Screen = 'none';
  private lastResults: { rows: RaceResultRow[]; best: number | null; position: number } | null = null;

  constructor(root: HTMLElement, handlers: MenuHandlers, settings: Settings) {
    this.root = root;
    this.handlers = handlers;
    this.settings = settings;
    root.addEventListener('click', (event) => this.onClick(event));
  }

  get screen(): Screen {
    return this.current;
  }

  private onClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const choice = target.closest<HTMLElement>('[data-choice]');
    if (choice) {
      const group = choice.dataset.group;
      const value = choice.dataset.choice ?? '';
      if (group === 'difficulty') {
        this.settings.difficulty = value as Difficulty;
        this.handlers.onDifficulty(value as Difficulty);
        this.refreshChoices();
      } else if (group === 'quality') {
        this.settings.quality = value as Quality;
        this.handlers.onQuality(value as Quality);
        this.refreshChoices();
      }
      return;
    }
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    switch (action) {
      case 'start':
        this.handlers.onStart();
        break;
      case 'resume':
        this.handlers.onResume();
        break;
      case 'restart':
        this.handlers.onRestart();
        break;
      case 'menu':
        this.handlers.onMenu();
        break;
      case 'mute':
        this.handlers.onMute(!this.settings.muted);
        this.refreshChoices();
        break;
      case 'difficulty':
      case 'quality': {
        // Cycle a setting from a button inside the pause / results overlay.
        const group = action;
        if (group === 'difficulty') {
          const order: Difficulty[] = ['easy', 'normal', 'hard'];
          this.settings.difficulty = order[(order.indexOf(this.settings.difficulty) + 1) % order.length];
          this.handlers.onDifficulty(this.settings.difficulty);
        } else {
          const order: Quality[] = ['low', 'medium', 'high'];
          this.settings.quality = order[(order.indexOf(this.settings.quality) + 1) % order.length];
          this.handlers.onQuality(this.settings.quality);
        }
        this.refreshChoices();
        break;
      }
    }
  }

  private choicesHtml(group: 'difficulty' | 'quality'): string {
    if (group === 'difficulty') {
      return DIFFICULTIES.map(
        (d) =>
          `<button type="button" class="choice ${this.settings.difficulty === d.id ? 'active' : ''}" data-group="difficulty" data-choice="${d.id}"><b>${d.name}</b><span>${d.blurb}</span></button>`,
      ).join('');
    }
    return QUALITIES.map(
      (q) =>
        `<button type="button" class="choice ${this.settings.quality === q.id ? 'active' : ''}" data-group="quality" data-choice="${q.id}"><b>${q.name}</b></button>`,
    ).join('');
  }

  private refreshChoices(): void {
    this.root.querySelectorAll<HTMLElement>('[data-group="difficulty"]').forEach((el) => {
      el.classList.toggle('active', el.dataset.choice === this.settings.difficulty);
    });
    this.root.querySelectorAll<HTMLElement>('[data-group="quality"]').forEach((el) => {
      el.classList.toggle('active', el.dataset.choice === this.settings.quality);
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="difficulty"]').forEach((el) => {
      el.textContent = `Difficulty: ${DIFFICULTIES.find((d) => d.id === this.settings.difficulty)?.name ?? ''}`;
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="quality"]').forEach((el) => {
      el.textContent = `Graphics: ${QUALITIES.find((q) => q.id === this.settings.quality)?.name ?? ''}`;
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="mute"]').forEach((el) => {
      el.textContent = `Sound: ${this.settings.muted ? 'Off' : 'On'}`;
    });
  }

  private mount(html: string, screen: Screen): void {
    this.current = screen;
    this.root.innerHTML = html;
    this.root.classList.toggle('ui-hidden', screen === 'none');
    this.refreshChoices();
  }

  hideAll(): void {
    this.current = 'none';
    this.root.innerHTML = '';
    this.root.classList.add('ui-hidden');
  }

  showStart(): void {
    this.root.innerHTML = /* html */ `
      <div class="overlay overlay-start">
        <div class="title-card">
          <div class="title-kicker">GRAND PRIX · 3 LAPS · 6 RIDERS</div>
          <h1 class="title-main">REDLINE<span>APEX</span></h1>
          <p class="title-sub">Three kilometres of sweepers, two hairpins and a long back straight. Keep it on the asphalt, brake for the hairpins and get to the flag first.</p>
          <div class="pick-row">
            <span class="pick-label">DIFFICULTY</span>
            <div class="choice-row">${this.choicesHtml('difficulty')}</div>
          </div>
          <div class="pick-row">
            <span class="pick-label">GRAPHICS</span>
            <div class="choice-row">${this.choicesHtml('quality')}</div>
          </div>
          <div class="cta-row">
            <button type="button" class="btn primary" data-action="start">START RACE <kbd>Enter</kbd></button>
          </div>
          <div class="title-controls">${CONTROLS_HTML}</div>
        </div>
      </div>
    `;
    this.current = 'start';
    this.root.classList.remove('ui-hidden');
    this.refreshChoices();
  }

  showPause(): void {
    this.mount(
      /* html */ `
      <div class="overlay overlay-pause">
        <div class="pause-card">
          <div class="title-kicker">RACE ON HOLD</div>
          <h2 class="pause-title">PAUSED</h2>
          <div class="pause-buttons">
            <button type="button" class="btn primary" data-action="resume">RESUME <kbd>Esc</kbd></button>
            <button type="button" class="btn" data-action="restart">RESTART RACE <kbd>R</kbd></button>
            <button type="button" class="btn" data-action="difficulty">Difficulty</button>
            <button type="button" class="btn" data-action="quality">Graphics</button>
            <button type="button" class="btn" data-action="mute">Sound</button>
            <button type="button" class="btn ghost" data-action="menu">QUIT TO MENU</button>
          </div>
          <p class="pause-note">Difficulty changes apply from the next restart.</p>
        </div>
      </div>
    `,
      'pause',
    );
  }

  showFinish(rows: RaceResultRow[], playerBest: number | null, position: number): void {
    this.lastResults = { rows, best: playerBest, position };
    const winner = rows[0];
    const body = rows
      .map((r) => {
        const time = r.finished && r.totalTime !== null ? formatLapTime(r.totalTime) : `+${r.gapMetres.toFixed(0)} m`;
        return /* html */ `
          <tr class="${r.isPlayer ? 'me' : ''}">
            <td class="col-pos">${r.position}</td>
            <td class="col-name"><i style="background:${hex(r.color)}"></i>${r.name}</td>
            <td class="col-time">${r.position === 1 && r.finished ? time : r.finished && winner?.finished && r.totalTime !== null && winner.totalTime !== null ? `+${(r.totalTime - winner.totalTime).toFixed(2)} s` : time}</td>
            <td class="col-best">${r.bestLap === null ? '--' : formatLapTime(r.bestLap)}</td>
          </tr>`;
      })
      .join('');
    this.mount(
      /* html */ `
      <div class="overlay overlay-finish">
        <div class="finish-card">
          <div class="title-kicker">CHEQUERED FLAG · ${this.settings.difficulty.toUpperCase()}</div>
          <h2 class="finish-title">FINISHED <span>P${position}</span></h2>
          <p class="finish-sub">Your best lap: <b>${playerBest === null ? '--' : formatLapTime(playerBest)}</b></p>
          <table class="results-table">
            <thead><tr><th>POS</th><th>RIDER</th><th>TOTAL</th><th>BEST LAP</th></tr></thead>
            <tbody>${body}</tbody>
          </table>
          <div class="cta-row">
            <button type="button" class="btn primary" data-action="restart">RACE AGAIN <kbd>R</kbd></button>
            <button type="button" class="btn" data-action="menu">MENU <kbd>Esc</kbd></button>
          </div>
        </div>
      </div>
    `,
      'finish',
    );
  }

  /** Enter / gamepad A on the current overlay. */
  confirm(): void {
    if (this.current === 'start') this.handlers.onStart();
    else if (this.current === 'pause') this.handlers.onResume();
    else if (this.current === 'finish') this.handlers.onRestart();
  }

  get results(): typeof this.lastResults {
    return this.lastResults;
  }
}
