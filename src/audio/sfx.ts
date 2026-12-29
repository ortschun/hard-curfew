import { FxEvent, GameState, Owner, ProjectileKind, Team } from '../game/types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

interface HoverVoice {
  osc: OscillatorNode;
  sub: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode;
}

// 4-bar dark 2098 D-minor / Phrygian progression (roots in MIDI: D2, Bb1, C2, A1)
const BAR_ROOTS = [38, 34, 36, 33];
// 16th-note driving bass offsets (semitones above bar root)
const BASS_PATTERN = [0, 0, 12, 0, 0, 7, 12, 0, 0, 0, 12, 7, 10, 0, 7, 0];
// Dark cyberpunk arpeggio notes per bar (MIDI)
const ARP_CHORDS: readonly number[][] = [
  [62, 65, 69, 74, 72, 69, 65, 69], // Dm
  [58, 62, 65, 70, 69, 65, 62, 65], // Bb
  [60, 64, 67, 72, 70, 67, 64, 67], // C
  [57, 61, 64, 69, 67, 64, 61, 64], // A
];

const STEP_DURATION = 0.125; // 120 BPM 16th notes

/**
 * 100% pure-code Web Audio spatial soundscape & procedural 2098 dark synthwave soundtrack.
 * Features:
 * - Procedural reactive 120 BPM dark synthwave/industrial soundtrack (kick, snare, hats, bassline, arp)
 *   that escalates dynamically during combat & Curfew Breaches, with independent BGM mute (N)
 * - Master gain + DynamicsCompressor + subtle saturation bus so SFX punch clearly on laptop speakers
 * - Per-team stereo panning in split-screen and world-X spatial panning in solo/tutorial
 * - Independent per-(team, weapon) shot rate limiters so P1 never mutes P2
 * - Layered chunky rotary cannon, missiles, metallic footsteps, hover turbines, 3-stage transform
 * - Dramatic cancellable victory sequence (cut to silence -> sub-drop -> siren -> curfew slam)
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private victoryBus: GainNode | null = null;
  private duckBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private driveCurve: Float32Array<ArrayBuffer> | null = null;

  private rainGain: GainNode | null = null;
  private droneGain: GainNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private hoverVoices: Record<Team, HoverVoice | null> = { blue: null, red: null };

  private lastShotByKey = new Map<string, number>();
  private lastNoiseBurstAt = 0;
  private lastLightHitAt = 0;
  private sfxThisFrame = 0;
  private lastStepIndex: Record<Team, number> = { blue: 0, red: 0 };
  private victoryNodes: AudioScheduledSourceNode[] = [];
  private victorySilenceUntil = 0;

  // Lookahead step-sequencer state for procedural BGM
  private nextStepTime = 0;
  private stepIndex = 0;
  private recentCombatEnergy = 0;

  public muted = false;
  public musicMuted = false;

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      let ctx: AudioContext;
      try {
        ctx = new AudioCtx();
      } catch {
        return;
      }
      this.ctx = ctx;
      this.noiseBuffer = this.buildNoiseBuffer(ctx);
      this.driveCurve = this.buildDriveCurve(2.2);

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.knee.value = 16;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.14;

      const master = ctx.createGain();
      master.gain.value = 0.96;

      const sfxBus = ctx.createGain();
      sfxBus.gain.value = this.muted ? 0 : 1.0;

      const musicBus = ctx.createGain();
      musicBus.gain.value = this.musicMuted ? 0 : 0.44;

      const victoryBus = ctx.createGain();
      victoryBus.gain.value = this.muted ? 0 : 1.0;

      const duckBus = ctx.createGain();
      duckBus.gain.value = 1.0;

      const ambientBus = ctx.createGain();
      ambientBus.gain.value = 1.0;

      // Priority hits & explosions route to sfxBus; routine fire & ambience route through duckBus;
      // musicBus runs in parallel so players can toggle BGM independently; victoryBus cuts sfx/music cleanly.
      duckBus.connect(sfxBus);
      ambientBus.connect(duckBus);
      sfxBus.connect(compressor);
      musicBus.connect(compressor);
      victoryBus.connect(compressor);
      compressor.connect(master);
      master.connect(ctx.destination);

      this.masterGain = master;
      this.sfxBus = sfxBus;
      this.musicBus = musicBus;
      this.victoryBus = victoryBus;
      this.duckBus = duckBus;
      this.ambientBus = ambientBus;

      this.initAmbientBed(ctx);
      this.hoverVoices.blue = this.initHoverVoice(ctx, -0.35);
      this.hoverVoices.red = this.initHoverVoice(ctx, 0.35);
      this.nextStepTime = ctx.currentTime + 0.06;
    }

    if (this.ctx && this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (this.sfxBus) {
        this.sfxBus.gain.cancelScheduledValues(now);
        this.sfxBus.gain.setTargetAtTime(this.muted ? 0 : 1.0, now, 0.02);
      }
      if (this.victoryBus) {
        this.victoryBus.gain.cancelScheduledValues(now);
        this.victoryBus.gain.setTargetAtTime(this.muted ? 0 : 1.0, now, 0.02);
      }
    }
    return this.muted;
  }

  public toggleMusic(): boolean {
    this.musicMuted = !this.musicMuted;
    if (this.ctx && this.musicBus) {
      const now = this.ctx.currentTime;
      this.musicBus.gain.cancelScheduledValues(now);
      this.musicBus.gain.setTargetAtTime(this.musicMuted ? 0 : 0.44, now, 0.04);
    }
    return this.musicMuted;
  }

  public cancelVictory(): void {
    const nodes = this.victoryNodes;
    this.victoryNodes = [];
    for (const node of nodes) {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.victorySilenceUntil = 0;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (this.sfxBus) {
        this.sfxBus.gain.cancelScheduledValues(now);
        this.sfxBus.gain.setTargetAtTime(this.muted ? 0 : 1.0, now, 0.04);
      }
      if (this.ambientBus) {
        this.ambientBus.gain.cancelScheduledValues(now);
        this.ambientBus.gain.setTargetAtTime(1.0, now, 0.06);
      }
      if (this.musicBus) {
        this.musicBus.gain.cancelScheduledValues(now);
        this.musicBus.gain.setTargetAtTime(this.musicMuted ? 0 : 0.44, now, 0.08);
      }
    }
  }

  public processEvents(events: FxEvent[], state: GameState): void {
    if (!this.ctx || this.ctx.state !== 'running') return;

    if (events.length > 0) {
      this.recentCombatEnergy = clamp(this.recentCombatEnergy + events.length * 0.08, 0, 1);
    }

    const victoryEvent = events.find((e): e is Extract<FxEvent, { type: 'victory' }> => e.type === 'victory');
    if (victoryEvent) {
      this.playVictorySequence(victoryEvent.winner);
      return;
    }

    if (this.muted) return;

    this.sfxThisFrame = 0;
    for (const ev of events) {
      switch (ev.type) {
        case 'muzzle':
          if (this.sfxThisFrame < 5) {
            this.sfxThisFrame++;
            this.playShot(ev.kind, ev.team, this.panFor(ev.team, ev.x, state));
          }
          break;
        case 'transform':
          this.playTransform(ev.toMode === 'hover', this.panFor(ev.team, ev.x, state));
          break;
        case 'explosion':
          if (ev.scale >= 1.5 || this.sfxThisFrame < 6) {
            this.sfxThisFrame++;
            this.playExplosion(ev.scale, this.panFor(ev.team ?? 'neutral', ev.x, state));
          }
          break;
        case 'death':
          this.playExplosion(2.6, this.panFor(ev.team, ev.x, state));
          break;
        case 'hit':
          if (ev.heavy || this.sfxThisFrame < 4) {
            this.sfxThisFrame++;
            this.playHit(Boolean(ev.heavy), this.panFor(ev.team, ev.x, state));
          }
          break;
        case 'capture_tick':
          this.playCaptureTick(ev.progress, this.panFor(ev.team, ev.x, state));
          break;
        case 'capture':
          this.playCapture(ev.owner, ev.previousOwner, this.panFor(ev.owner, ev.x, state));
          break;
        case 'spawn':
          this.playSpawn(ev.kind === 'dreadnought', this.panFor(ev.team, ev.x, state));
          break;
        case 'base_alarm':
          this.playAlarm(ev.intensity, this.panFor(ev.team, 0, state));
          break;
        case 'victory':
          this.playVictorySequence(ev.winner);
          break;
      }
    }
  }

  public updateContinuous(state: GameState, dt: number): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const isPlaying = state.phase === 'playing';
    const inVictorySilence = now < this.victorySilenceUntil;
    this.recentCombatEnergy = Math.max(0, this.recentCombatEnergy - dt * 0.28);

    // 1. Rain + dark 2098 pad bed
    const threat = Math.max(state.blueBaseThreat, state.redBaseThreat);
    if (this.rainGain && this.droneGain && this.droneFilter) {
      const targetRain = this.muted || inVictorySilence ? 0 : isPlaying ? 0.052 : 0.042;
      const targetDrone = this.muted || inVictorySilence ? 0 : isPlaying ? 0.055 + threat * 0.035 : 0.04;
      this.rainGain.gain.setTargetAtTime(targetRain, now, 0.14);
      this.droneGain.gain.setTargetAtTime(targetDrone, now, 0.16);
      this.droneFilter.frequency.setTargetAtTime(145 + threat * 150, now, 0.18);
    }

    // 2. Procedural 2098 dark synthwave soundtrack lookahead scheduler
    if (!this.musicMuted && !inVictorySilence && state.phase !== 'victory' && state.phase !== 'defeat') {
      if (this.nextStepTime < now - 0.15 || this.nextStepTime > now + 0.5) {
        this.nextStepTime = now + 0.04;
      }
      while (this.nextStepTime < now + 0.14) {
        this.scheduleMusicStep(this.nextStepTime, this.stepIndex, isPlaying, threat, this.recentCombatEnergy);
        this.nextStepTime += STEP_DURATION;
        this.stepIndex = (this.stepIndex + 1) % 64;
      }
    } else {
      this.nextStepTime = now + 0.08;
    }

    // Self-heal buses if a prior fade or browser interruption left them silent while unmuted
    if (!inVictorySilence) {
      if (!this.muted && this.sfxBus && this.sfxBus.gain.value < 0.05) {
        this.sfxBus.gain.setTargetAtTime(1.0, now, 0.04);
      }
      if (!this.musicMuted && this.musicBus && this.musicBus.gain.value < 0.05) {
        this.musicBus.gain.setTargetAtTime(0.44, now, 0.06);
      }
    }

    // 3. Walker footsteps synced to walkCycle + velocity-modulated hover turbines
    const mechs: Array<{ team: Team; active: boolean }> = [
      { team: 'blue', active: isPlaying && state.blueMech.alive },
      { team: 'red', active: isPlaying && state.redMech.alive && state.playMode !== 'tutorial' },
    ];

    for (const { team, active } of mechs) {
      const mech = team === 'blue' ? state.blueMech : state.redMech;
      const speed = Math.hypot(mech.vx, mech.vz);
      const pan = this.panFor(team, mech.x, state);

      const stepIdx = Math.floor(mech.walkCycle / Math.PI);
      if (active && mech.mode === 'walker' && mech.transformProgress < 0.35 && speed > 2.2) {
        if (stepIdx !== this.lastStepIndex[team]) {
          this.lastStepIndex[team] = stepIdx;
          if (!this.muted && !inVictorySilence) {
            this.playFootstep(pan, mech.inCanal, state.playMode === 'solo' && team === 'red' ? 0.5 : 1.0);
          }
        }
      } else {
        this.lastStepIndex[team] = stepIdx;
      }

      const hv = this.hoverVoices[team];
      if (hv) {
        const hoverFactor = active ? clamp((mech.transformProgress - 0.35) / 0.65, 0, 1) : 0;
        const speedNorm = clamp(speed / 27.5, 0, 1);
        const distAtten =
          state.playMode === 'split'
            ? 1.0
            : team === 'blue'
              ? 1.0
              : clamp(1 - Math.hypot(mech.x - state.blueMech.x, mech.z - state.blueMech.z) / 55, 0, 0.55);
        const targetVol = this.muted || inVictorySilence ? 0 : hoverFactor * (0.055 + speedNorm * 0.068) * distAtten;
        hv.gain.gain.setTargetAtTime(targetVol, now, 0.06);
        hv.osc.frequency.setTargetAtTime(92 + speedNorm * 88, now, 0.06);
        hv.sub.frequency.setTargetAtTime(46 + speedNorm * 32, now, 0.06);
        hv.filter.frequency.setTargetAtTime(320 + speedNorm * 560, now, 0.07);
        hv.panner.pan.setTargetAtTime(pan, now, 0.05);
      }
    }
  }

  private scheduleMusicStep(
    time: number,
    step: number,
    isPlaying: boolean,
    threat: number,
    combatEnergy: number,
  ): void {
    if (!this.ctx || !this.musicBus) return;
    const ctx = this.ctx;
    const bar = Math.floor(step / 16) % BAR_ROOTS.length;
    const stepInBar = step % 16;
    const rootMidi = BAR_ROOTS[bar];
    const intensity = isPlaying ? clamp(0.35 + combatEnergy * 0.45 + threat * 0.55, 0.35, 1) : 0.15;

    // 1. Driving 16th-note cyberpunk bassline (8th pulses on title, full 16ths in match)
    if (isPlaying || stepInBar % 2 === 0) {
      const bassMidi = rootMidi + BASS_PATTERN[stepInBar];
      const osc = ctx.createOscillator();
      const sub = ctx.createOscillator();
      const filt = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      sub.type = 'triangle';
      const hz = midiToHz(bassMidi);
      osc.frequency.setValueAtTime(hz, time);
      sub.frequency.setValueAtTime(hz * 0.5, time);

      filt.type = 'lowpass';
      const baseCut = isPlaying ? 420 + intensity * 680 : 260;
      filt.frequency.setValueAtTime(baseCut * 1.45, time);
      filt.frequency.exponentialRampToValueAtTime(baseCut * 0.55, time + STEP_DURATION * 0.9);
      filt.Q.value = 3.2;

      const accent = stepInBar % 4 === 0 ? 1.15 : 0.85;
      const vol = (isPlaying ? 0.22 : 0.13) * accent;
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(vol, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, time + STEP_DURATION * 0.92);

      osc.connect(filt);
      sub.connect(filt);
      filt.connect(gain);
      gain.connect(this.musicBus);
      this.disconnectOnEnd(osc, [osc, sub, filt, gain]);
      osc.start(time);
      sub.start(time);
      osc.stop(time + STEP_DURATION);
      sub.stop(time + STEP_DURATION);
    }

    // 2. Dark synth arpeggio (every 8th note, brightens in combat & breach)
    if (stepInBar % 2 === 0) {
      const arpNotes = ARP_CHORDS[bar];
      const note = arpNotes[(stepInBar / 2) % arpNotes.length] + (threat > 0.35 ? 12 : 0);
      const osc = ctx.createOscillator();
      const filt = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(midiToHz(note), time);

      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(750 + intensity * 1700, time);
      filt.Q.value = 1.8;

      const vol = isPlaying ? 0.075 + intensity * 0.065 : 0.065;
      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(vol, time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, time + STEP_DURATION * 1.85);

      osc.connect(filt);
      filt.connect(gain);
      gain.connect(this.musicBus);
      this.disconnectOnEnd(osc, [osc, filt, gain]);
      osc.start(time);
      osc.stop(time + STEP_DURATION * 1.9);
    }

    if (!isPlaying) return;

    // 3. Punchy 4-on-the-floor kick drum
    if (stepInBar % 4 === 0 || (threat > 0.45 && stepInBar === 14)) {
      const kick = ctx.createOscillator();
      const gain = ctx.createGain();
      kick.type = 'sine';
      kick.frequency.setValueAtTime(145, time);
      kick.frequency.exponentialRampToValueAtTime(42, time + 0.095);
      gain.gain.setValueAtTime(0.42, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
      kick.connect(gain);
      gain.connect(this.musicBus);
      this.disconnectOnEnd(kick, [kick, gain]);
      kick.start(time);
      kick.stop(time + 0.14);
    }

    // 4. Gated synthwave snare on beats 2 & 4
    if ((stepInBar === 4 || stepInBar === 12) && this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = 1850;
      filt.Q.value = 0.9;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.24, time);
      nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.14);
      noise.connect(filt);
      filt.connect(nGain);
      nGain.connect(this.musicBus);
      this.disconnectOnEnd(noise, [noise, filt, nGain]);
      noise.start(time);
      noise.stop(time + 0.15);

      const body = ctx.createOscillator();
      const bGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(210, time);
      body.frequency.exponentialRampToValueAtTime(95, time + 0.075);
      bGain.gain.setValueAtTime(0.2, time);
      bGain.gain.exponentialRampToValueAtTime(0.001, time + 0.085);
      body.connect(bGain);
      bGain.connect(this.musicBus);
      this.disconnectOnEnd(body, [body, bGain]);
      body.start(time);
      body.stop(time + 0.09);
    }

    // 5. Crisp hi-hats (offbeats normally, full 16ths during breach/heavy combat)
    const playHat = stepInBar % 2 === 1 || threat > 0.25 || combatEnergy > 0.55;
    if (playHat && this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 6800;
      const hGain = ctx.createGain();
      const open = stepInBar % 4 === 2;
      hGain.gain.setValueAtTime(open ? 0.095 : 0.055, time);
      hGain.gain.exponentialRampToValueAtTime(0.001, time + (open ? 0.075 : 0.032));
      noise.connect(hp);
      hp.connect(hGain);
      hGain.connect(this.musicBus);
      this.disconnectOnEnd(noise, [noise, hp, hGain]);
      noise.start(time);
      noise.stop(time + (open ? 0.085 : 0.04));
    }
  }

  private disconnectOnEnd(source: AudioScheduledSourceNode, nodes: AudioNode[]): void {
    source.onended = () => {
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          // Already disconnected
        }
      }
    };
  }

  private panFor(owner: Owner, worldX: number, state: GameState): number {
    if (state.playMode === 'split') {
      if (owner === 'blue') return -0.38;
      if (owner === 'red') return 0.38;
      return 0;
    }
    return clamp((worldX - state.blueMech.x) / 36, -0.68, 0.68);
  }

  private connectPanned(
    node: AudioNode,
    pan: number,
    priority = false,
    source?: AudioScheduledSourceNode,
  ): StereoPannerNode | null {
    if (!this.ctx || !this.sfxBus || !this.duckBus) return null;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    node.connect(panner);
    panner.connect(priority ? this.sfxBus : this.duckBus);
    if (source) {
      source.onended = () => {
        try {
          node.disconnect();
          panner.disconnect();
        } catch {
          // Already disconnected
        }
      };
    }
    return panner;
  }

  private connectDriven(
    node: AudioNode,
    pan: number,
    priority = false,
    source?: AudioScheduledSourceNode,
  ): void {
    if (!this.ctx || !this.driveCurve) {
      this.connectPanned(node, pan, priority, source);
      return;
    }
    const shaper = this.ctx.createWaveShaper();
    shaper.curve = this.driveCurve;
    shaper.oversample = 'none';
    node.connect(shaper);
    const panner = this.connectPanned(shaper, pan, priority);
    if (source) {
      source.onended = () => {
        try {
          node.disconnect();
          shaper.disconnect();
          panner?.disconnect();
        } catch {
          // Already disconnected
        }
      };
    }
  }

  private duckMix(strength: number, duration: number): void {
    if (!this.ctx || !this.duckBus) return;
    const now = this.ctx.currentTime;
    const floor = clamp(1 - strength, 0.38, 0.9);
    this.duckBus.gain.cancelScheduledValues(now);
    this.duckBus.gain.setValueAtTime(this.duckBus.gain.value, now);
    this.duckBus.gain.linearRampToValueAtTime(floor, now + 0.018);
    this.duckBus.gain.exponentialRampToValueAtTime(1.0, now + duration);
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = ctx.sampleRate * 2.0;
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  private buildDriveCurve(amount: number): Float32Array<ArrayBuffer> {
    // Odd length with symmetric endpoints so the center index maps exact 0 -> 0 (zero DC offset).
    const n = 257;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    for (let i = 0; i < n; i++) {
      const x = (2 * i) / (n - 1) - 1;
      curve[i] = Math.tanh(x * amount);
    }
    return curve;
  }

  private initAmbientBed(ctx: AudioContext): void {
    if (!this.noiseBuffer || !this.ambientBus) return;

    const rain = ctx.createBufferSource();
    rain.buffer = this.noiseBuffer;
    rain.loop = true;

    const rainBp = ctx.createBiquadFilter();
    rainBp.type = 'bandpass';
    rainBp.frequency.value = 1850;
    rainBp.Q.value = 0.7;

    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;

    rain.connect(rainBp);
    rainBp.connect(rainGain);
    rainGain.connect(this.ambientBus);
    rain.start();
    this.rainGain = rainGain;

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.value = 73.42; // D2

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 110.0; // A2

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 160;
    filter.Q.value = 2.0;

    const droneGain = ctx.createGain();
    droneGain.gain.value = 0;

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(droneGain);
    droneGain.connect(this.ambientBus);
    osc1.start();
    osc2.start();

    this.droneFilter = filter;
    this.droneGain = droneGain;
  }

  private initHoverVoice(ctx: AudioContext, initialPan: number): HoverVoice | null {
    if (!this.ambientBus) return null;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 96;

    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = 48;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    const panner = ctx.createStereoPanner();
    panner.pan.value = initialPan;

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(this.ambientBus);

    osc.start();
    sub.start();
    return { osc, sub, filter, gain, panner };
  }

  private playShot(kind: ProjectileKind, team: Team, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const key = `${team}:${kind}`;
    const minInterval = kind === 'missile' ? 0.03 : kind === 'autocannon' ? 0.048 : 0.055;
    const prev = this.lastShotByKey.get(key) ?? 0;
    if (now - prev < minInterval) return;
    this.lastShotByKey.set(key, now);

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.connect(gain);

    if (kind === 'autocannon') {
      // Chunky rotary mech cannon: driven mid-low punch + sharp mechanical transient
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(320 + Math.random() * 40, now);
      osc.frequency.exponentialRampToValueAtTime(78, now + 0.075);
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.082);
      this.connectDriven(gain, pan, false, osc);
      osc.start(now);
      osc.stop(now + 0.088);
      this.playNoiseBurst(0.042, 2400, 0.16, pan, false);
    } else if (kind === 'plasma' || kind === 'turret_bolt') {
      osc.type = 'sawtooth';
      const base = kind === 'plasma' ? (team === 'blue' ? 760 : 640) : 520;
      osc.frequency.setValueAtTime(base + Math.random() * 45, now);
      osc.frequency.exponentialRampToValueAtTime(170, now + 0.088);
      gain.gain.setValueAtTime(0.19, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      this.connectPanned(gain, pan, false, osc);
      osc.start(now);
      osc.stop(now + 0.1);
      this.playNoiseBurst(0.028, 3400, 0.08, pan, false);
    } else if (kind === 'missile') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(380, now);
      osc.frequency.exponentialRampToValueAtTime(105, now + 0.25);
      gain.gain.setValueAtTime(0.26, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      this.connectDriven(gain, pan, true, osc);
      osc.start(now);
      osc.stop(now + 0.29);
      this.playNoiseBurst(0.26, 1900, 0.22, pan, true);
    } else {
      // Dreadnought heavy plasma cannon
      osc.type = 'square';
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.24);
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      this.connectDriven(gain, pan, true, osc);
      osc.start(now);
      osc.stop(now + 0.27);
      this.playNoiseBurst(0.14, 1100, 0.2, pan, true);
    }
  }

  /** 3-stage hydraulic transform: metallic clunk -> servo whine -> lock-in thud */
  private playTransform(toHover: boolean, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    const clunk = this.ctx.createOscillator();
    const clunkGain = this.ctx.createGain();
    clunk.type = 'square';
    clunk.frequency.setValueAtTime(toHover ? 180 : 230, now);
    clunk.frequency.exponentialRampToValueAtTime(68, now + 0.055);
    clunkGain.gain.setValueAtTime(0.24, now);
    clunkGain.gain.exponentialRampToValueAtTime(0.001, now + 0.062);
    clunk.connect(clunkGain);
    this.connectDriven(clunkGain, pan, true, clunk);
    clunk.start(now);
    clunk.stop(now + 0.068);
    this.playNoiseBurst(0.05, 1900, 0.16, pan, true);

    const servo = this.ctx.createOscillator();
    const servoGain = this.ctx.createGain();
    servo.type = 'sawtooth';
    const tServo = now + 0.03;
    servo.frequency.setValueAtTime(toHover ? 220 : 680, tServo);
    servo.frequency.exponentialRampToValueAtTime(toHover ? 760 : 190, tServo + 0.18);
    servoGain.gain.setValueAtTime(0.001, tServo);
    servoGain.gain.linearRampToValueAtTime(0.21, tServo + 0.035);
    servoGain.gain.exponentialRampToValueAtTime(0.001, tServo + 0.19);
    servo.connect(servoGain);
    this.connectPanned(servoGain, pan, true, servo);
    servo.start(tServo);
    servo.stop(tServo + 0.2);

    const lock = this.ctx.createOscillator();
    const lockGain = this.ctx.createGain();
    const tLock = now + 0.205;
    lock.type = 'triangle';
    lock.frequency.setValueAtTime(toHover ? 165 : 140, tLock);
    lock.frequency.exponentialRampToValueAtTime(48, tLock + 0.11);
    lockGain.gain.setValueAtTime(0.28, tLock);
    lockGain.gain.exponentialRampToValueAtTime(0.001, tLock + 0.12);
    lock.connect(lockGain);
    this.connectDriven(lockGain, pan, true, lock);
    lock.start(tLock);
    lock.stop(tLock + 0.13);
  }

  private playExplosion(scale: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const dur = Math.min(0.8, 0.26 * Math.max(0.85, scale));
    const vol = Math.min(0.46, 0.22 * scale);

    if (scale >= 1.8) {
      this.duckMix(Math.min(0.55, scale * 0.18), 0.34);
    }

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + dur);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(gain);
    this.connectDriven(gain, pan, true, osc);
    osc.start(now);
    osc.stop(now + dur + 0.02);

    this.playNoiseBurst(dur, scale >= 1.8 ? 950 : 1400, vol * 0.9, pan, true);
  }

  private playHit(heavy: boolean, pan: number): void {
    if (!this.ctx) return;
    if (heavy) {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(64, now + 0.12);
      gain.gain.setValueAtTime(0.26, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      this.connectDriven(gain, pan, true, osc);
      osc.start(now);
      osc.stop(now + 0.135);
      this.playNoiseBurst(0.095, 1900, 0.18, pan, true);
    } else {
      const now = this.ctx.currentTime;
      if (now - this.lastLightHitAt < 0.032) return;
      this.lastLightHitAt = now;
      this.playNoiseBurst(0.04, 3000, 0.11, pan, false);
    }
  }

  /** Layered heavy metallic stomp with midrange clank so footsteps read clearly on laptop speakers. */
  private playFootstep(pan: number, inCanal: boolean, scale: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    const thump = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    thump.type = 'triangle';
    thump.frequency.setValueAtTime(inCanal ? 115 : 102, now);
    thump.frequency.exponentialRampToValueAtTime(42, now + 0.09);
    tGain.gain.setValueAtTime(0.19 * scale, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    thump.connect(tGain);
    this.connectPanned(tGain, pan, false, thump);
    thump.start(now);
    thump.stop(now + 0.1);

    const clank = this.ctx.createOscillator();
    const cGain = this.ctx.createGain();
    clank.type = 'square';
    clank.frequency.setValueAtTime(360 + Math.random() * 45, now);
    clank.frequency.exponentialRampToValueAtTime(135, now + 0.045);
    cGain.gain.setValueAtTime(0.085 * scale, now);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
    clank.connect(cGain);
    this.connectPanned(cGain, pan, false, clank);
    clank.start(now);
    clank.stop(now + 0.058);

    if (inCanal) {
      this.playNoiseBurst(0.085, 1600, 0.1 * scale, pan, false);
    }
  }

  private playCaptureTick(progress: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    const freq = 380 + clamp(progress, 0, 1) * 440;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.12, now + 0.075);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    this.connectPanned(gain, pan, false, osc);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  private playCapture(owner: Owner, previousOwner: Owner, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    if (owner === 'neutral' || (previousOwner !== 'neutral' && owner !== previousOwner)) {
      const lossNotes = [392, 311.13, 233.08];
      lossNotes.forEach((freq, idx) => {
        if (!this.ctx) return;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        const t = now + idx * 0.085;
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.92, t + 0.16);
        gain.gain.setValueAtTime(0.18, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
        osc.connect(gain);
        this.connectPanned(gain, pan, true, osc);
        osc.start(t);
        osc.stop(t + 0.19);
      });
      return;
    }

    const notes = owner === 'blue' ? [440, 554.37, 659.25, 880] : [392, 466.16, 587.33, 783.99];
    notes.forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const t = now + idx * 0.062;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.22, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
      osc.connect(gain);
      this.connectPanned(gain, pan, true, osc);
      osc.start(t);
      osc.stop(t + 0.185);
    });
  }

  private playSpawn(isHeavy: boolean, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isHeavy ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(isHeavy ? 110 : 320, now);
    osc.frequency.exponentialRampToValueAtTime(isHeavy ? 350 : 820, now + (isHeavy ? 0.28 : 0.18));
    gain.gain.setValueAtTime(isHeavy ? 0.24 : 0.19, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isHeavy ? 0.31 : 0.2));
    osc.connect(gain);
    this.connectPanned(gain, pan, isHeavy, osc);
    osc.start(now);
    osc.stop(now + (isHeavy ? 0.33 : 0.22));
  }

  private playAlarm(intensity: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const k = clamp(intensity, 0, 1);
    const highFreq = 660 + k * 380;
    const lowFreq = 490 + k * 210;
    const step = 0.2 - k * 0.05;

    for (let i = 0; i < 2; i++) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const t = now + i * step;
      osc.type = 'square';
      osc.frequency.setValueAtTime(highFreq, t);
      osc.frequency.setValueAtTime(lowFreq, t + step * 0.48);
      gain.gain.setValueAtTime(0.16 + k * 0.08, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + step * 0.94);
      osc.connect(gain);
      this.connectPanned(gain, pan, true, osc);
      osc.start(t);
      osc.stop(t + step);
    }
  }

  /** Cut to silence -> sub-bass drop -> curfew siren swell -> metallic curfew-line slam */
  private playVictorySequence(winner: Team): void {
    if (!this.ctx || !this.victoryBus) return;
    this.cancelVictory();

    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.victorySilenceUntil = now + 1.8;

    if (this.sfxBus) {
      this.sfxBus.gain.cancelScheduledValues(now);
      this.sfxBus.gain.setTargetAtTime(0, now, 0.012);
    }
    if (this.ambientBus) {
      this.ambientBus.gain.cancelScheduledValues(now);
      this.ambientBus.gain.setTargetAtTime(0, now, 0.012);
    }
    if (this.musicBus) {
      this.musicBus.gain.cancelScheduledValues(now);
      this.musicBus.gain.setTargetAtTime(0, now, 0.015);
    }

    if (this.muted) return;

    const tDrop = now + 0.09;
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(125, tDrop);
    sub.frequency.exponentialRampToValueAtTime(32, tDrop + 0.72);
    subGain.gain.setValueAtTime(0.42, tDrop);
    subGain.gain.exponentialRampToValueAtTime(0.001, tDrop + 0.78);
    sub.connect(subGain);
    subGain.connect(this.victoryBus);
    sub.start(tDrop);
    sub.stop(tDrop + 0.8);
    this.victoryNodes.push(sub);

    const tSiren = now + 0.34;
    const siren = ctx.createOscillator();
    const sirenFilter = ctx.createBiquadFilter();
    const sirenGain = ctx.createGain();
    siren.type = 'sawtooth';
    siren.frequency.setValueAtTime(winner === 'blue' ? 320 : 280, tSiren);
    siren.frequency.exponentialRampToValueAtTime(winner === 'blue' ? 760 : 540, tSiren + 0.56);
    sirenFilter.type = 'bandpass';
    sirenFilter.frequency.value = 1100;
    sirenFilter.Q.value = 2.2;
    sirenGain.gain.setValueAtTime(0.001, tSiren);
    sirenGain.gain.linearRampToValueAtTime(0.24, tSiren + 0.35);
    sirenGain.gain.exponentialRampToValueAtTime(0.001, tSiren + 0.66);
    siren.connect(sirenFilter);
    sirenFilter.connect(sirenGain);
    sirenGain.connect(this.victoryBus);
    siren.start(tSiren);
    siren.stop(tSiren + 0.68);
    this.victoryNodes.push(siren);

    const tSlam = now + 0.92;
    const slam = ctx.createOscillator();
    const slamGain = ctx.createGain();
    slam.type = 'triangle';
    slam.frequency.setValueAtTime(winner === 'blue' ? 523.25 : 220, tSlam);
    slam.frequency.exponentialRampToValueAtTime(winner === 'blue' ? 130.81 : 55, tSlam + 0.45);
    slamGain.gain.setValueAtTime(0.36, tSlam);
    slamGain.gain.exponentialRampToValueAtTime(0.001, tSlam + 0.48);
    slam.connect(slamGain);
    slamGain.connect(this.victoryBus);
    slam.start(tSlam);
    slam.stop(tSlam + 0.5);
    this.victoryNodes.push(slam);

    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = 1900;
      filt.Q.value = 1.1;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.26, tSlam);
      nGain.gain.exponentialRampToValueAtTime(0.001, tSlam + 0.24);
      noise.connect(filt);
      filt.connect(nGain);
      nGain.connect(this.victoryBus);
      noise.start(tSlam);
      noise.stop(tSlam + 0.26);
      this.victoryNodes.push(noise);
    }
  }

  private playNoiseBurst(
    duration: number,
    cutoffHz: number,
    volume: number,
    pan: number,
    priority: boolean,
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (!priority && now - this.lastNoiseBurstAt < 0.024) return;
    this.lastNoiseBurstAt = now;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffHz, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    this.connectPanned(gain, pan, priority, src);
    src.start(now);
    src.stop(now + duration + 0.02);
  }
}
