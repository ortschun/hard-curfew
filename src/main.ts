/// <reference types="vite/client" />
import './ui/styles.css';
import { SoundEngine } from './audio/sfx';
import { NullSaintAI } from './game/ai';
import { BreakthroughEngine } from './game/engine';
import { InputController } from './game/input';
import { createIdleInput, TutorialController } from './game/tutorial';
import { AiDifficulty, PlayMode } from './game/types';
import { GameHUD } from './ui/hud';
import { createGameRenderer } from './visuals';

const DIFFICULTY_STORAGE_KEY = 'hard_curfew_ai_difficulty';

function loadSavedDifficulty(): AiDifficulty {
  try {
    const raw = window.localStorage.getItem(DIFFICULTY_STORAGE_KEY);
    return raw === 'veteran' ? 'veteran' : 'rookie';
  } catch {
    return 'rookie';
  }
}

function saveDifficulty(difficulty: AiDifficulty): void {
  try {
    window.localStorage.setItem(DIFFICULTY_STORAGE_KEY, difficulty);
  } catch {
    // Storage disabled or private browsing
  }
}

async function bootstrap(): Promise<void> {
  const viewportEl = document.getElementById('viewport');
  const hudEl = document.getElementById('hud');
  if (!viewportEl || !hudEl) throw new Error('Missing #viewport or #hud root elements');

  const initialDifficulty = loadSavedDifficulty();
  const engine = new BreakthroughEngine('split', initialDifficulty);
  const ai = new NullSaintAI(initialDifficulty);
  const tutorial = new TutorialController();
  const input = new InputController();
  const audio = new SoundEngine();
  const renderer = createGameRenderer();

  await renderer.init(viewportEl, engine.map);

  let activeSessionMode: PlayMode | null = null;

  const setDifficulty = (difficulty: AiDifficulty) => {
    const validated: AiDifficulty = difficulty === 'veteran' ? 'veteran' : 'rookie';
    saveDifficulty(validated);
    ai.setDifficulty(validated);
    engine.setAiDifficulty(validated);
  };

  const startMatch = (mode: PlayMode) => {
    audio.unlock();
    audio.cancelVictory();
    if (activeSessionMode !== null && activeSessionMode !== mode) {
      engine.resetSessionScore();
    }
    activeSessionMode = mode;
    input.resetPending();
    ai.reset();
    tutorial.reset();
    engine.startMatch(mode);
    if (mode === 'tutorial') {
      tutorial.setupMatch(engine);
      tutorial.update(engine);
    }
  };

  const returnToTitle = () => {
    audio.cancelVictory();
    input.resetPending();
    ai.reset();
    tutorial.reset();
    engine.setTitleMode(engine.state.playMode === 'tutorial' ? 'split' : engine.state.playMode);
  };

  const hud = new GameHUD(hudEl, engine.map, {
    onStartMatch: startMatch,
    onReturnTitle: returnToTitle,
    onSetDifficulty: setDifficulty,
    onToggleMute: () => {
      audio.unlock();
      return audio.toggleMute();
    },
    onToggleMusic: () => {
      audio.unlock();
      return audio.toggleMusic();
    },
    onSpawnUnit: (team, kind) => {
      audio.unlock();
      input.requestSpawn(team, kind);
    },
    onPinLane: (team, lane) => {
      audio.unlock();
      input.requestLanePin(team, lane);
    },
  });

  // Bulletproof browser AudioContext unlock on any user gesture or tab focus return
  const unlockOnGesture = () => audio.unlock();
  window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
  window.addEventListener('keydown', unlockOnGesture, { passive: true });
  window.addEventListener('focus', unlockOnGesture, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') audio.unlock();
  });

  // Global quick shortcuts: M = SFX mute, N = Music mute, Escape = menu, R = instant rematch on match end
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

    if (e.code === 'KeyM') {
      audio.unlock();
      const muted = audio.toggleMute();
      const btn = document.getElementById('btn-mute');
      if (btn) btn.textContent = muted ? 'SFX OFF' : 'SFX ON';
    } else if (e.code === 'KeyN') {
      audio.unlock();
      const musicMuted = audio.toggleMusic();
      const btn = document.getElementById('btn-bgm');
      if (btn) btn.textContent = musicMuted ? 'BGM OFF' : 'BGM ON';
    } else if (e.code === 'Escape' && engine.state.phase === 'playing') {
      returnToTitle();
    } else if (
      e.code === 'KeyR' &&
      (engine.state.phase === 'victory' || engine.state.phase === 'defeat') &&
      engine.state.playMode !== 'tutorial'
    ) {
      startMatch(engine.state.playMode);
    }
  });

  // Dev-only debug handle (tree-shaken out of production builds)
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__HARD_CURFEW__ = {
      engine,
      ai,
      tutorial,
      start: startMatch,
      setDifficulty,
      returnToTitle,
    };
  }

  let lastTime = performance.now();

  const frame = (now: number) => {
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    const simDt = engine.consumeHitStop(dt);
    let events = [] as ReturnType<BreakthroughEngine['drainEvents']>;

    if (simDt > 0) {
      const rawBlue = input.sampleBlue(engine.state, engine.state.playMode, renderer);
      const blueInput =
        engine.state.playMode === 'tutorial'
          ? tutorial.filterBlueInput(engine, rawBlue)
          : rawBlue;

      const redInput =
        engine.state.playMode === 'split'
          ? input.sampleRed(engine.state)
          : engine.state.playMode === 'solo'
            ? ai.computeInput(engine.state, simDt)
            : createIdleInput();

      events = engine.step(simDt, blueInput, redInput);
      if (engine.state.playMode === 'tutorial') {
        tutorial.update(engine);
        const tutEvents = engine.drainEvents();
        if (tutEvents.length > 0) events.push(...tutEvents);
      }
    }

    audio.processEvents(events, engine.state);
    audio.updateContinuous(engine.state, dt);
    renderer.render(engine.state, events, dt);
    hud.update(engine.state, input.getConnectedGamepadCount());

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

void bootstrap();
