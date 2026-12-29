import { BreakthroughEngine } from './engine';
import { PlayerInput, TutorialState, WorldMarker } from './types';

const WAYPOINT_X = 24;
const WAYPOINT_Z = 6;

/**
 * Isolated 4-stage interactive Boot Camp tutorial layered cleanly on top of BreakthroughEngine.
 * Keeps zero tutorial hacks inside core PvP rules.
 */
export class TutorialController {
  private stepIndex = 0;
  private hasTransformed = false;
  private reachedWaypoint = false;
  private stage2Spawned = false;
  private scriptedTankId: string | null = null;
  private stage3Ready = false;
  private escortTankId: string | null = null;
  private completed = false;

  public reset(): void {
    this.stepIndex = 0;
    this.hasTransformed = false;
    this.reachedWaypoint = false;
    this.stage2Spawned = false;
    this.scriptedTankId = null;
    this.stage3Ready = false;
    this.escortTankId = null;
    this.completed = false;
  }

  public setupMatch(engine: BreakthroughEngine): void {
    this.reset();
    const s = engine.state;

    // Neutralize aggressive Red turrets initially so player learns safely;
    // Stage 2 & Stage 3 activate specific targets on cue.
    for (const st of s.structures) {
      if (st.kind === 'turret' && st.owner === 'red') {
        st.owner = 'neutral';
        st.captureProgress = 0;
      }
    }

    // Hide NULL SAINT mech off-field during Boot Camp
    s.redMech.alive = false;
    s.redMech.respawnTimer = 9999;

    // Start player slightly forward with generous starting energy
    s.blueMech.x = 0;
    s.blueMech.z = 38;
    s.blueMech.mode = 'walker';
    s.blueMech.transformProgress = 0;
    s.economy.blue.points = 3; // Below tank cost so Stage 2 outpost capture feels meaningful
    s.economy.blue.activeLane = 'center';
    s.announcement = {
      text: 'METRO BOOT CAMP — FOLLOW THE OBJECTIVE CARD TO MASTER BREAKTHROUGH',
      tone: 'blue',
      ttl: 4.5,
    };
  }

  public filterBlueInput(_engine: BreakthroughEngine, input: PlayerInput): PlayerInput {
    // Lock lane to center throughout Boot Camp so the Stage 4 escort tank always drives the taught route.
    // Prevent premature unit deployment before Stage 4 teaches it.
    if (this.stepIndex < 3) {
      return { ...input, spawnRequest: null, laneCycle: null, lanePinToggle: null };
    }
    return { ...input, laneCycle: null, lanePinToggle: null };
  }

  public update(engine: BreakthroughEngine): void {
    const s = engine.state;
    if (s.playMode !== 'tutorial') {
      s.tutorial = null;
      return;
    }

    // Keep NULL SAINT sidelined & player topped up on armor so training stays smooth
    s.redMech.alive = false;
    s.redMech.respawnTimer = 9999;
    if (s.blueMech.alive && s.blueMech.hp < 95) {
      s.blueMech.hp = Math.min(s.blueMech.maxHp, s.blueMech.hp + 0.5);
    }

    if (s.phase === 'victory') {
      this.completed = true;
      s.tutorial = {
        stepIndex: 3,
        totalSteps: 4,
        title: 'TRAINING COMPLETE',
        instruction: 'Your Hovertank breached Saint Core — that is how you win Breakthrough!',
        hint: 'Ready for Couch 2P Split-Screen or Solo vs NULL SAINT AI.',
        progressText: '4 / 4 COMPLETE',
        highlightDeploy: null,
        completed: true,
      };
      s.markers = [];
      return;
    }

    const markers: WorldMarker[] = [];

    if (this.stepIndex === 0) {
      // STAGE 1: Move & Transform into Hover mode and glide to waypoint
      if (s.blueMech.mode === 'hover') {
        this.hasTransformed = true;
      }
      const d = Math.hypot(s.blueMech.x - WAYPOINT_X, s.blueMech.z - WAYPOINT_Z);
      if (d < 6.5) {
        this.reachedWaypoint = true;
      }

      markers.push({
        id: 'tut_waypoint',
        x: WAYPOINT_X,
        y: 0.2,
        z: WAYPOINT_Z,
        label: this.hasTransformed ? 'GLIDE HERE' : 'PRESS SHIFT / E -> HOVER HERE',
        tone: 'blue',
        kind: 'waypoint',
        viewer: 'blue',
        radius: 5.5,
        pulse: true,
      });

      if (this.hasTransformed && this.reachedWaypoint) {
        this.stepIndex = 1;
        s.announcement = { text: 'STAGE 2: CAPTURE FLOODGATE SQUARE FOR POINTS!', tone: 'neutral', ttl: 3.2 };
      } else {
        s.tutorial = this.makeState(
          0,
          'TRANSFORM & HOVER',
          'Press SHIFT or E to transform into Hover Pursuit mode, then glide to the glowing cyan waypoint.',
          'Walker = heavy weapons & strafing · Hover = fast drift & skims canals at full speed.',
          `${this.hasTransformed ? '✓' : '○'} Transform to Hover   ${this.reachedWaypoint ? '✓' : '○'} Reach Waypoint`,
          null,
        );
      }
    }

    if (this.stepIndex === 1) {
      // STAGE 2: Capture Floodgate Square Outpost
      const plaza = s.structures.find((st) => st.id === 'outpost_center');
      if (plaza && plaza.owner === 'blue') {
        this.stepIndex = 2;
        s.announcement = { text: 'OUTPOST CAPTURED! STAGE 3: DESTROY HOSTILE TARGETS!', tone: 'blue', ttl: 3.2 };
      } else if (plaza) {
        markers.push({
          id: 'tut_outpost',
          x: plaza.x,
          y: 0.3,
          z: plaza.z,
          label: 'CAPTURE OUTPOST (+PTS)',
          tone: 'neutral',
          kind: 'capture',
          viewer: 'blue',
          radius: plaza.captureRadius,
          pulse: true,
        });
        const pct = Math.max(0, Math.round(plaza.captureProgress * 100));
        s.tutorial = this.makeState(
          1,
          'CAPTURE AN OUTPOST',
          'Stand inside the golden Floodgate Square ring — or shoot the outpost — to claim it for Metro.',
          'Owned outposts generate Points automatically so you can deploy Hovertanks & Choppers.',
          `Floodgate Square Capture: ${pct}%`,
          null,
        );
      }
    }

    if (this.stepIndex === 2) {
      // STAGE 3: Combat & Homing Missiles against scripted turret + tank
      const northTurret = s.structures.find((st) => st.id === 'turret_mid_n');
      if (!this.stage2Spawned) {
        this.stage2Spawned = true;
        if (northTurret) {
          northTurret.owner = 'red';
          northTurret.hp = 110;
          northTurret.maxHp = 140;
          northTurret.captureProgress = -1;
        }
        // Spawn a scripted Red Hovertank near north checkpoint facing south on the center lane
        s.economy.red.points = 10;
        s.economy.red.activeLane = 'center';
        const beforeCount = s.units.length;
        // Reversed 10-point center lane: idx 4 is (-7.5, -9), advancing cleanly south toward Floodgate Square
        engine.trySpawnUnit('red', 'tank', { x: -6.5, z: -18, waypointIndex: 4 });
        if (s.units.length > beforeCount) {
          const spawned = s.units[s.units.length - 1];
          spawned.hp = 95;
          spawned.maxHp = 95;
          this.scriptedTankId = spawned.id;
        }
        s.blueMech.energy = s.blueMech.maxEnergy;
      }

      const turretAlive = Boolean(northTurret && northTurret.owner === 'red');
      const tank = this.scriptedTankId ? s.units.find((u) => u.id === this.scriptedTankId) : null;

      if (turretAlive && northTurret) {
        markers.push({
          id: 'tut_turret',
          x: northTurret.x,
          y: 0.4,
          z: northTurret.z,
          label: 'DESTROY TURRET',
          tone: 'red',
          kind: 'target',
          viewer: 'blue',
          radius: 4.0,
          pulse: true,
        });
      }
      if (tank) {
        markers.push({
          id: 'tut_tank',
          x: tank.x,
          y: 0.6,
          z: tank.z,
          label: 'DESTROY SAINT TANK',
          tone: 'red',
          kind: 'target',
          viewer: 'blue',
          radius: 3.4,
          pulse: true,
        });
      }

      if (!turretAlive && !tank) {
        this.stepIndex = 3;
        s.announcement = { text: 'TARGETS DOWN! STAGE 4: PRESS [1] TO DEPLOY A HOVERTANK!', tone: 'blue', ttl: 3.5 };
      } else {
        s.tutorial = this.makeState(
          2,
          'WEAPONS & HOMING MISSILES',
          'Aim with Mouse and fire Autocannon (Left-Click / F) and Homing Missiles (Right-Click / G) to clear the lane.',
          'Walker mode hits harder; Homing Missiles lock onto the targeted enemy automatically.',
          `${!tank ? '✓' : '○'} Destroy Saint Hovertank   ${!turretAlive ? '✓' : '○'} Neutralize Saint Turret`,
          null,
        );
      }
    }

    if (this.stepIndex === 3) {
      // STAGE 4: Deploy a Hovertank & escort it into Saint Core to win!
      if (!this.stage3Ready) {
        this.stage3Ready = true;
        s.economy.blue.points = Math.max(s.economy.blue.points, 8);
        s.economy.blue.activeLane = 'center';
        // Activate one weakened Red base guard turret for a fun escort climax
        const guard = s.structures.find((st) => st.id === 'turret_red_w');
        if (guard) {
          guard.owner = 'red';
          guard.hp = 85;
          guard.captureProgress = -1;
        }
      }

      // Track player's deployed Hovertank (and replenish points if destroyed so Stage 4 never soft-locks)
      let tank = this.escortTankId ? s.units.find((u) => u.id === this.escortTankId) : null;
      if (!tank) {
        const anyBlueTank = s.units.find((u) => u.team === 'blue' && u.kind === 'tank');
        if (anyBlueTank) {
          tank = anyBlueTank;
          this.escortTankId = anyBlueTank.id;
        } else if (s.economy.blue.points < 4) {
          s.economy.blue.points = 4;
        }
      }

      const redBase = s.structures.find((st) => st.id === 'base_red');
      if (redBase) {
        markers.push({
          id: 'tut_red_hq',
          x: redBase.x,
          y: 0.4,
          z: redBase.z,
          label: 'SAINT CORE — TANK ENTRY WINS',
          tone: 'red',
          kind: 'target',
          viewer: 'blue',
          radius: redBase.captureRadius,
          pulse: true,
        });
      }

      if (!tank) {
        s.tutorial = this.makeState(
          3,
          'DEPLOY A HOVERTANK & WIN',
          'Press [1] (or click [1] TANK below) to deploy a Metro Hovertank from Metro HQ.',
          'Only Hovertanks can breach the enemy HQ pad to win Breakthrough!',
          'Waiting for Hovertank deployment [1]...',
          'tank',
        );
      } else {
        markers.push({
          id: 'tut_escort',
          x: tank.x,
          y: 0.8,
          z: tank.z,
          label: 'ESCORT TANK TO SAINT CORE',
          tone: 'blue',
          kind: 'escort',
          viewer: 'blue',
          radius: 3.4,
          pulse: true,
        });
        const distToHq = redBase ? Math.max(0, Math.round(Math.hypot(tank.x - redBase.x, tank.z - redBase.z))) : 0;
        s.tutorial = this.makeState(
          3,
          'ESCORT YOUR HOVERTANK',
          'Protect your Hovertank and clear any turrets blocking its path into Saint Core!',
          'The moment a Hovertank rolls onto the glowing enemy HQ pad, your team wins immediately.',
          `Hovertank distance to Saint Core: ${distToHq}m`,
          null,
        );
      }
    }

    s.markers = markers;
  }

  private makeState(
    stepIndex: number,
    title: string,
    instruction: string,
    hint: string,
    progressText: string,
    highlightDeploy: TutorialState['highlightDeploy'],
  ): TutorialState {
    return {
      stepIndex,
      totalSteps: 4,
      title,
      instruction,
      hint,
      progressText,
      highlightDeploy,
      completed: this.completed,
    };
  }
}

export function createIdleInput(): PlayerInput {
  return {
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
}
