export type Team = 'blue' | 'red';
export type Owner = Team | 'neutral';
export type PlayMode = 'tutorial' | 'split' | 'solo';
export type AiDifficulty = 'rookie' | 'veteran';
export type MechMode = 'walker' | 'hover';
export type LaneId = 'west' | 'center' | 'east';
export type UnitKind = 'tank' | 'chopper' | 'dreadnought';
export type StructureKind = 'base' | 'outpost' | 'turret';
export type ProjectileKind =
  | 'autocannon'
  | 'plasma'
  | 'missile'
  | 'turret_bolt'
  | 'dreadnought_bolt';

export interface Vec2 {
  x: number;
  z: number;
}

export interface MapBlock {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  style: 'building' | 'wall' | 'pillar' | 'overpass' | 'bastion_wall';
  accent?: Owner;
}

export interface CanalZone {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface BridgeZone {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface ArenaMap {
  width: number;
  depth: number;
  halfW: number;
  halfD: number;
  blocks: MapBlock[];
  canals: CanalZone[];
  bridges: BridgeZone[];
  lanes: Record<LaneId, Vec2[]>;
  blueSpawn: Vec2;
  redSpawn: Vec2;
}

export interface MechState {
  id: string;
  team: Team;
  name: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  bodyYaw: number;
  aimYaw: number;
  mode: MechMode;
  /** 0 = full walker, 1 = full hovercraft */
  transformProgress: number;
  /** Advances with walker movement for leg stride animation */
  walkCycle: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  energy: number;
  maxEnergy: number;
  primaryCooldown: number;
  secondaryCooldown: number;
  hitFlash: number;
  muzzleFlash: number;
  alive: boolean;
  respawnTimer: number;
  kills: number;
  lockedTargetId: string | null;
  inCanal: boolean;
}

export interface StructureState {
  id: string;
  kind: StructureKind;
  label: string;
  owner: Owner;
  x: number;
  z: number;
  radius: number;
  captureRadius: number;
  hp: number;
  maxHp: number;
  /** -1 (red) to +1 (blue); 0 = neutral */
  captureProgress: number;
  capturingTeam: Team | null;
  turretYaw: number;
  fireCooldown: number;
  hitFlash: number;
  muzzleFlash: number;
  lane?: LaneId;
}

export interface UnitState {
  id: string;
  team: Team;
  kind: UnitKind;
  lane: LaneId;
  waypointIndex: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  turretYaw: number;
  hp: number;
  maxHp: number;
  radius: number;
  fireCooldown: number;
  hitFlash: number;
  muzzleFlash: number;
  bobPhase: number;
}

export interface ProjectileState {
  id: string;
  team: Team;
  kind: ProjectileKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  damage: number;
  age: number;
  maxAge: number;
  targetId: string | null;
}

export type FxEvent =
  | {
      type: 'explosion';
      x: number;
      y: number;
      z: number;
      scale: number;
      team?: Owner;
    }
  | {
      type: 'hit';
      x: number;
      y: number;
      z: number;
      team: Team;
      heavy?: boolean;
    }
  | {
      type: 'muzzle';
      x: number;
      y: number;
      z: number;
      yaw: number;
      kind: ProjectileKind;
      team: Team;
    }
  | {
      type: 'transform';
      x: number;
      y: number;
      z: number;
      toMode: MechMode;
      team: Team;
    }
  | {
      type: 'capture';
      x: number;
      z: number;
      owner: Owner;
      previousOwner: Owner;
      kind: StructureKind;
      label: string;
    }
  | {
      type: 'capture_tick';
      x: number;
      z: number;
      team: Team;
      progress: number;
    }
  | {
      type: 'spawn';
      x: number;
      z: number;
      team: Team;
      kind: UnitKind;
    }
  | {
      type: 'death';
      x: number;
      y: number;
      z: number;
      team: Team;
      isMech: boolean;
    }
  | {
      type: 'base_alarm';
      team: Team;
      intensity: number;
    }
  | {
      type: 'victory';
      winner: Team;
      lane: LaneId | null;
    };

export interface TeamEconomy {
  points: number;
  outpostsOwned: number;
  turretsOwned: number;
  activeLane: LaneId;
  lanePinned: boolean;
  unitsSpawned: number;
  activeUnits: number;
  activeAirUnits: number;
  deployNotice: { text: string; ttl: number } | null;
}

export interface PlayerInput {
  moveX: number; // -1..1
  moveZ: number; // -1..1
  aimX: number;
  aimZ: number;
  firePrimary: boolean;
  fireSecondary: boolean;
  toggleTransform: boolean;
  spawnRequest: UnitKind | null;
  laneCycle: LaneId | null;
  lanePinToggle?: LaneId | null;
}

export interface WorldMarker {
  id: string;
  x: number;
  y: number;
  z: number;
  label: string;
  tone: Owner;
  kind: 'waypoint' | 'capture' | 'target' | 'escort' | 'defend';
  viewer?: Team | 'both';
  radius?: number;
  pulse?: boolean;
}

export interface TutorialState {
  stepIndex: number;
  totalSteps: number;
  title: string;
  instruction: string;
  hint: string;
  progressText: string;
  highlightDeploy: UnitKind | null;
  completed: boolean;
}

export interface GameState {
  phase: 'title' | 'playing' | 'victory' | 'defeat';
  playMode: PlayMode;
  aiDifficulty: AiDifficulty;
  time: number;
  winner: Team | null;
  winReason: string | null;
  winningLane: LaneId | null;
  sessionScore: Record<Team, number>;
  blueMech: MechState;
  redMech: MechState;
  structures: StructureState[];
  units: UnitState[];
  projectiles: ProjectileState[];
  economy: Record<Team, TeamEconomy>;
  /** 0..1 intensity when an enemy hovertank is close to player's main base */
  blueBaseThreat: number;
  redBaseThreat: number;
  /** Distance in meters to the closest enemy tank breaching each HQ (or null) */
  blueBreachDist: number | null;
  redBreachDist: number | null;
  hitStopActive: boolean;
  announcement: { text: string; tone: Owner; ttl: number } | null;
  tutorial: TutorialState | null;
  markers: WorldMarker[];
}

export const UNIT_COSTS: Record<UnitKind, number> = {
  tank: 4,
  chopper: 5,
  dreadnought: 12,
};

/** Max live units per team; 2 slots are always reserved for Hovertanks so air units can never softlock a win. */
export const MAX_TEAM_UNITS = 10;
export const MAX_AIR_UNITS = 8;
