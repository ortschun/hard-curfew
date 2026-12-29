import {
  AiDifficulty,
  ArenaMap,
  GameState,
  LaneId,
  MAX_AIR_UNITS,
  MAX_TEAM_UNITS,
  PlayMode,
  Team,
  UNIT_COSTS,
  UnitKind,
} from '../game/types';
import { EMBLEM, EYE, WORDMARK, tally } from './glyphs';
import { BREACH_AT } from './layout';
import { Radar } from './radar';

export interface HudCallbacks {
  onStartMatch: (mode: PlayMode) => void;
  onReturnTitle: () => void;
  onSetDifficulty?: (difficulty: AiDifficulty) => void;
  onToggleMute: () => boolean;
  onToggleMusic: () => boolean;
  onSpawnUnit: (team: Team, kind: UnitKind) => void;
  onPinLane: (team: Team, lane: LaneId) => void;
}

const TEAMS: readonly Team[] = ['blue', 'red'];
const LANES: Record<LaneId, string> = { west: 'WEST', center: 'CENTER', east: 'EAST' };
const HQ: Record<Team, string> = { blue: 'METRO HQ', red: 'SAINT CORE' };
const DEPLOY: readonly { kind: UnitKind; name: string; key: Record<Team, string> }[] = [
  { kind: 'tank', name: 'TANK', key: { blue: '1', red: '8' } },
  { kind: 'chopper', name: 'CHOP', key: { blue: '2', red: '9' } },
  { kind: 'dreadnought', name: 'DREAD', key: { blue: '3', red: '0' } },
];

/** Player-relative Left / Mid / Right lane slots (P2 faces South, so P2 Left = world East). */
const LANE_SLOTS: Record<Team, readonly { lane: LaneId; label: string; key: string }[]> = {
  blue: [
    { lane: 'west', label: 'LEFT', key: 'Z' },
    { lane: 'center', label: 'MID', key: 'X' },
    { lane: 'east', label: 'RIGHT', key: 'C' },
  ],
  red: [
    { lane: 'east', label: 'LEFT', key: 'I' },
    { lane: 'center', label: 'MID', key: 'O' },
    { lane: 'west', label: 'RIGHT', key: 'P' },
  ],
};

const KEYS = {
  p1: 'WASD move · F / G fire, missiles · Left Shift / E transform · 1 2 3 deploy · Z X C pin lane (auto-follows)',
  p2: 'Arrows move · K / L fire, missiles · Right Shift / ; transform · 8 9 0 deploy · I O P pin lane (auto-follows)',
  solo: 'WASD move · Mouse aim · LMB / RMB fire, missiles · Shift / E transform · 1 2 3 deploy · Z X C pin lane',
  tutorial: 'WASD move · Mouse aim · LMB / RMB fire, missiles · Shift / E transform · 1 2 3 deploy',
  pad: 'L-stick move · R-stick aim · R2 / L2 fire, missiles · L1 / Y transform · X A B deploy · D-pad L/U/R pin lane',
};

const clock = (t: number) =>
  `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** DOM writes that skip themselves when nothing changed: update() runs every frame. */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}
function setVar(el: HTMLElement, name: string, value: string): void {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}
function show(el: HTMLElement, visible: boolean): void {
  el.classList.toggle('hidden', !visible);
}

/** A player's corner panel with its parts looked up once. */
interface Panel {
  root: HTMLElement;
  mode: HTMLElement;
  units: HTMLElement;
  points: HTMLElement;
  bars: HTMLElement[];
  respawn: HTMLElement;
  toast: HTMLElement;
  lanesWrap: HTMLElement;
  lanes: { lane: LaneId; button: HTMLButtonElement; lock: HTMLElement }[];
  deploy: { kind: UnitKind; button: HTMLButtonElement }[];
}

export class GameHUD {
  private readonly panels: Record<Team, Panel>;
  private readonly radars: Record<Team, Radar>;
  private readonly muteBtn: HTMLButtonElement;
  private readonly bgmBtn: HTMLButtonElement;
  private lastPhase: GameState['phase'] | null = null;
  private lastPlayMode: PlayMode | null = null;
  private lastScore = '';

  constructor(private readonly root: HTMLElement, map: ArenaMap, private readonly callbacks: HudCallbacks) {
    root.innerHTML = this.markup();
    this.muteBtn = this.el('btn-mute');
    this.bgmBtn = this.el('btn-bgm');
    this.panels = { blue: this.bindPanel('blue'), red: this.bindPanel('red') };
    this.radars = { blue: new Radar(this.el('radar-blue'), map, 'blue'), red: new Radar(this.el('radar-red'), map, 'red') };
    this.wire();
  }

  private el<T extends HTMLElement>(id: string): T {
    return this.root.querySelector<T>(`#${id}`)!;
  }

  private markup(): string {
    const pill = (team: Team, name: string) => `
      <div class="team-pill ${team}">
        ${EMBLEM[team]}<span class="label">${name}</span>
        <span class="stat" id="outposts-${team}"></span><span class="marks" id="marks-${team}"></span>
      </div>`;
    const breach = (team: Team) => `
      <div class="breach ${team} hidden" id="breach-${team}">
        <i class="shade top"></i><i class="shade low"></i>
        <div class="breach-read"><b id="breach-text-${team}"></b><span>${HQ[team]}</span></div>
      </div>`;
    const card = (d: AiDifficulty, note: string) => `
      <button class="diff-btn" data-difficulty="${d}" aria-pressed="false">
        ${EYE[d]}<span><b>${d.toUpperCase()}</b><small>${note}</small></span>
      </button>`;

    return `
      <div class="hud-layer hidden" id="hud-layer">
        <div class="split-divider" id="split-divider"></div>
        ${breach('blue')}${breach('red')}

        <div class="top-bar">
          ${pill('blue', 'METRO')}
          <div class="center-clock">
            <span id="match-timer">00:00</span>
            <div class="clock-actions">
              <button class="mini-btn" id="btn-bgm" title="Toggle music (N)">BGM ON</button>
              <button class="mini-btn" id="btn-mute" title="Toggle audio (M)">SFX ON</button>
              <button class="mini-btn" id="btn-keys" title="Show controls">KEYS</button>
              <button class="mini-btn" id="btn-menu" title="Main menu (Esc)">MENU</button>
            </div>
          </div>
          ${pill('red', 'NULL SAINT')}
        </div>
        <div class="keys-strip hidden" id="keys-strip"></div>
        <div class="announce-banner" id="announce-banner"></div>

        <div class="tutorial-card hidden" id="tutorial-card">
          <div class="tut-head">
            <span class="tut-badge" id="tut-badge"></span>
            <button class="mini-btn" id="btn-skip-tut">SKIP</button>
          </div>
          <div class="tut-title" id="tut-title"></div>
          <div class="tut-inst" id="tut-inst"></div>
          <div class="tut-progress" id="tut-progress"></div>
          <div class="tut-hint" id="tut-hint"></div>
        </div>

        ${this.panelMarkup('blue')}${this.panelMarkup('red')}
        ${TEAMS.map((t) => `<canvas class="radar ${t}" id="radar-${t}" width="128" height="128"></canvas>`).join('')}
      </div>

      <div class="title-overlay" id="title-overlay">
        <div class="title-stack">
          <div class="lockup">
            ${WORDMARK}
            <div class="stuck-clock"><b>22:0<i>0</i></b><small>CURFEW</small></div>
          </div>
          <p class="tagline">Streets close. Mechs open.</p>
          <div class="modes">
            <button class="mode-btn primary" id="btn-start-tutorial"><b>Boot Camp (60s)</b><span>New here? Start with this</span></button>
            <button class="mode-btn" id="btn-start-split"><b>Couch 2P Split-Screen</b><span>One keyboard or two gamepads</span></button>
            <button class="mode-btn saint" id="btn-start-solo"><b>Solo vs NULL SAINT</b><span>You against the AI</span></button>
            <div class="difficulty" role="group" aria-label="NULL SAINT difficulty">
              ${card('rookie', 'One eye on you')}${card('veteran', 'Never blinks')}
            </div>
          </div>
          <button class="controls-toggle" id="btn-controls" aria-expanded="false" aria-controls="controls">CONTROLS</button>
          <span class="pads" id="pads"></span>
        </div>
        <dl class="controls hidden" id="controls">
          <dt class="c-blue">SOLO</dt><dd>${KEYS.solo}</dd>
          <dt class="c-blue">BOOT CAMP</dt><dd>${KEYS.tutorial}</dd>
          <dt class="c-blue">P1 · METRO</dt><dd>${KEYS.p1}</dd>
          <dt class="c-red">P2 · NULL SAINT</dt><dd>${KEYS.p2}</dd>
          <dt>GAMEPAD</dt><dd>${KEYS.pad}</dd>
        </dl>
      </div>

      <div class="end-overlay hidden" id="end-overlay">
        <div class="end-band">
          <div class="end-lane" id="end-lane"></div>
          <h1 id="end-headline"></h1>
          <p id="end-reason"></p>
          <div class="end-score" id="end-score"></div>
          <div class="end-stats" id="end-stats"></div>
          <div class="end-actions">
            <button class="rematch-btn" id="btn-rematch"></button>
            <button class="mini-btn" id="btn-end-secondary"></button>
          </div>
        </div>
      </div>`;
  }

  private panelMarkup(team: Team): string {
    const bar = (label: string, kind: string) => `<div class="bar-row"><span>${label}</span><div class="bar"><i class="fill ${kind}"></i></div></div>`;
    return `
      <div class="player-hud ${team}" id="panel-${team}">
        <div class="ph-toast hidden"></div>
        <div class="ph-header">
          <span class="ph-name">${team === 'blue' ? 'P1 · METRO' : 'P2 · NULL SAINT'}</span>
          <span class="ph-mode"></span>
          <span class="ph-units" title="Active units on field (2 slots reserved for Hovertanks)"></span>
          <span class="ph-points"><b></b> PTS</span>
        </div>
        ${bar('ARMOR', 'hp')}${bar('SHIELD', 'shield')}${bar('MISSILE', 'energy')}
        <div class="ph-respawn hidden"></div>
        <div class="ph-lanes" role="group" aria-label="Deployment lane">
          ${LANE_SLOTS[team]
            .map(
              ({ lane, label, key }) =>
                `<button class="lane-seg" data-lane="${lane}" title="Pin ${label} lane (${key}); tap again to auto-follow"><kbd>${key}</kbd><span>${label}</span><i class="pin-dot" aria-hidden="true"></i></button>`,
            )
            .join('')}
        </div>
        <div class="ph-deploy">
          ${DEPLOY.map(({ kind, name, key }) => `<button class="deploy-btn" data-spawn="${kind}"><kbd>${key[team]}</kbd>${name}<em>${UNIT_COSTS[kind]}</em></button>`).join('')}
        </div>
      </div>`;
  }

  private bindPanel(team: Team): Panel {
    const root = this.el(`panel-${team}`);
    const one = (selector: string) => root.querySelector<HTMLElement>(selector)!;
    const deploy = [...root.querySelectorAll<HTMLButtonElement>('[data-spawn]')].map((button) => {
      const kind = button.dataset.spawn as UnitKind;
      button.addEventListener('click', () => this.callbacks.onSpawnUnit(team, kind));
      return { kind, button };
    });
    const lanes = [...root.querySelectorAll<HTMLButtonElement>('[data-lane]')].map((button) => {
      const lane = button.dataset.lane as LaneId;
      button.addEventListener('click', () => this.callbacks.onPinLane(team, lane));
      return { lane, button, lock: button.querySelector<HTMLElement>('.pin-dot')! };
    });
    return {
      root,
      deploy,
      lanes,
      lanesWrap: one('.ph-lanes'),
      mode: one('.ph-mode'),
      units: one('.ph-units'),
      points: one('.ph-points b'),
      respawn: one('.ph-respawn'),
      toast: one('.ph-toast'),
      bars: [...root.querySelectorAll<HTMLElement>('.fill')],
    };
  }

  private wire(): void {
    const { callbacks } = this;
    const on = (id: string, fn: () => void) => this.el(id).addEventListener('click', fn);
    on('btn-start-tutorial', () => callbacks.onStartMatch('tutorial'));
    on('btn-start-split', () => callbacks.onStartMatch('split'));
    on('btn-start-solo', () => callbacks.onStartMatch('solo'));
    on('btn-menu', () => callbacks.onReturnTitle());
    on('btn-skip-tut', () => callbacks.onReturnTitle());
    on('btn-rematch', () => callbacks.onStartMatch(this.lastPlayMode === 'tutorial' ? 'split' : this.lastPlayMode ?? 'split'));
    on('btn-end-secondary', () => (this.lastPlayMode === 'tutorial' ? callbacks.onStartMatch('solo') : callbacks.onReturnTitle()));
    on('btn-mute', () => setText(this.muteBtn, callbacks.onToggleMute() ? 'SFX OFF' : 'SFX ON'));
    on('btn-bgm', () => setText(this.bgmBtn, callbacks.onToggleMusic() ? 'BGM OFF' : 'BGM ON'));
    on('btn-keys', () => this.el('keys-strip').classList.toggle('hidden'));
    on('btn-controls', () => {
      const hidden = this.el('controls').classList.toggle('hidden');
      this.el('btn-controls').setAttribute('aria-expanded', String(!hidden));
    });
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-difficulty]'))
      b.addEventListener('click', () => callbacks.onSetDifficulty?.(b.dataset.difficulty as AiDifficulty));
    // A clicked HUD button would otherwise keep focus and fire again on Space, which is a game key.
    this.el('hud-layer').addEventListener('click', () => (document.activeElement as HTMLElement | null)?.blur());
  }

  public update(state: GameState, gamepadCount: number): void {
    const { phase, playMode } = state;
    if (phase !== this.lastPhase || playMode !== this.lastPlayMode) {
      const over = phase === 'victory' || phase === 'defeat';
      if (over && phase !== this.lastPhase) this.fillEndScreen(state);
      this.lastPhase = phase;
      this.lastPlayMode = playMode;
      const split = playMode === 'split';
      this.root.classList.toggle('mode-split', split);
      this.root.classList.toggle('mode-tutorial', playMode === 'tutorial');
      show(this.el('title-overlay'), phase === 'title');
      show(this.el('end-overlay'), over);
      show(this.el('hud-layer'), phase === 'playing');
      show(this.el('split-divider'), split);
      show(this.panels.red.root, split);
      show(this.el('radar-red'), split);
      this.el('keys-strip').innerHTML = split
        ? `<span><b class="c-blue">P1</b> ${KEYS.p1}</span><span><b class="c-red">P2</b> ${KEYS.p2}</span>`
        : `<span>${playMode === 'tutorial' ? KEYS.tutorial : KEYS.solo}</span>`;
    }

    if (phase === 'title') {
      for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-difficulty]'))
        b.setAttribute('aria-pressed', String(b.dataset.difficulty === state.aiDifficulty));
      setText(this.el('pads'), gamepadCount ? `${gamepadCount} GAMEPAD${gamepadCount > 1 ? 'S' : ''} READY` : '');
      return;
    }
    if (phase !== 'playing') return;

    this.updateTopBar(state);
    this.updateTutorial(state);
    this.updateBreach(state);
    this.updatePanel(state, 'blue');
    this.radars.blue.draw(state);
    if (playMode === 'split') {
      this.updatePanel(state, 'red');
      this.radars.red.draw(state);
    }
  }

  private updateTopBar(state: GameState): void {
    setText(this.el('match-timer'), clock(state.time));
    for (const team of TEAMS) {
      const n = state.economy[team].outpostsOwned;
      setText(this.el(`outposts-${team}`), `${n} OUTPOST${n === 1 ? '' : 'S'}`);
    }
    const { blue, red } = state.sessionScore;
    const score = `${blue}:${red}`;
    if (score !== this.lastScore) {
      this.lastScore = score;
      for (const team of TEAMS) this.el(`marks-${team}`).innerHTML = tally(state.sessionScore[team]);
    }
    const banner = this.el('announce-banner');
    if (state.announcement) {
      setText(banner, state.announcement.text);
      banner.dataset.tone = state.announcement.tone;
    }
    banner.classList.toggle('visible', !!state.announcement);
  }

  private updateTutorial({ tutorial }: GameState): void {
    show(this.el('tutorial-card'), !!tutorial);
    if (!tutorial) return;
    setText(this.el('tut-badge'), `METRO BOOT CAMP · ${tutorial.stepIndex + 1} / ${tutorial.totalSteps}`);
    setText(this.el('tut-title'), tutorial.title);
    setText(this.el('tut-inst'), tutorial.instruction);
    setText(this.el('tut-progress'), tutorial.progressText);
    setText(this.el('tut-hint'), tutorial.hint);
  }

  /**
   * The curfew lines close on whoever is about to lose their HQ.
   * In Solo/Boot Camp, your own HQ threat ALWAYS wins the alert slot so your attack never hides an imminent loss.
   */
  private updateBreach(state: GameState): void {
    const threat = { blue: state.blueBaseThreat, red: state.redBaseThreat };
    const dist = { blue: state.blueBreachDist, red: state.redBreachDist };
    for (const team of TEAMS) {
      const yields = state.playMode !== 'split' && team === 'red' && threat.blue > BREACH_AT;
      const visible = threat[team] > BREACH_AT && !yields;
      const el = this.el(`breach-${team}`);
      show(el, visible);
      if (!visible) continue;
      setVar(el, '--close', ((threat[team] - BREACH_AT) / (1 - BREACH_AT)).toFixed(3));
      const d = dist[team];
      setText(this.el(`breach-text-${team}`), d === null ? 'BREACH' : `BREACH · ${d}m`);
    }
  }

  private updatePanel(state: GameState, team: Team): void {
    const p = this.panels[team];
    const mech = team === 'blue' ? state.blueMech : state.redMech;
    const econ = state.economy[team];
    setText(p.mode, mech.mode === 'hover' ? 'HOVER' : 'WALKER');
    p.mode.classList.toggle('is-hover', mech.mode === 'hover');
    setText(p.units, `${econ.activeUnits}/${MAX_TEAM_UNITS}`);
    p.units.classList.toggle('near-cap', econ.activeUnits >= MAX_AIR_UNITS && econ.activeUnits < MAX_TEAM_UNITS);
    p.units.classList.toggle('at-cap', econ.activeUnits >= MAX_TEAM_UNITS);
    setText(p.points, String(econ.points));
    [mech.hp / mech.maxHp, mech.shield / mech.maxShield, mech.energy / mech.maxEnergy]
      .forEach((v, i) => setVar(p.bars[i], '--v', Math.max(0, v).toFixed(3)));

    const laneLocked = state.playMode === 'tutorial';
    show(p.lanesWrap, !laneLocked);
    for (const seg of p.lanes) {
      const active = econ.activeLane === seg.lane;
      const pinned = active && econ.lanePinned;
      seg.button.classList.toggle('active', active);
      seg.button.classList.toggle('pinned', pinned);
      seg.button.disabled = laneLocked;
      setText(seg.lock, pinned ? 'LOCK' : '');
    }

    show(p.respawn, !mech.alive);
    if (!mech.alive) setText(p.respawn, `REBUILDING · ${Math.ceil(mech.respawnTimer)}s`);

    show(p.toast, Boolean(econ.deployNotice));
    p.toast.classList.toggle('stacked', !mech.alive);
    if (econ.deployNotice) setText(p.toast, econ.deployNotice.text);

    const locked = state.playMode === 'tutorial' && (state.tutorial?.stepIndex ?? 0) < 3;
    for (const { kind, button } of p.deploy) {
      const ready = !locked && econ.points >= UNIT_COSTS[kind];
      const capped =
        econ.activeUnits >= MAX_TEAM_UNITS ||
        (kind !== 'tank' && econ.activeAirUnits >= MAX_AIR_UNITS);
      button.disabled = !ready;
      button.classList.toggle('capped', ready && capped);
      button.classList.toggle('tutorial-highlight', team === 'blue' && state.tutorial?.highlightDeploy === kind);
    }
  }

  private fillEndScreen(state: GameState): void {
    const text = (id: string, value: string) => setText(this.el(id), value);
    const tutorial = state.playMode === 'tutorial';
    const winner: Team = state.winner ?? 'blue';
    this.el('end-overlay').dataset.winner = winner;
    this.el('btn-rematch').innerHTML = tutorial ? 'COUCH 2P SPLIT-SCREEN' : '<kbd>[R]</kbd> REMATCH';
    text('btn-end-secondary', tutorial ? 'SOLO VS NULL SAINT' : 'MODE SELECT');
    show(this.el('end-score'), !tutorial);
    show(this.el('end-stats'), !tutorial);
    if (tutorial) {
      text('end-lane', 'BOOT CAMP COMPLETE');
      text('end-headline', 'YOU ARE CLEARED');
      text('end-reason', 'Transform, capture, lock on, escort. That is the whole job. Now find someone to beat.');
      return;
    }
    text('end-lane', state.winningLane ? `${LANES[state.winningLane]} LANE BREAKTHROUGH` : 'BREAKTHROUGH');
    text('end-headline', winner === 'blue' ? 'METRO WINS' : 'NULL SAINT WINS');
    text('end-reason', state.winReason ?? '');
    this.el('end-score').innerHTML = TEAMS.map((team) =>
      `<div class="${team}">${EMBLEM[team]}${tally(state.sessionScore[team]) || '<span class="tally-count">0</span>'}</div>`).join('');
    const stat = (label: string, value: string | number) => `<div><b>${value}</b><span>${label}</span></div>`;
    this.el('end-stats').innerHTML = [
      stat('TIME', clock(state.time)),
      stat('METRO KILLS', state.blueMech.kills), stat('METRO UNITS', state.economy.blue.unitsSpawned),
      stat('SAINT KILLS', state.redMech.kills), stat('SAINT UNITS', state.economy.red.unitsSpawned),
    ].join('');
  }
}
