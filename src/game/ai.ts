import { AiDifficulty, GameState, LaneId, MAX_AIR_UNITS, PlayerInput, UNIT_COSTS, UnitKind } from './types';

const LANES: LaneId[] = ['west', 'center', 'east'];

interface DifficultyProfile {
  initialSpawnDelay: number;
  spawnMin: number;
  spawnJitter: number;
  unitsPerLane: number;
  maxOwnUnits: number;
  deployWhileDead: boolean;
  dreadnoughtChance: number;
  dreadnoughtMinTime: number;
  fireOnSec: number;
  fireOffSec: number;
  aimStdRad: number;
  sightLagSec: number;
  missileCooldownSec: number;
  defenseRange: number;
  defenseDelaySec: number;
  retreatHp: number;
  hoverDistThreshold: number;
}

const PROFILES: Record<AiDifficulty, DifficultyProfile> = {
  rookie: {
    initialSpawnDelay: 6.0,
    spawnMin: 8.0,
    spawnJitter: 3.0,
    unitsPerLane: 2,
    maxOwnUnits: 4,
    deployWhileDead: false,
    dreadnoughtChance: 0.18,
    dreadnoughtMinTime: 120,
    fireOnSec: 0.9,
    fireOffSec: 0.7,
    aimStdRad: 0.07,
    sightLagSec: 0.3,
    missileCooldownSec: 5.0,
    defenseRange: 34,
    defenseDelaySec: 1.0,
    retreatHp: 45,
    hoverDistThreshold: 32,
  },
  veteran: {
    initialSpawnDelay: 1.5,
    spawnMin: 3.2,
    spawnJitter: 1.4,
    unitsPerLane: 2,
    maxOwnUnits: 10,
    deployWhileDead: true,
    dreadnoughtChance: 0.35,
    dreadnoughtMinTime: 0,
    fireOnSec: 1.2,
    fireOffSec: 0.5,
    aimStdRad: 0.045,
    sightLagSec: 0.2,
    missileCooldownSec: 2.2,
    defenseRange: 56,
    defenseDelaySec: 0.4,
    retreatHp: 62,
    hoverDistThreshold: 23,
  },
};

interface SightSample {
  t: number;
  x: number;
  z: number;
}

function jitterRange(base: number): number {
  return base * (0.8 + Math.random() * 0.4);
}

function gaussianRandom(): number {
  const u1 = Math.max(1e-6, Math.random());
  const u2 = Math.random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * NULL SAINT rogue-AI opponent for Solo Breakthrough mode.
 * Operates under identical economy rules across Rookie and Veteran difficulties;
 * burst fire discipline, held per-burst aim drift, sight lag, missile pacing,
 * defense reaction delay, and deployment cadence differentiate the two tiers.
 */
export class NullSaintAI {
  private difficulty: AiDifficulty;
  private strafeDir = 1;
  private strafeTimer = 0;
  private spawnDecisionTimer = PROFILES.rookie.initialSpawnDelay;
  private laneIndex = 1;
  private laneDeployCount = 0;

  private burstFiring = false;
  private burstTimer = 0;
  private burstAimOffset = 0;
  private lastTargetId: string | null = null;
  private missileCooldown = 0;
  private threatSeenTimer = 0;
  private playerHistory: SightSample[] = [];
  private simTime = 0;

  constructor(difficulty: AiDifficulty = 'rookie') {
    this.difficulty = difficulty;
    this.spawnDecisionTimer = PROFILES[difficulty].initialSpawnDelay;
  }

  public getDifficulty(): AiDifficulty {
    return this.difficulty;
  }

  public setDifficulty(difficulty: AiDifficulty): void {
    this.difficulty = difficulty;
  }

  public reset(): void {
    const profile = PROFILES[this.difficulty];
    this.strafeDir = 1;
    this.strafeTimer = 0;
    this.spawnDecisionTimer = profile.initialSpawnDelay;
    this.laneIndex = 1;
    this.laneDeployCount = 0;
    this.burstFiring = false;
    this.burstTimer = 0;
    this.burstAimOffset = 0;
    this.lastTargetId = null;
    this.missileCooldown = 0;
    this.threatSeenTimer = 0;
    this.playerHistory = [];
    this.simTime = 0;
  }

  private sampleDelayedPlayer(state: GameState, lagSec: number): { x: number; z: number } {
    this.playerHistory.push({ t: this.simTime, x: state.blueMech.x, z: state.blueMech.z });
    const cutoff = this.simTime - Math.max(lagSec, 0.05) - 0.15;
    while (this.playerHistory.length > 2 && this.playerHistory[0].t < cutoff) {
      this.playerHistory.shift();
    }
    const targetTime = this.simTime - lagSec;
    for (let i = this.playerHistory.length - 1; i >= 0; i--) {
      if (this.playerHistory[i].t <= targetTime) {
        return { x: this.playerHistory[i].x, z: this.playerHistory[i].z };
      }
    }
    const oldest = this.playerHistory[0];
    return { x: oldest.x, z: oldest.z };
  }

  public computeInput(state: GameState, dt: number): PlayerInput {
    const profile = PROFILES[this.difficulty];
    const mech = state.redMech;
    const input: PlayerInput = {
      moveX: 0,
      moveZ: 0,
      aimX: Number.NaN,
      aimZ: Number.NaN,
      firePrimary: false,
      fireSecondary: false,
      toggleTransform: false,
      spawnRequest: null,
      laneCycle: null,
      lanePinToggle: null,
    };

    if (state.phase !== 'playing') return input;

    const safeDt = Math.max(0, dt);
    this.simTime += safeDt;
    this.missileCooldown = Math.max(0, this.missileCooldown - safeDt);

    const delayedBlue = this.sampleDelayedPlayer(state, profile.sightLagSec);

    // 1. Macro unit spawning decisions
    let ownUnits = 0;
    let ownAirUnits = 0;
    for (const u of state.units) {
      if (u.team !== 'red') continue;
      ownUnits++;
      if (u.kind !== 'tank') ownAirUnits++;
    }
    const canSpawnAir = ownAirUnits < MAX_AIR_UNITS;

    if (mech.alive || profile.deployWhileDead) {
      this.spawnDecisionTimer -= safeDt;
      if (this.spawnDecisionTimer <= 0) {
        this.spawnDecisionTimer = profile.spawnMin + Math.random() * profile.spawnJitter;
        const econ = state.economy.red;

        if (ownUnits < profile.maxOwnUnits) {
          let want: UnitKind | null = null;
          if (
            canSpawnAir &&
            state.time >= profile.dreadnoughtMinTime &&
            econ.points >= UNIT_COSTS.dreadnought &&
            Math.random() < profile.dreadnoughtChance
          ) {
            want = 'dreadnought';
          } else if (canSpawnAir && state.redBaseThreat > 0.3 && econ.points >= UNIT_COSTS.chopper) {
            want = 'chopper';
          } else if (econ.points >= UNIT_COSTS.tank) {
            want = canSpawnAir && Math.random() >= 0.62 && econ.points >= UNIT_COSTS.chopper ? 'chopper' : 'tank';
          }

          if (want) {
            if (this.laneDeployCount >= profile.unitsPerLane) {
              this.laneDeployCount = 0;
              this.laneIndex = (this.laneIndex + (Math.random() < 0.65 ? 1 : 2)) % LANES.length;
            }
            input.laneCycle = LANES[this.laneIndex];
            input.spawnRequest = want;
            this.laneDeployCount++;
          }
        }
      }
    }

    if (!mech.alive) {
      this.lastTargetId = null;
      this.burstFiring = false;
      this.burstTimer = 0;
      this.threatSeenTimer = 0;
      return input;
    }

    this.strafeTimer -= safeDt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 1.6 + Math.random() * 1.8;
      this.strafeDir = -this.strafeDir;
    }

    // 2. Pick primary tactical objective
    let goalX = 0;
    let goalZ = 0;
    let combatTarget: { id: string; x: number; z: number } | null = null;
    let urgentTransit = false;

    // Priority A: Intercept any Metro Hovertank threatening Saint Core (after reaction delay)
    const redBase = state.structures.find((s) => s.id === 'base_red');
    let threateningTank: { id: string; x: number; z: number; d: number } | null = null;
    if (redBase) {
      for (const u of state.units) {
        if (u.team === 'blue' && u.kind === 'tank') {
          const dBase = Math.hypot(u.x - redBase.x, u.z - redBase.z);
          if (dBase < profile.defenseRange && (!threateningTank || dBase < threateningTank.d)) {
            threateningTank = { id: u.id, x: u.x, z: u.z, d: dBase };
          }
        }
      }
    }

    if (threateningTank) {
      this.threatSeenTimer += safeDt;
    } else {
      this.threatSeenTimer = 0;
    }

    const activeThreat =
      threateningTank && this.threatSeenTimer >= profile.defenseDelaySec ? threateningTank : null;

    if (activeThreat) {
      goalX = activeThreat.x;
      goalZ = activeThreat.z;
      combatTarget = activeThreat;
      urgentTransit = Math.hypot(mech.x - goalX, mech.z - goalZ) > 20;
    } else if (mech.hp < profile.retreatHp && redBase) {
      // Priority B: Fall back to Saint Core repair bay when badly damaged
      goalX = redBase.x;
      goalZ = redBase.z + 6;
      urgentTransit = true;
    } else {
      // Priority C: Contest nearest neutral or Metro outpost/turret, or duel Metro mech
      let bestScore = -1e9;
      for (const s of state.structures) {
        if (s.kind === 'base' || s.owner === 'red') continue;
        const d = Math.hypot(s.x - mech.x, s.z - mech.z);
        const value = s.kind === 'outpost' ? 42 : 24;
        const neutralBonus = s.owner === 'neutral' ? 14 : 0;
        const score = value + neutralBonus - d * 0.65;
        if (score > bestScore) {
          bestScore = score;
          goalX = s.x;
          goalZ = s.z;
          if (s.owner === 'blue' && d < 28) {
            combatTarget = { id: s.id, x: s.x, z: s.z };
          }
        }
      }

      if (state.blueMech.alive) {
        const dPlayer = Math.hypot(delayedBlue.x - mech.x, delayedBlue.z - mech.z);
        if (dPlayer < 26) {
          combatTarget = { id: state.blueMech.id, x: delayedBlue.x, z: delayedBlue.z };
          if (dPlayer < 18) {
            goalX = delayedBlue.x;
            goalZ = delayedBlue.z;
          }
        }
      }

      for (const u of state.units) {
        if (u.team === 'blue') {
          const d = Math.hypot(u.x - mech.x, u.z - mech.z);
          if (d < 22) {
            combatTarget = { id: u.id, x: u.x, z: u.z };
          }
        }
      }
    }

    // 3. Steer toward goal (with combat strafing when in engagement range)
    const dx = goalX - mech.x;
    const dz = goalZ - mech.z;
    const distToGoal = Math.hypot(dx, dz) || 1;

    if (combatTarget && distToGoal < 16) {
      const nx = dx / distToGoal;
      const nz = dz / distToGoal;
      const approach = distToGoal > 11 ? 0.5 : distToGoal < 7 ? -0.5 : 0;
      input.moveX = nx * approach - nz * this.strafeDir * 0.85;
      input.moveZ = nz * approach + nx * this.strafeDir * 0.85;
    } else if (distToGoal > 2.5) {
      input.moveX = dx / distToGoal;
      input.moveZ = dz / distToGoal;
    }

    // 4. Hover <-> Walker transform
    const wantHover = urgentTransit || distToGoal > profile.hoverDistThreshold;
    if ((wantHover && mech.mode === 'walker') || (!wantHover && distToGoal < 15 && mech.mode === 'hover')) {
      input.toggleTransform = true;
    }

    // 5. Burst fire & held per-burst aim error
    if (combatTarget) {
      if (combatTarget.id !== this.lastTargetId) {
        // Start each new target in the "off" phase so the player gets a fair beat to react
        this.lastTargetId = combatTarget.id;
        this.burstFiring = false;
        this.burstTimer = jitterRange(profile.fireOffSec);
        this.burstAimOffset = gaussianRandom() * profile.aimStdRad;
      } else {
        this.burstTimer -= safeDt;
        if (this.burstTimer <= 0) {
          this.burstFiring = !this.burstFiring;
          this.burstTimer = jitterRange(this.burstFiring ? profile.fireOnSec : profile.fireOffSec);
          if (this.burstFiring) {
            this.burstAimOffset = gaussianRandom() * profile.aimStdRad;
          }
        }
      }

      const targetDist = Math.hypot(combatTarget.x - mech.x, combatTarget.z - mech.z);
      const baseAngle = Math.atan2(combatTarget.x - mech.x, combatTarget.z - mech.z);
      const aimed = baseAngle + this.burstAimOffset;
      input.aimX = mech.x + Math.sin(aimed) * Math.max(4, targetDist);
      input.aimZ = mech.z + Math.cos(aimed) * Math.max(4, targetDist);

      if (this.burstFiring && targetDist < 31) {
        input.firePrimary = true;
        if (targetDist < 28 && mech.energy >= 45 && this.missileCooldown <= 0) {
          input.fireSecondary = true;
          this.missileCooldown = jitterRange(profile.missileCooldownSec);
        }
      }
    } else {
      this.lastTargetId = null;
      this.burstFiring = false;
      this.burstTimer = 0;
    }

    return input;
  }
}
