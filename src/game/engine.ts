import { createArenaMap, createInitialStructures } from './map';
import {
  AiDifficulty,
  ArenaMap,
  FxEvent,
  GameState,
  LaneId,
  MAX_AIR_UNITS,
  MAX_TEAM_UNITS,
  MapBlock,
  MechState,
  Owner,
  PlayerInput,
  PlayMode,
  ProjectileKind,
  ProjectileState,
  StructureState,
  Team,
  UNIT_COSTS,
  UnitKind,
  UnitState,
  Vec2,
  WorldMarker,
} from './types';

const LANES: LaneId[] = ['west', 'center', 'east'];

const MECH_RADIUS = 1.6;
const MECH_WALK_SPEED = 15.5;
const MECH_HOVER_SPEED = 27.5;
const TRANSFORM_RATE = 3.8; // ~0.26s full transition
const SHIELD_REGEN_DELAY = 3.5;
const SHIELD_REGEN_RATE = 14;
const ENERGY_REGEN_RATE = 24;
const RESPAWN_TIME = 5.0;
const HIT_STOP_DURATION = 0.075;

let nextEntityId = 1;
function uid(prefix: string): string {
  return `${prefix}_${nextEntityId++}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function distSq(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx;
  const dz = az - bz;
  return dx * dx + dz * dz;
}

function dist(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(ax - bx, az - bz);
}

function angleLerp(current: number, target: number, t: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * clamp(t, 0, 1);
}

function createMech(team: Team, spawn: Vec2): MechState {
  const facing = team === 'blue' ? Math.PI : 0; // blue faces North (-Z => atan2(0,-1)=PI), red faces South (+Z => 0)
  return {
    id: team === 'blue' ? 'mech_blue' : 'mech_red',
    team,
    name: team === 'blue' ? 'KESTREL MK.IV [METRO]' : 'NULL SAINT',
    x: spawn.x,
    y: 0,
    z: spawn.z,
    vx: 0,
    vz: 0,
    bodyYaw: facing,
    aimYaw: facing,
    mode: 'walker',
    transformProgress: 0,
    walkCycle: 0,
    hp: 180,
    maxHp: 180,
    shield: 70,
    maxShield: 70,
    energy: 100,
    maxEnergy: 100,
    primaryCooldown: 0,
    secondaryCooldown: 0,
    hitFlash: 0,
    muzzleFlash: 0,
    alive: true,
    respawnTimer: 0,
    kills: 0,
    lockedTargetId: null,
    inCanal: false,
  };
}

export class BreakthroughEngine {
  public readonly map: ArenaMap;
  public state: GameState;
  private events: FxEvent[] = [];
  private incomeTimers: Record<Team, number> = { blue: 0, red: 0 };
  private outOfCombatTimer: Record<Team, number> = { blue: 10, red: 10 };
  private alarmCooldown: Record<Team, number> = { blue: 0, red: 0 };
  private hqHintCooldown: Record<Team, number> = { blue: 0, red: 0 };
  private allOutpostsReminded: Record<Team, boolean> = { blue: false, red: false };
  private prevTransformToggle: Record<Team, boolean> = { blue: false, red: false };
  private captureTickBucket = new Map<string, number>();
  private hitStopTimer = 0;
  private sessionScore: Record<Team, number> = { blue: 0, red: 0 };
  private aiDifficulty: AiDifficulty = 'rookie';

  constructor(playMode: PlayMode = 'split', aiDifficulty: AiDifficulty = 'rookie') {
    this.map = createArenaMap();
    this.aiDifficulty = aiDifficulty;
    this.state = this.buildInitialState(playMode, 'title');
  }

  public setAiDifficulty(difficulty: AiDifficulty): void {
    this.aiDifficulty = difficulty;
    this.state.aiDifficulty = difficulty;
  }

  public resetSessionScore(): void {
    this.sessionScore = { blue: 0, red: 0 };
    this.state.sessionScore = { ...this.sessionScore };
  }

  /**
   * Advances hit-stop freeze timer. Returns remaining simulation dt to step this frame
   * (0 while fully frozen, or the unconsumed remainder on the expiry frame).
   */
  public consumeHitStop(dt: number): number {
    const clampedDt = Math.min(dt, 0.05);
    if (this.state.phase !== 'playing' || this.hitStopTimer <= 0) {
      this.hitStopTimer = 0;
      this.state.hitStopActive = false;
      return clampedDt;
    }
    if (clampedDt < this.hitStopTimer) {
      this.hitStopTimer -= clampedDt;
      this.state.hitStopActive = true;
      return 0;
    }
    const remaining = clampedDt - this.hitStopTimer;
    this.hitStopTimer = 0;
    this.state.hitStopActive = false;
    return remaining;
  }

  private buildInitialState(playMode: PlayMode, phase: GameState['phase']): GameState {
    nextEntityId = 1;
    this.incomeTimers = { blue: 0, red: 0 };
    this.outOfCombatTimer = { blue: 10, red: 10 };
    this.alarmCooldown = { blue: 0, red: 0 };
    this.hqHintCooldown = { blue: 0, red: 0 };
    this.allOutpostsReminded = { blue: false, red: false };
    this.prevTransformToggle = { blue: false, red: false };
    this.captureTickBucket.clear();
    this.hitStopTimer = 0;
    this.events = [];

    return {
      phase,
      playMode,
      aiDifficulty: this.aiDifficulty,
      time: 0,
      winner: null,
      winReason: null,
      winningLane: null,
      sessionScore: { ...this.sessionScore },
      blueMech: createMech('blue', this.map.blueSpawn),
      redMech: createMech('red', this.map.redSpawn),
      structures: createInitialStructures(),
      units: [],
      projectiles: [],
      economy: {
        blue: {
          points: 8,
          outpostsOwned: 0,
          turretsOwned: 2,
          activeLane: 'center',
          lanePinned: false,
          unitsSpawned: 0,
          activeUnits: 0,
          activeAirUnits: 0,
          deployNotice: null,
        },
        red: {
          points: 8,
          outpostsOwned: 0,
          turretsOwned: 2,
          activeLane: 'center',
          lanePinned: false,
          unitsSpawned: 0,
          activeUnits: 0,
          activeAirUnits: 0,
          deployNotice: null,
        },
      },
      blueBaseThreat: 0,
      redBaseThreat: 0,
      blueBreachDist: null,
      redBreachDist: null,
      hitStopActive: false,
      announcement:
        phase === 'playing'
          ? { text: 'BREAKTHROUGH — ESCORT A HOVERTANK INTO ENEMY HQ', tone: 'neutral', ttl: 4.5 }
          : null,
      tutorial: null,
      markers: [],
    };
  }

  public startMatch(playMode: PlayMode): void {
    this.state = this.buildInitialState(playMode, 'playing');
  }

  public setTitleMode(playMode: PlayMode): void {
    this.state = this.buildInitialState(playMode, 'title');
  }

  public drainEvents(): FxEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  private emit(ev: FxEvent): void {
    this.events.push(ev);
  }

  private announce(text: string, tone: Owner, ttl = 3.0): void {
    this.state.announcement = { text, tone, ttl };
  }

  public step(dt: number, blueInput: PlayerInput, redInput: PlayerInput): FxEvent[] {
    const clampedDt = Math.min(dt, 0.05);
    this.state.time += clampedDt;

    if (this.state.announcement) {
      this.state.announcement.ttl -= clampedDt;
      if (this.state.announcement.ttl <= 0) {
        this.state.announcement = null;
      }
    }

    if (this.state.phase !== 'playing') {
      return this.drainEvents();
    }

    // Update both mechs
    this.updateMech(this.state.blueMech, blueInput, clampedDt);
    this.updateMech(this.state.redMech, redInput, clampedDt);

    // Update economy & passive point ticks
    this.updateEconomy(clampedDt);

    // Update structures (capture rings + turret firing)
    this.updateStructures(clampedDt);

    // Update units (lane movement, combat, base-capture win condition)
    this.updateUnits(clampedDt);

    // Update projectiles & collisions
    this.updateProjectiles(clampedDt);

    // Compute base threat meters & match tactical markers
    this.updateBaseThreat(clampedDt);
    if (this.state.playMode !== 'tutorial') {
      this.updateMatchMarkers();
    }

    return this.drainEvents();
  }

  private updateEconomy(dt: number): void {
    const counts: Record<Team, { outposts: number; turrets: number }> = {
      blue: { outposts: 0, turrets: 0 },
      red: { outposts: 0, turrets: 0 },
    };
    let totalOutposts = 0;

    for (const s of this.state.structures) {
      if (s.kind === 'outpost') totalOutposts++;
      if (s.owner === 'blue' || s.owner === 'red') {
        if (s.kind === 'outpost') counts[s.owner].outposts++;
        if (s.kind === 'turret') counts[s.owner].turrets++;
      }
    }

    for (const team of ['blue', 'red'] as Team[]) {
      const econ = this.state.economy[team];
      econ.outpostsOwned = counts[team].outposts;
      econ.turretsOwned = counts[team].turrets;

      let activeUnits = 0;
      let activeAirUnits = 0;
      let activeTanks = 0;
      for (const u of this.state.units) {
        if (u.team !== team) continue;
        activeUnits++;
        if (u.kind === 'tank') activeTanks++;
        else activeAirUnits++;
      }
      econ.activeUnits = activeUnits;
      econ.activeAirUnits = activeAirUnits;

      this.hqHintCooldown[team] = Math.max(0, this.hqHintCooldown[team] - dt);

      if (econ.deployNotice) {
        econ.deployNotice.ttl -= dt;
        if (econ.deployNotice.ttl <= 0) econ.deployNotice = null;
      }

      const isHuman = !(this.state.playMode === 'solo' && team === 'red');
      if (
        isHuman &&
        this.state.playMode !== 'tutorial' &&
        totalOutposts > 0 &&
        econ.outpostsOwned >= totalOutposts &&
        activeTanks === 0 &&
        !this.allOutpostsReminded[team]
      ) {
        this.allOutpostsReminded[team] = true;
        const key = team === 'blue' ? '1' : '8';
        const enemyHq = team === 'blue' ? 'SAINT CORE' : 'METRO HQ';
        this.announce(`ALL OUTPOSTS HELD — DEPLOY A HOVERTANK [${key}] TO BREACH ${enemyHq}!`, team, 4.0);
      }

      // Base generates 0.22 pts/sec + each owned outpost adds 0.20 pts/sec
      const rate = 0.22 + econ.outpostsOwned * 0.2;
      this.incomeTimers[team] += dt * rate;
      if (this.incomeTimers[team] >= 1) {
        const gain = Math.floor(this.incomeTimers[team]);
        this.incomeTimers[team] -= gain;
        econ.points = Math.min(30, econ.points + gain);
      }
    }
  }

  public trySpawnUnit(
    team: Team,
    kind: UnitKind,
    override?: { x?: number; z?: number; waypointIndex?: number },
  ): boolean {
    const econ = this.state.economy[team];
    const isHuman = !(this.state.playMode === 'solo' && team === 'red');
    const cost = UNIT_COSTS[kind];
    if (econ.points < cost) return false;

    // Cap active units per team (reserving 2 slots for Hovertanks so air units can never softlock a win)
    let activeTeamUnits = 0;
    let activeAirUnits = 0;
    for (const u of this.state.units) {
      if (u.team !== team) continue;
      activeTeamUnits++;
      if (u.kind !== 'tank') activeAirUnits++;
    }
    econ.activeUnits = activeTeamUnits;
    econ.activeAirUnits = activeAirUnits;

    if (activeTeamUnits >= MAX_TEAM_UNITS) {
      if (isHuman && !override) {
        econ.deployNotice = { text: `UNIT CAP (${MAX_TEAM_UNITS}/${MAX_TEAM_UNITS}) — WAIT FOR SLOT`, ttl: 2.2 };
      }
      return false;
    }

    if (kind !== 'tank' && activeAirUnits >= MAX_AIR_UNITS) {
      if (isHuman && !override) {
        econ.deployNotice = { text: `AIR CAP (${MAX_AIR_UNITS}/${MAX_AIR_UNITS}) — SEND TANK`, ttl: 2.2 };
      }
      return false;
    }

    const base = this.state.structures.find((s) => s.kind === 'base' && s.owner === team);
    if (!base) return false;

    econ.points -= cost;
    econ.unitsSpawned++;
    econ.activeUnits = activeTeamUnits + 1;
    if (kind !== 'tank') econ.activeAirUnits = activeAirUnits + 1;

    const lane = econ.activeLane;
    const laneOffsetX = lane === 'west' ? -5.5 : lane === 'east' ? 5.5 : 0;
    const spawnZ = override?.z ?? (team === 'blue' ? base.z - 8.5 : base.z + 8.5);
    const spawnX = override?.x ?? base.x + laneOffsetX + (Math.random() - 0.5) * 1.4;
    const initialYaw = team === 'blue' ? Math.PI : 0;

    const stats: Record<UnitKind, { hp: number; radius: number; y: number }> = {
      tank: { hp: 135, radius: 1.9, y: 0.45 },
      chopper: { hp: 105, radius: 1.8, y: 4.3 },
      dreadnought: { hp: 340, radius: 3.1, y: 5.4 },
    };

    const st = stats[kind];
    const unit: UnitState = {
      id: uid(kind),
      team,
      kind,
      lane,
      // Index 0 sits inside the unit's own HQ pad; start at index 1 to roll immediately outward
      waypointIndex: override?.waypointIndex ?? 1,
      x: spawnX,
      y: st.y,
      z: spawnZ,
      vx: 0,
      vz: 0,
      yaw: initialYaw,
      turretYaw: initialYaw,
      hp: st.hp,
      maxHp: st.hp,
      radius: st.radius,
      fireCooldown: 0.4,
      hitFlash: 0,
      muzzleFlash: 0,
      bobPhase: Math.random() * Math.PI * 2,
    };

    this.state.units.push(unit);
    this.emit({ type: 'spawn', x: spawnX, z: spawnZ, team, kind });

    const unitLabel = kind === 'tank' ? 'TANK' : kind === 'chopper' ? 'CHOPPER' : 'DREADNOUGHT';
    const relLane =
      lane === 'center'
        ? 'MID'
        : team === 'blue'
          ? lane === 'west'
            ? 'LEFT'
            : 'RIGHT'
          : lane === 'east'
            ? 'LEFT'
            : 'RIGHT';
    econ.deployNotice = { text: `${unitLabel} → ${relLane}`, ttl: 2.2 };

    if (kind === 'dreadnought') {
      this.announce(
        `${team === 'blue' ? 'METRO' : 'NULL SAINT'} DEPLOYED A DREADNOUGHT (${lane.toUpperCase()})!`,
        team,
        3.2,
      );
    }

    return true;
  }

  private updateMech(mech: MechState, input: PlayerInput, dt: number): void {
    const team = mech.team;
    mech.hitFlash = Math.max(0, mech.hitFlash - dt * 4.5);
    mech.muzzleFlash = Math.max(0, mech.muzzleFlash - dt * 8.0);
    mech.primaryCooldown = Math.max(0, mech.primaryCooldown - dt);
    mech.secondaryCooldown = Math.max(0, mech.secondaryCooldown - dt);

    // Lane pinning, auto-follow & unit deployment work even while respawning!
    const econ = this.state.economy[team];
    if (input.lanePinToggle) {
      if (econ.lanePinned && econ.activeLane === input.lanePinToggle) {
        econ.lanePinned = false;
      } else {
        econ.lanePinned = true;
        econ.activeLane = input.lanePinToggle;
      }
    } else if (input.laneCycle) {
      econ.activeLane = input.laneCycle;
    }

    // Resolve auto-follow BEFORE processing deploys so unpin + deploy on the same frame uses the live corridor.
    if (
      !econ.lanePinned &&
      !input.laneCycle &&
      mech.alive &&
      this.state.playMode !== 'tutorial' &&
      !(this.state.playMode === 'solo' && team === 'red')
    ) {
      // Auto-follow player's current corridor with a clean hysteresis band so it never flickers
      if (mech.x < -26) {
        econ.activeLane = 'west';
      } else if (mech.x > 26) {
        econ.activeLane = 'east';
      } else if (Math.abs(mech.x) < 18 && Math.abs(mech.z) < 40) {
        econ.activeLane = 'center';
      }
    }
    if (input.spawnRequest) {
      this.trySpawnUnit(team, input.spawnRequest);
    }

    if (!mech.alive) {
      mech.respawnTimer -= dt;
      if (mech.respawnTimer <= 0) {
        const spawn = team === 'blue' ? this.map.blueSpawn : this.map.redSpawn;
        mech.alive = true;
        mech.x = spawn.x;
        mech.z = spawn.z;
        mech.vx = 0;
        mech.vz = 0;
        mech.hp = mech.maxHp;
        mech.shield = mech.maxShield;
        mech.energy = mech.maxEnergy;
        mech.mode = 'walker';
        mech.transformProgress = 0;
        this.emit({ type: 'spawn', x: mech.x, z: mech.z, team, kind: 'tank' });
      }
      return;
    }

    // Transform toggle (rising edge)
    if (input.toggleTransform && !this.prevTransformToggle[team]) {
      mech.mode = mech.mode === 'walker' ? 'hover' : 'walker';
      this.emit({
        type: 'transform',
        x: mech.x,
        y: mech.y + 1.2,
        z: mech.z,
        toMode: mech.mode,
        team,
      });
    }
    this.prevTransformToggle[team] = input.toggleTransform;

    const targetTransform = mech.mode === 'hover' ? 1 : 0;
    if (mech.transformProgress < targetTransform) {
      mech.transformProgress = Math.min(targetTransform, mech.transformProgress + dt * TRANSFORM_RATE);
    } else if (mech.transformProgress > targetTransform) {
      mech.transformProgress = Math.max(targetTransform, mech.transformProgress - dt * TRANSFORM_RATE);
    }

    // Canal check
    mech.inCanal = this.isInCanalNotBridge(mech.x, mech.z);

    // Movement physics: snappy walker vs fast drifty hovercraft
    let mx = input.moveX;
    let mz = input.moveZ;
    const mLen = Math.hypot(mx, mz);
    if (mLen > 1) {
      mx /= mLen;
      mz /= mLen;
    }

    const canalPenalty = mech.mode === 'walker' && mech.inCanal ? 0.62 : 1.0;
    const topSpeed =
      (MECH_WALK_SPEED + (MECH_HOVER_SPEED - MECH_WALK_SPEED) * mech.transformProgress) * canalPenalty;
    const accel = mech.mode === 'hover' ? 7.5 : 18.0;

    const desiredVx = mx * topSpeed;
    const desiredVz = mz * topSpeed;
    const blend = clamp(accel * dt, 0, 1);
    mech.vx += (desiredVx - mech.vx) * blend;
    mech.vz += (desiredVz - mech.vz) * blend;

    mech.x += mech.vx * dt;
    mech.z += mech.vz * dt;
    this.resolveArenaCollisions(mech, MECH_RADIUS);

    const speed = Math.hypot(mech.vx, mech.vz);
    if (speed > 0.6) {
      const moveAngle = Math.atan2(mech.vx, mech.vz);
      mech.bodyYaw = angleLerp(mech.bodyYaw, moveAngle, (mech.mode === 'hover' ? 9 : 13) * dt);
      if (mech.transformProgress < 0.6) {
        mech.walkCycle += speed * dt * 0.72;
      }
    }

    // Hover lift height
    mech.y = mech.transformProgress * 0.55;

    // Soft lock-on target acquisition (for missiles & split-screen crisp aim assist)
    const explicitAim = Number.isFinite(input.aimX) && Number.isFinite(input.aimZ);
    const lock = this.findBestLockTarget(mech, explicitAim ? { x: input.aimX, z: input.aimZ } : null);
    mech.lockedTargetId = lock ? lock.id : null;

    if (explicitAim) {
      const aimAngle = Math.atan2(input.aimX - mech.x, input.aimZ - mech.z);
      mech.aimYaw = angleLerp(mech.aimYaw, aimAngle, 22 * dt);
    } else if (lock) {
      const lockAngle = Math.atan2(lock.x - mech.x, lock.z - mech.z);
      mech.aimYaw = angleLerp(mech.aimYaw, lockAngle, 16 * dt);
    } else if (speed > 0.6) {
      mech.aimYaw = angleLerp(mech.aimYaw, mech.bodyYaw, 10 * dt);
    }

    // Energy & Shield regeneration
    mech.energy = Math.min(mech.maxEnergy, mech.energy + ENERGY_REGEN_RATE * dt);
    this.outOfCombatTimer[team] += dt;
    if (this.outOfCombatTimer[team] >= SHIELD_REGEN_DELAY && mech.shield < mech.maxShield) {
      mech.shield = Math.min(mech.maxShield, mech.shield + SHIELD_REGEN_RATE * dt);
    }

    // Base repair bay healing
    const ownBase = this.state.structures.find((s) => s.kind === 'base' && s.owner === team);
    if (ownBase && dist(mech.x, mech.z, ownBase.x, ownBase.z) < 13.5 && mech.hp < mech.maxHp) {
      mech.hp = Math.min(mech.maxHp, mech.hp + 28 * dt);
    }

    // Weapons firing
    if (input.firePrimary && mech.primaryCooldown <= 0) {
      this.fireMechPrimary(mech);
    }
    if (input.fireSecondary && mech.secondaryCooldown <= 0 && mech.energy >= 26) {
      this.fireMechSecondary(mech, lock);
    }
  }

  private fireMechPrimary(mech: MechState): void {
    const isHover = mech.mode === 'hover';
    const kind: ProjectileKind = isHover ? 'plasma' : 'autocannon';
    mech.primaryCooldown = isHover ? 0.14 : 0.11;
    mech.muzzleFlash = 1.0;

    const sin = Math.sin(mech.aimYaw);
    const cos = Math.cos(mech.aimYaw);
    const speed = isHover ? 64 : 58;
    const damage = isHover ? 13 : 16;
    const sideOffset = (Math.floor(this.state.time * 20) % 2 === 0 ? 1 : -1) * 0.95;
    const px = mech.x + sin * 2.0 + cos * sideOffset;
    const pz = mech.z + cos * 2.0 - sin * sideOffset;
    const py = isHover ? 1.15 : 2.15;

    // Slight spread for autocannon punch
    const spread = (Math.random() - 0.5) * (isHover ? 0.03 : 0.05);
    const yaw = mech.aimYaw + spread;

    this.state.projectiles.push({
      id: uid('proj'),
      team: mech.team,
      kind,
      x: px,
      y: py,
      z: pz,
      vx: Math.sin(yaw) * speed,
      vy: 0,
      vz: Math.cos(yaw) * speed,
      radius: isHover ? 0.45 : 0.35,
      damage,
      age: 0,
      maxAge: 0.72,
      targetId: null,
    });

    this.emit({ type: 'muzzle', x: px, y: py, z: pz, yaw, kind, team: mech.team });
  }

  private fireMechSecondary(
    mech: MechState,
    lock: { id: string; x: number; y: number; z: number } | null,
  ): void {
    mech.energy -= 26;
    mech.secondaryCooldown = 0.95;
    mech.muzzleFlash = 1.0;

    const sin = Math.sin(mech.aimYaw);
    const cos = Math.cos(mech.aimYaw);

    // Fire twin shoulder homing missiles
    for (const side of [-1.15, 1.15]) {
      const px = mech.x + sin * 1.4 + cos * side;
      const pz = mech.z + cos * 1.4 - sin * side;
      const py = mech.mode === 'hover' ? 1.5 : 2.75;
      const yaw = mech.aimYaw + side * 0.14;
      const speed = 38;

      this.state.projectiles.push({
        id: uid('msl'),
        team: mech.team,
        kind: 'missile',
        x: px,
        y: py,
        z: pz,
        vx: Math.sin(yaw) * speed,
        vy: 0.8,
        vz: Math.cos(yaw) * speed,
        radius: 0.6,
        damage: 34,
        age: 0,
        maxAge: 1.55,
        targetId: lock ? lock.id : null,
      });

      this.emit({ type: 'muzzle', x: px, y: py, z: pz, yaw, kind: 'missile', team: mech.team });
    }
  }

  private findBestLockTarget(
    mech: MechState,
    aimPoint: Vec2 | null,
  ): { id: string; x: number; y: number; z: number } | null {
    const enemyTeam: Team = mech.team === 'blue' ? 'red' : 'blue';
    const maxRange = 36;
    let best: { id: string; x: number; y: number; z: number; score: number } | null = null;

    const consider = (id: string, x: number, y: number, z: number, priority: number) => {
      const d = dist(mech.x, mech.z, x, z);
      if (d > maxRange) return;

      let score = priority - d * 0.8;
      if (aimPoint) {
        const aimDist = dist(aimPoint.x, aimPoint.z, x, z);
        if (aimDist > 12) return;
        score += (12 - aimDist) * 4.0;
      } else {
        // Favor targets in front of current body facing
        const toAngle = Math.atan2(x - mech.x, z - mech.z);
        let diff = Math.abs(toAngle - mech.bodyYaw);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        score -= diff * 10;
      }

      if (!best || score > best.score) {
        best = { id, x, y, z, score };
      }
    };

    const enemyMech = enemyTeam === 'blue' ? this.state.blueMech : this.state.redMech;
    if (enemyMech.alive) {
      consider(enemyMech.id, enemyMech.x, enemyMech.y + 1.8, enemyMech.z, 36);
    }

    for (const u of this.state.units) {
      if (u.team === enemyTeam) {
        const prio = u.kind === 'tank' ? 40 : u.kind === 'dreadnought' ? 38 : 30;
        consider(u.id, u.x, u.y + 0.8, u.z, prio);
      }
    }

    for (const s of this.state.structures) {
      if (s.kind !== 'base' && s.owner === enemyTeam) {
        consider(s.id, s.x, 2.0, s.z, s.kind === 'turret' ? 26 : 22);
      }
    }

    return best;
  }

  private updateStructures(dt: number): void {
    const mechs = [this.state.blueMech, this.state.redMech];

    for (const s of this.state.structures) {
      s.hitFlash = Math.max(0, s.hitFlash - dt * 4.5);
      s.muzzleFlash = Math.max(0, s.muzzleFlash - dt * 8.0);
      s.fireCooldown = Math.max(0, s.fireCooldown - dt);

      // Neutral outpost & turret capture via proximity ring
      if (s.kind !== 'base' && s.owner === 'neutral') {
        const blueIn =
          this.state.blueMech.alive &&
          dist(this.state.blueMech.x, this.state.blueMech.z, s.x, s.z) <= s.captureRadius;
        const redIn =
          this.state.redMech.alive &&
          dist(this.state.redMech.x, this.state.redMech.z, s.x, s.z) <= s.captureRadius;

        if (blueIn && !redIn) {
          s.capturingTeam = 'blue';
          s.captureProgress = Math.min(1, s.captureProgress + dt * 0.62);
          this.maybeEmitCaptureTick(s, 'blue');
          if (s.captureProgress >= 1) {
            this.claimStructure(s, 'blue');
          }
        } else if (redIn && !blueIn) {
          s.capturingTeam = 'red';
          s.captureProgress = Math.max(-1, s.captureProgress - dt * 0.62);
          this.maybeEmitCaptureTick(s, 'red');
          if (s.captureProgress <= -1) {
            this.claimStructure(s, 'red');
          }
        } else {
          s.capturingTeam = null;
        }
      } else {
        s.capturingTeam = null;
      }

      // Owned turrets & outposts automatically track & fire at nearby hostiles
      if ((s.kind === 'turret' || s.kind === 'outpost') && (s.owner === 'blue' || s.owner === 'red')) {
        const range = s.kind === 'turret' ? 28 : 20;
        const enemyTeam: Team = s.owner === 'blue' ? 'red' : 'blue';
        const target = this.findNearestHostileForAI(s.x, s.z, enemyTeam, range);

        if (target) {
          const desiredYaw = Math.atan2(target.x - s.x, target.z - s.z);
          s.turretYaw = angleLerp(s.turretYaw, desiredYaw, 8.5 * dt);

          if (s.fireCooldown <= 0) {
            s.fireCooldown = s.kind === 'turret' ? 0.55 : 0.9;
            s.muzzleFlash = 1.0;
            const speed = 44;
            const py = s.kind === 'turret' ? 2.6 : 3.2;
            const px = s.x + Math.sin(s.turretYaw) * 2.2;
            const pz = s.z + Math.cos(s.turretYaw) * 2.2;

            this.state.projectiles.push({
              id: uid('tbolt'),
              team: s.owner,
              kind: 'turret_bolt',
              x: px,
              y: py,
              z: pz,
              vx: Math.sin(s.turretYaw) * speed,
              vy: ((target.y - py) / Math.max(4, dist(px, pz, target.x, target.z))) * speed,
              vz: Math.cos(s.turretYaw) * speed,
              radius: 0.42,
              damage: s.kind === 'turret' ? 14 : 11,
              age: 0,
              maxAge: 0.8,
              targetId: null,
            });
            this.emit({ type: 'muzzle', x: px, y: py, z: pz, yaw: s.turretYaw, kind: 'turret_bolt', team: s.owner });
          }
        }
      }

      // Outpost slight aura heal for owning mech
      if (s.kind === 'outpost' && (s.owner === 'blue' || s.owner === 'red')) {
        const allyMech = mechs.find((m) => m.team === s.owner);
        if (allyMech && allyMech.alive && dist(allyMech.x, allyMech.z, s.x, s.z) < s.captureRadius) {
          allyMech.hp = Math.min(allyMech.maxHp, allyMech.hp + 9 * dt);
        }
      }

      // If a human mech stands on the enemy HQ pad trying to capture it, explain that only a Hovertank breaches HQ
      if (s.kind === 'base' && (s.owner === 'blue' || s.owner === 'red') && this.state.playMode !== 'tutorial') {
        const attackerTeam: Team = s.owner === 'blue' ? 'red' : 'blue';
        const isHumanAttacker = !(this.state.playMode === 'solo' && attackerTeam === 'red');
        const attackerMech = attackerTeam === 'blue' ? this.state.blueMech : this.state.redMech;
        if (
          isHumanAttacker &&
          attackerMech.alive &&
          this.hqHintCooldown[attackerTeam] <= 0 &&
          dist(attackerMech.x, attackerMech.z, s.x, s.z) <= s.captureRadius + 2.5
        ) {
          const hasCloseTank = this.state.units.some(
            (u) => u.team === attackerTeam && u.kind === 'tank' && dist(u.x, u.z, s.x, s.z) < 35,
          );
          if (!hasCloseTank) {
            this.hqHintCooldown[attackerTeam] = 10;
            const key = attackerTeam === 'blue' ? '1' : '8';
            this.state.economy[attackerTeam].deployNotice = {
              text: `ONLY A HOVERTANK [${key}] BREACHES HQ!`,
              ttl: 3.0,
            };
            this.announce(
              `ONLY A HOVERTANK [${key}] CAN BREACH ${s.label} — DEPLOY & ESCORT ONE!`,
              attackerTeam,
              3.4,
            );
          }
        }
      }
    }
  }

  private maybeEmitCaptureTick(s: StructureState, team: Team): void {
    const progress = Math.abs(s.captureProgress);
    const bucket = Math.floor(progress * 4);
    const prev = this.captureTickBucket.get(s.id) ?? 0;
    if (bucket > prev && bucket < 4) {
      this.captureTickBucket.set(s.id, bucket);
      this.emit({ type: 'capture_tick', x: s.x, z: s.z, team, progress });
    }
  }

  private claimStructure(s: StructureState, team: Team): void {
    const previousOwner = s.owner;
    s.owner = team;
    s.hp = s.maxHp;
    s.captureProgress = team === 'blue' ? 1 : -1;
    s.capturingTeam = null;
    this.captureTickBucket.delete(s.id);
    this.state.economy[team].points = Math.min(30, this.state.economy[team].points + (s.kind === 'outpost' ? 3 : 2));
    this.emit({ type: 'capture', x: s.x, z: s.z, owner: team, previousOwner, kind: s.kind, label: s.label });
    this.announce(
      `${team === 'blue' ? 'METRO' : 'NULL SAINT'} CAPTURED ${s.label}!`,
      team,
      2.6,
    );
  }

  private updateUnits(dt: number): void {
    for (let i = this.state.units.length - 1; i >= 0; i--) {
      const u = this.state.units[i];
      u.hitFlash = Math.max(0, u.hitFlash - dt * 4.5);
      u.muzzleFlash = Math.max(0, u.muzzleFlash - dt * 8.0);
      u.fireCooldown = Math.max(0, u.fireCooldown - dt);
      u.bobPhase += dt * (u.kind === 'chopper' ? 5.0 : 2.8);

      const enemyTeam: Team = u.team === 'blue' ? 'red' : 'blue';
      const waypoints = this.map.lanes[u.lane];
      const ordered = u.team === 'blue' ? waypoints : [...waypoints].reverse();
      const wp = ordered[Math.min(u.waypointIndex, ordered.length - 1)];

      const dToWp = dist(u.x, u.z, wp.x, wp.z);
      if (dToWp < 6.0 && u.waypointIndex < ordered.length - 1) {
        u.waypointIndex++;
      }

      const engageRange = u.kind === 'dreadnought' ? 28 : u.kind === 'chopper' ? 23 : 20;
      const target = this.findNearestHostileForAI(u.x, u.z, enemyTeam, engageRange);

      const speed = u.kind === 'chopper' ? 12.2 : u.kind === 'dreadnought' ? 5.6 : 7.8;

      // Hovertanks keep rolling toward enemy base while firing; choppers slow slightly to strafe
      const moveFactor = target && u.kind !== 'tank' ? 0.45 : target ? 0.72 : 1.0;
      const dx = wp.x - u.x;
      const dz = wp.z - u.z;
      const len = Math.hypot(dx, dz) || 1;
      let moveX = (dx / len) * speed * moveFactor;
      let moveZ = (dz / len) * speed * moveFactor;

      // Soft separation from allied units so waves fan out cleanly
      for (const other of this.state.units) {
        if (other.id === u.id || other.kind !== u.kind) continue;
        const ox = u.x - other.x;
        const oz = u.z - other.z;
        const od = Math.hypot(ox, oz);
        const minSep = u.radius + other.radius + 1.2;
        if (od > 0.01 && od < minSep) {
          const push = ((minSep - od) / minSep) * 6;
          moveX += (ox / od) * push;
          moveZ += (oz / od) * push;
        }
      }

      u.vx += (moveX - u.vx) * clamp(6 * dt, 0, 1);
      u.vz += (moveZ - u.vz) * clamp(6 * dt, 0, 1);
      u.x += u.vx * dt;
      u.z += u.vz * dt;

      // Ground hovertanks collide with buildings; flying units glide above low cover
      if (u.kind === 'tank') {
        this.resolveArenaCollisions(u, u.radius);
      } else {
        u.x = clamp(u.x, -this.map.halfW + 3, this.map.halfW - 3);
        u.z = clamp(u.z, -this.map.halfD + 3, this.map.halfD - 3);
      }

      if (Math.hypot(u.vx, u.vz) > 0.4) {
        u.yaw = angleLerp(u.yaw, Math.atan2(u.vx, u.vz), 6 * dt);
      }

      if (target) {
        const aimAngle = Math.atan2(target.x - u.x, target.z - u.z);
        u.turretYaw = angleLerp(u.turretYaw, aimAngle, 9 * dt);
        if (u.fireCooldown <= 0) {
          this.fireUnitWeapon(u, target);
        }
      } else {
        u.turretYaw = angleLerp(u.turretYaw, u.yaw, 5 * dt);
      }

      // WIN CONDITION: Hovertank enters enemy Main HQ capture pad!
      if (u.kind === 'tank') {
        const enemyBase = this.state.structures.find((s) => s.kind === 'base' && s.owner === enemyTeam);
        if (enemyBase && dist(u.x, u.z, enemyBase.x, enemyBase.z) <= enemyBase.captureRadius + 1.2) {
          this.triggerVictory(
            u.team,
            `${u.team === 'blue' ? 'METRO' : 'NULL SAINT'} HOVERTANK BREACHED ${enemyBase.label}!`,
            u.lane,
          );
          return;
        }
      }
    }
  }

  private fireUnitWeapon(u: UnitState, target: { x: number; y: number; z: number }): void {
    u.muzzleFlash = 1.0;
    const isDread = u.kind === 'dreadnought';
    const isChopper = u.kind === 'chopper';
    u.fireCooldown = isDread ? 0.65 : isChopper ? 0.45 : 0.85;

    const kind: ProjectileKind = isDread ? 'dreadnought_bolt' : isChopper ? 'autocannon' : 'plasma';
    const speed = isDread ? 52 : isChopper ? 48 : 38;
    const damage = isDread ? 28 : isChopper ? 11 : 18;
    const px = u.x + Math.sin(u.turretYaw) * (u.radius + 0.6);
    const pz = u.z + Math.cos(u.turretYaw) * (u.radius + 0.6);
    const py = u.y + (isDread ? -0.3 : isChopper ? -0.4 : 0.9);
    const horizDist = Math.max(4, dist(px, pz, target.x, target.z));

    this.state.projectiles.push({
      id: uid('uproj'),
      team: u.team,
      kind,
      x: px,
      y: py,
      z: pz,
      vx: Math.sin(u.turretYaw) * speed,
      vy: ((target.y - py) / horizDist) * speed,
      vz: Math.cos(u.turretYaw) * speed,
      radius: isDread ? 0.65 : 0.4,
      damage,
      age: 0,
      maxAge: 0.85,
      targetId: null,
    });

    this.emit({ type: 'muzzle', x: px, y: py, z: pz, yaw: u.turretYaw, kind, team: u.team });
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.state.projectiles.length - 1; i >= 0; i--) {
      const p = this.state.projectiles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.state.projectiles.splice(i, 1);
        continue;
      }

      // Homing steering for missiles
      if (p.kind === 'missile' && p.targetId) {
        const tPos = this.resolveTargetPosition(p.targetId);
        if (tPos) {
          const speed = Math.hypot(p.vx, p.vy, p.vz) || 38;
          const dx = tPos.x - p.x;
          const dy = tPos.y - p.y;
          const dz = tPos.z - p.z;
          const d = Math.hypot(dx, dy, dz) || 1;
          const turn = clamp(7.5 * dt, 0, 1);
          p.vx += ((dx / d) * speed - p.vx) * turn;
          p.vy += ((dy / d) * speed - p.vy) * turn;
          p.vz += ((dz / d) * speed - p.vz) * turn;
        }
      }

      p.x += p.vx * dt;
      p.y = Math.max(0.2, p.y + p.vy * dt);
      p.z += p.vz * dt;

      // Hit static arena blocks
      if (this.pointHitsBlock(p.x, p.y, p.z)) {
        this.emit({
          type: p.kind === 'missile' ? 'explosion' : 'hit',
          x: p.x,
          y: p.y,
          z: p.z,
          ...(p.kind === 'missile' ? { scale: 1.1, team: p.team } : { team: p.team }),
        } as FxEvent);
        this.state.projectiles.splice(i, 1);
        continue;
      }

      // Hit enemy mech
      const enemyTeam: Team = p.team === 'blue' ? 'red' : 'blue';
      const enemyMech = enemyTeam === 'blue' ? this.state.blueMech : this.state.redMech;
      if (enemyMech.alive && distSq(p.x, p.z, enemyMech.x, enemyMech.z) <= (MECH_RADIUS + p.radius + 0.5) ** 2) {
        this.damageMech(enemyMech, p.damage, p.team);
        this.onProjectileImpact(p, i);
        continue;
      }

      // Hit enemy units
      let hit = false;
      for (let ui = this.state.units.length - 1; ui >= 0; ui--) {
        const u = this.state.units[ui];
        if (u.team !== enemyTeam) continue;
        if (distSq(p.x, p.z, u.x, u.z) <= (u.radius + p.radius + 0.5) ** 2) {
          this.damageUnit(u, ui, p.damage, p.team);
          this.onProjectileImpact(p, i);
          hit = true;
          break;
        }
      }
      if (hit) continue;

      // Hit enemy or neutral structures (shooting a neutral structure charges it for your team!)
      for (const s of this.state.structures) {
        if (s.kind === 'base') continue; // Main bases are captured by Hovertanks!
        if (s.owner === p.team) continue;
        if (distSq(p.x, p.z, s.x, s.z) <= (s.radius + p.radius + 0.3) ** 2) {
          if (s.owner === 'neutral') {
            const delta = (p.team === 'blue' ? 1 : -1) * (p.damage * 0.0085);
            s.captureProgress = clamp(s.captureProgress + delta, -1, 1);
            s.hitFlash = 0.6;
            this.maybeEmitCaptureTick(s, p.team);
            if (s.captureProgress >= 1) this.claimStructure(s, 'blue');
            if (s.captureProgress <= -1) this.claimStructure(s, 'red');
          } else {
            this.damageStructure(s, p.damage, p.team);
          }
          this.onProjectileImpact(p, i);
          hit = true;
          break;
        }
      }
      if (hit) continue;
    }
  }

  private onProjectileImpact(p: ProjectileState, index: number): void {
    if (p.kind === 'missile' || p.kind === 'dreadnought_bolt') {
      this.emit({ type: 'hit', x: p.x, y: p.y, z: p.z, team: p.team, heavy: true });
      this.emit({ type: 'explosion', x: p.x, y: p.y, z: p.z, scale: p.kind === 'missile' ? 1.35 : 1.0, team: p.team });
    } else {
      this.emit({ type: 'hit', x: p.x, y: p.y, z: p.z, team: p.team, heavy: false });
    }
    this.state.projectiles.splice(index, 1);
  }

  private damageMech(mech: MechState, amount: number, attacker: Team): void {
    mech.hitFlash = 1.0;
    this.outOfCombatTimer[mech.team] = 0;

    let remaining = amount;
    if (mech.shield > 0) {
      const absorbed = Math.min(mech.shield, remaining);
      mech.shield -= absorbed;
      remaining -= absorbed;
      if (mech.shield <= 0) {
        this.emit({ type: 'hit', x: mech.x, y: mech.y + 1.6, z: mech.z, team: attacker, heavy: true });
      }
    }
    mech.hp -= remaining;

    if (mech.hp <= 0) {
      mech.hp = 0;
      mech.alive = false;
      mech.respawnTimer = RESPAWN_TIME;
      this.hitStopTimer = HIT_STOP_DURATION;
      this.state.hitStopActive = true;
      const killerMech = attacker === 'blue' ? this.state.blueMech : this.state.redMech;
      killerMech.kills++;
      this.state.economy[attacker].points = Math.min(30, this.state.economy[attacker].points + 4);
      this.emit({ type: 'death', x: mech.x, y: mech.y + 1.5, z: mech.z, team: mech.team, isMech: true });
      this.announce(
        `${attacker === 'blue' ? 'METRO' : 'NULL SAINT'} DESTROYED ${mech.name}! (+4 PTS)`,
        attacker,
        2.8,
      );
    }
  }

  private damageUnit(unit: UnitState, idx: number, amount: number, attacker: Team): void {
    unit.hp -= amount;
    unit.hitFlash = 1.0;
    if (unit.hp <= 0) {
      const isDread = unit.kind === 'dreadnought';
      const reward = isDread ? 4 : 2;
      if (isDread) {
        this.hitStopTimer = HIT_STOP_DURATION;
        this.state.hitStopActive = true;
      }
      this.state.economy[attacker].points = Math.min(30, this.state.economy[attacker].points + reward);
      this.emit({
        type: 'explosion',
        x: unit.x,
        y: unit.y + 0.8,
        z: unit.z,
        scale: isDread ? 2.4 : 1.5,
        team: unit.team,
      });
      this.state.units.splice(idx, 1);
    }
  }

  private damageStructure(s: StructureState, amount: number, attacker: Team): void {
    s.hp -= amount;
    s.hitFlash = 1.0;
    if (s.hp <= 0) {
      const previousOwner = s.owner;
      s.owner = 'neutral';
      s.hp = s.maxHp;
      s.captureProgress = 0;
      this.captureTickBucket.delete(s.id);
      this.emit({ type: 'explosion', x: s.x, y: 2.2, z: s.z, scale: 1.9, team: 'neutral' });
      this.emit({ type: 'capture', x: s.x, z: s.z, owner: 'neutral', previousOwner, kind: s.kind, label: s.label });
      this.announce(`${s.label} NEUTRALIZED!`, attacker, 2.0);
    }
  }

  private updateBaseThreat(dt: number): void {
    this.alarmCooldown.blue = Math.max(0, this.alarmCooldown.blue - dt);
    this.alarmCooldown.red = Math.max(0, this.alarmCooldown.red - dt);

    const calcThreat = (defending: Team): { threat: number; minDist: number | null } => {
      const base = this.state.structures.find((s) => s.kind === 'base' && s.owner === defending);
      if (!base) return { threat: 0, minDist: null };
      let maxThreat = 0;
      let minDist: number | null = null;
      for (const u of this.state.units) {
        if (u.kind !== 'tank' || u.team === defending) continue;
        const d = dist(u.x, u.z, base.x, base.z);
        if (d < 40) {
          const t = clamp(1 - (d - 8) / 32, 0, 1);
          if (t > maxThreat) maxThreat = t;
          const padDist = Math.max(0, Math.round(d - base.captureRadius));
          if (minDist === null || padDist < minDist) minDist = padDist;
        }
      }
      return { threat: maxThreat, minDist };
    };

    const blue = calcThreat('blue');
    const red = calcThreat('red');
    this.state.blueBaseThreat = blue.threat;
    this.state.blueBreachDist = blue.minDist;
    this.state.redBaseThreat = red.threat;
    this.state.redBreachDist = red.minDist;

    const triggerAlarm = (defending: Team, info: { threat: number; minDist: number | null }, announceIt: boolean): void => {
      if (info.threat <= 0.35 || this.alarmCooldown[defending] > 0) return;
      // Faster siren cadence as the breaching tank closes in
      this.alarmCooldown[defending] = 3.2 - info.threat * 1.6;
      this.emit({ type: 'base_alarm', team: defending, intensity: info.threat });
      if (!announceIt) return;
      const distText = `${info.minDist ?? 0}m`;
      const msg =
        defending === 'red' && this.state.playMode === 'solo'
          ? `YOUR TANK IS ${distText} FROM SAINT CORE!`
          : defending === 'blue'
            ? `CURFEW BREACH: SAINT TANK ${distText} FROM METRO HQ!`
            : `CURFEW BREACH: METRO TANK ${distText} FROM SAINT CORE!`;
      this.announce(msg, defending === 'blue' ? 'red' : 'blue', 2.2);
    };

    // In Solo/Boot Camp, your own Metro HQ defense alert ALWAYS wins over your offensive breach banner.
    const defenseWins = this.state.playMode !== 'split' && blue.threat > 0.35;
    triggerAlarm('blue', blue, true);
    triggerAlarm('red', red, !defenseWins);
  }

  private updateMatchMarkers(): void {
    const markers: WorldMarker[] = [];
    const blueBase = this.state.structures.find((s) => s.id === 'base_blue');
    const redBase = this.state.structures.find((s) => s.id === 'base_red');

    // Mirrored P1 & P2 tactical beacons with unique viewer-specific IDs
    for (const u of this.state.units) {
      if (u.kind !== 'tank') continue;
      if (u.team === 'red' && blueBase && dist(u.x, u.z, blueBase.x, blueBase.z) < 42) {
        markers.push({
          id: `def_blue_${u.id}`,
          x: u.x,
          y: 0.9,
          z: u.z,
          label: 'STOP SAINT TANK!',
          tone: 'red',
          kind: 'defend',
          viewer: 'blue',
          radius: 3.4,
          pulse: true,
        });
        markers.push({
          id: `esc_red_${u.id}`,
          x: u.x,
          y: 0.9,
          z: u.z,
          label: 'ESCORT TO METRO HQ',
          tone: 'red',
          kind: 'escort',
          viewer: 'red',
          radius: 3.4,
          pulse: true,
        });
      } else if (u.team === 'blue' && redBase && dist(u.x, u.z, redBase.x, redBase.z) < 42) {
        markers.push({
          id: `esc_blue_${u.id}`,
          x: u.x,
          y: 0.9,
          z: u.z,
          label: 'ESCORT TO SAINT CORE',
          tone: 'blue',
          kind: 'escort',
          viewer: 'blue',
          radius: 3.4,
          pulse: true,
        });
        markers.push({
          id: `def_red_${u.id}`,
          x: u.x,
          y: 0.9,
          z: u.z,
          label: 'STOP METRO TANK!',
          tone: 'blue',
          kind: 'defend',
          viewer: 'red',
          radius: 3.4,
          pulse: true,
        });
      }
    }

    // Opening guidance: highlight neutral Floodgate Square during the first 25s
    if (this.state.time < 25) {
      const plaza = this.state.structures.find((s) => s.id === 'outpost_center');
      if (plaza && plaza.owner === 'neutral') {
        markers.push({
          id: 'open_plaza',
          x: plaza.x,
          y: 0.3,
          z: plaza.z,
          label: 'CAPTURE (+PTS)',
          tone: 'neutral',
          kind: 'capture',
          viewer: 'both',
          radius: plaza.captureRadius,
          pulse: false,
        });
      }
    }

    // Objective beacon: if a team holds all outposts with 0 tanks deployed, point directly at enemy HQ
    const totalOutposts = this.state.structures.filter((s) => s.kind === 'outpost').length;
    for (const team of ['blue', 'red'] as Team[]) {
      if (this.state.playMode === 'solo' && team === 'red') continue;
      if (totalOutposts === 0 || this.state.economy[team].outpostsOwned < totalOutposts) continue;
      const hasTank = this.state.units.some((u) => u.team === team && u.kind === 'tank');
      if (hasTank) continue;
      const targetBase = team === 'blue' ? redBase : blueBase;
      if (!targetBase) continue;
      const key = team === 'blue' ? '1' : '8';
      markers.push({
        id: `breach_hint_${team}`,
        x: targetBase.x,
        y: 0.4,
        z: targetBase.z,
        label: `SEND TANK [${key}] HERE`,
        tone: team,
        kind: 'target',
        viewer: team,
        radius: targetBase.captureRadius,
        pulse: true,
      });
    }

    this.state.markers = markers;
  }

  private triggerVictory(winner: Team, reason: string, lane: LaneId | null = null): void {
    this.state.winner = winner;
    this.state.winReason = reason;
    this.state.winningLane = lane;
    this.state.phase = winner === 'blue' ? 'victory' : 'defeat';
    if (this.state.playMode !== 'tutorial') {
      this.sessionScore[winner]++;
      this.state.sessionScore = { ...this.sessionScore };
    }
    const loserBase = this.state.structures.find((s) => s.kind === 'base' && s.owner !== winner);
    if (loserBase) {
      this.emit({ type: 'explosion', x: loserBase.x, y: 3.5, z: loserBase.z, scale: 3.5, team: winner });
    }
    this.emit({ type: 'victory', winner, lane });
    this.announce(reason, winner, 10);
  }

  private resolveTargetPosition(id: string): { x: number; y: number; z: number } | null {
    if (this.state.blueMech.id === id && this.state.blueMech.alive) {
      return { x: this.state.blueMech.x, y: this.state.blueMech.y + 1.8, z: this.state.blueMech.z };
    }
    if (this.state.redMech.id === id && this.state.redMech.alive) {
      return { x: this.state.redMech.x, y: this.state.redMech.y + 1.8, z: this.state.redMech.z };
    }
    const u = this.state.units.find((x) => x.id === id);
    if (u) return { x: u.x, y: u.y + 0.8, z: u.z };
    const s = this.state.structures.find((x) => x.id === id);
    if (s) return { x: s.x, y: 2.0, z: s.z };
    return null;
  }

  private findNearestHostileForAI(
    x: number,
    z: number,
    enemyTeam: Team,
    maxRange: number,
  ): { x: number; y: number; z: number } | null {
    let bestD = maxRange;
    let best: { x: number; y: number; z: number } | null = null;

    // Prioritize enemy hovertanks first
    for (const u of this.state.units) {
      if (u.team !== enemyTeam) continue;
      const d = dist(x, z, u.x, u.z) - (u.kind === 'tank' ? 4 : 0);
      if (d < bestD) {
        bestD = d;
        best = { x: u.x, y: u.y + 0.7, z: u.z };
      }
    }

    const enemyMech = enemyTeam === 'blue' ? this.state.blueMech : this.state.redMech;
    if (enemyMech.alive) {
      const d = dist(x, z, enemyMech.x, enemyMech.z);
      if (d < bestD) {
        bestD = d;
        best = { x: enemyMech.x, y: enemyMech.y + 1.8, z: enemyMech.z };
      }
    }

    for (const s of this.state.structures) {
      if (s.kind !== 'base' && s.owner === enemyTeam) {
        const d = dist(x, z, s.x, s.z);
        if (d < bestD) {
          bestD = d;
          best = { x: s.x, y: 2.0, z: s.z };
        }
      }
    }

    return best;
  }

  private isInCanalNotBridge(x: number, z: number): boolean {
    for (const b of this.map.bridges) {
      if (Math.abs(x - b.x) <= b.w * 0.5 && Math.abs(z - b.z) <= b.d * 0.5) {
        return false;
      }
    }
    for (const c of this.map.canals) {
      if (Math.abs(x - c.x) <= c.w * 0.5 && Math.abs(z - c.z) <= c.d * 0.5) {
        return true;
      }
    }
    return false;
  }

  private pointHitsBlock(x: number, y: number, z: number): boolean {
    for (const b of this.map.blocks) {
      if (
        y <= b.h &&
        Math.abs(x - b.x) <= b.w * 0.5 &&
        Math.abs(z - b.z) <= b.d * 0.5
      ) {
        return true;
      }
    }
    return false;
  }

  private resolveArenaCollisions(entity: { x: number; z: number }, radius: number): void {
    entity.x = clamp(entity.x, -this.map.halfW + radius + 1.5, this.map.halfW - radius - 1.5);
    entity.z = clamp(entity.z, -this.map.halfD + radius + 1.5, this.map.halfD - radius - 1.5);

    for (const b of this.map.blocks) {
      this.pushOutOfBox(entity, radius, b);
    }

    // Solid cores of structures
    for (const s of this.state.structures) {
      if (s.kind === 'base') continue; // Allow hovertanks into capture pad!
      const minDist = radius + s.radius * 0.72;
      const dx = entity.x - s.x;
      const dz = entity.z - s.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < minDist) {
        entity.x = s.x + (dx / d) * minDist;
        entity.z = s.z + (dz / d) * minDist;
      }
    }
  }

  private pushOutOfBox(entity: { x: number; z: number }, radius: number, b: MapBlock): void {
    const halfW = b.w * 0.5;
    const halfD = b.d * 0.5;
    const closestX = clamp(entity.x, b.x - halfW, b.x + halfW);
    const closestZ = clamp(entity.z, b.z - halfD, b.z + halfD);
    const dx = entity.x - closestX;
    const dz = entity.z - closestZ;
    const dSq = dx * dx + dz * dz;

    if (dSq < radius * radius) {
      const d = Math.sqrt(dSq);
      if (d > 0.0001) {
        entity.x = closestX + (dx / d) * radius;
        entity.z = closestZ + (dz / d) * radius;
      } else {
        // Inside box center fallback
        const penX = halfW - Math.abs(entity.x - b.x);
        const penZ = halfD - Math.abs(entity.z - b.z);
        if (penX < penZ) {
          entity.x = b.x + (entity.x >= b.x ? halfW + radius : -halfW - radius);
        } else {
          entity.z = b.z + (entity.z >= b.z ? halfD + radius : -halfD - radius);
        }
      }
    }
  }
}
