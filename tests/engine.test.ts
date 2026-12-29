import { describe, expect, test } from 'bun:test';
import { NullSaintAI } from '../src/game/ai';
import { BreakthroughEngine } from '../src/game/engine';
import { createIdleInput, TutorialController } from '../src/game/tutorial';
import { LaneId, Team } from '../src/game/types';

const LANES: LaneId[] = ['west', 'center', 'east'];
const TEAMS: Team[] = ['blue', 'red'];

describe('HARD CURFEW — Symmetric 6-Route Hovertank Regression (30/30)', () => {
  test('all 6 routes (Blue & Red x West/Center/East x 5 runs) breach enemy HQ cleanly under 30s', () => {
    const dt = 1 / 60;
    let totalWins = 0;

    for (const team of TEAMS) {
      for (const lane of LANES) {
        for (let run = 0; run < 5; run++) {
          const engine = new BreakthroughEngine('split');
          engine.startMatch('split');

          // Park both mechs out of combat and neutralize defenses while keeping all collision geometry intact
          engine.state.blueMech.alive = false;
          engine.state.blueMech.respawnTimer = 9999;
          engine.state.redMech.alive = false;
          engine.state.redMech.respawnTimer = 9999;
          for (const st of engine.state.structures) {
            if (st.kind === 'turret') {
              st.owner = 'neutral';
              st.captureProgress = 0;
            }
          }

          engine.state.economy[team].points = 10;
          engine.state.economy[team].activeLane = lane;
          const spawned = engine.trySpawnUnit(team, 'tank');
          expect(spawned).toBe(true);

          // Apply deterministic spread of spawn X jitters matching engine's +-0.7 range
          const tank = engine.state.units[0];
          const baseX = lane === 'west' ? -5.5 : lane === 'east' ? 5.5 : 0;
          tank.x = baseX + (run - 2) * 0.35;

          const idle = createIdleInput();
          let won = false;
          for (let step = 0; step < 60 * 30; step++) {
            engine.step(dt, idle, idle);
            if (engine.state.winner === team) {
              won = true;
              break;
            }
          }

          expect(won).toBe(true);
          expect(engine.state.time).toBeLessThan(30);
          expect(engine.state.winningLane).toBe(lane);
          expect(engine.state.phase).toBe(team === 'blue' ? 'victory' : 'defeat');
          totalWins++;
        }
      }
    }

    expect(totalWins).toBe(30);
  });
});

describe('HARD CURFEW — P2 Parity Markers & Breach Telemetry', () => {
  test('Red tank approaching Metro HQ emits viewer-scoped defend (Blue) AND escort (Red) markers', () => {
    const engine = new BreakthroughEngine('split');
    engine.startMatch('split');
    engine.state.economy.red.points = 10;
    engine.state.economy.red.activeLane = 'center';
    engine.trySpawnUnit('red', 'tank');

    const tank = engine.state.units[0];
    tank.x = 0;
    tank.z = 36; // 29 units from Metro HQ (0, 65)

    const idle = createIdleInput();
    engine.step(1 / 60, idle, idle);

    const blueDef = engine.state.markers.find((m) => m.id === `def_blue_${tank.id}`);
    const redEsc = engine.state.markers.find((m) => m.id === `esc_red_${tank.id}`);

    expect(blueDef).toBeDefined();
    expect(blueDef?.viewer).toBe('blue');
    expect(blueDef?.kind).toBe('defend');

    expect(redEsc).toBeDefined();
    expect(redEsc?.viewer).toBe('red');
    expect(redEsc?.kind).toBe('escort');
    expect(engine.state.blueBaseThreat).toBeGreaterThan(0);
    expect(engine.state.blueBreachDist).not.toBeNull();
  });

  test('Blue tank approaching Saint Core emits viewer-scoped escort (Blue) AND defend (Red) markers', () => {
    const engine = new BreakthroughEngine('split');
    engine.startMatch('split');
    engine.state.economy.blue.points = 10;
    engine.state.economy.blue.activeLane = 'center';
    engine.trySpawnUnit('blue', 'tank');

    const tank = engine.state.units[0];
    tank.x = 0;
    tank.z = -36; // 29 units from Saint Core (0, -65)

    const idle = createIdleInput();
    engine.step(1 / 60, idle, idle);

    const blueEsc = engine.state.markers.find((m) => m.id === `esc_blue_${tank.id}`);
    const redDef = engine.state.markers.find((m) => m.id === `def_red_${tank.id}`);

    expect(blueEsc).toBeDefined();
    expect(blueEsc?.viewer).toBe('blue');
    expect(blueEsc?.kind).toBe('escort');

    expect(redDef).toBeDefined();
    expect(redDef?.viewer).toBe('red');
    expect(redDef?.kind).toBe('defend');
    expect(engine.state.redBaseThreat).toBeGreaterThan(0);
    expect(engine.state.redBreachDist).not.toBeNull();
  });
});

describe('HARD CURFEW — Rookie & Veteran NULL SAINT AI', () => {
  test('preserves difficulty across reset and differentiates defense range, reaction delay, burst start & spawn cadence', () => {
    const rookie = new NullSaintAI('rookie');
    const veteran = new NullSaintAI('veteran');

    rookie.reset();
    veteran.reset();
    expect(rookie.getDifficulty()).toBe('rookie');
    expect(veteran.getDifficulty()).toBe('veteran');

    const engine = new BreakthroughEngine('solo', 'veteran');
    engine.startMatch('solo');
    expect(engine.state.economy.blue.points).toBe(engine.state.economy.red.points);

    // Place a Blue Hovertank at 46 units from Saint Core: Veteran intercepts (<56 after 0.4s delay), Rookie does not (<34)
    engine.state.economy.blue.points = 10;
    engine.trySpawnUnit('blue', 'tank');
    const blueTank = engine.state.units[0];
    blueTank.x = 0;
    blueTank.z = -19; // 46 units from (0, -65)
    engine.state.redMech.x = 0;
    engine.state.redMech.z = -50;
    // Park Blue mech far away so it isn't the reason either AI fires
    engine.state.blueMech.x = 60;
    engine.state.blueMech.z = 60;

    // Step 0.5s so Veteran clears its 0.4s defense reaction delay; new target starts in burst "off" phase
    let vetDefense = veteran.computeInput(engine.state, 0.05);
    let rookieDefense = rookie.computeInput(engine.state, 0.05);
    for (let i = 0; i < 10; i++) {
      vetDefense = veteran.computeInput(engine.state, 0.05);
      rookieDefense = rookie.computeInput(engine.state, 0.05);
    }
    expect(Number.isFinite(vetDefense.aimZ)).toBe(true);
    expect(Math.abs(vetDefense.aimZ - blueTank.z)).toBeLessThan(8);
    expect(Number.isNaN(rookieDefense.aimZ)).toBe(true);

    // Step 2.0s more so Veteran crosses its 1.5s initial spawn timer while Rookie (6.0s) has not
    let vetSpawned = false;
    let rookieSpawned = false;
    for (let i = 0; i < 40; i++) {
      const vi = veteran.computeInput(engine.state, 0.05);
      const ri = rookie.computeInput(engine.state, 0.05);
      if (vi.spawnRequest) vetSpawned = true;
      if (ri.spawnRequest) rookieSpawned = true;
    }

    expect(vetSpawned).toBe(true);
    expect(rookieSpawned).toBe(false);

    // Verify Rookie does not deploy while dead even after its 6s spawn timer elapses
    rookie.reset();
    engine.state.redMech.alive = false;
    engine.state.economy.red.points = 20;
    let spawnedWhileDead = false;
    for (let i = 0; i < 160; i++) {
      if (rookie.computeInput(engine.state, 0.05).spawnRequest) spawnedWhileDead = true;
    }
    expect(spawnedWhileDead).toBe(false);
  });
});

describe('HARD CURFEW — Auto-Follow Lane, Direct Pinning & Solo Breach Copy', () => {
  test('auto-follows mech corridor with hysteresis, supports pin/unpin toggle, and labels P2 lanes player-relative', () => {
    const engine = new BreakthroughEngine('split');
    engine.startMatch('split');
    const idle = createIdleInput();

    // Blue moves past x < -26 -> auto-follows West
    engine.state.blueMech.x = -30;
    engine.state.blueMech.z = 0;
    engine.step(1 / 60, idle, idle);
    expect(engine.state.economy.blue.activeLane).toBe('west');
    expect(engine.state.economy.blue.lanePinned).toBe(false);

    // Hysteresis zone (x = -22) keeps West
    engine.state.blueMech.x = -22;
    engine.step(1 / 60, idle, idle);
    expect(engine.state.economy.blue.activeLane).toBe('west');

    // Pin East while standing in West -> stays pinned East
    engine.state.blueMech.x = -30;
    engine.step(1 / 60, { ...idle, lanePinToggle: 'east' }, idle);
    expect(engine.state.economy.blue.activeLane).toBe('east');
    expect(engine.state.economy.blue.lanePinned).toBe(true);

    engine.step(1 / 60, idle, idle);
    expect(engine.state.economy.blue.activeLane).toBe('east');

    // Tap East again -> unpins and resumes auto-follow to West
    engine.step(1 / 60, { ...idle, lanePinToggle: 'east' }, idle);
    expect(engine.state.economy.blue.lanePinned).toBe(false);
    engine.step(1 / 60, idle, idle);
    expect(engine.state.economy.blue.activeLane).toBe('west');

    // P2 deploying in world East displays "TANK → LEFT" (P2 faces South)
    engine.state.economy.red.points = 10;
    engine.state.economy.red.activeLane = 'east';
    engine.trySpawnUnit('red', 'tank');
    expect(engine.state.economy.red.deployNotice?.text).toBe('TANK → LEFT');

    // Solo breach copy: Blue tank near Saint Core announces "YOUR TANK", never "ENEMY TANK"
    const solo = new BreakthroughEngine('solo');
    solo.startMatch('solo');
    solo.state.economy.blue.points = 10;
    solo.trySpawnUnit('blue', 'tank');
    const blueTank = solo.state.units[0];
    blueTank.x = 0;
    blueTank.z = -45;
    solo.step(1 / 60, idle, idle);
    expect(solo.state.announcement?.text).toContain('YOUR TANK IS');
    expect(solo.state.announcement?.text).not.toContain('ENEMY TANK');

    // Simultaneous Solo breach: defense of Metro HQ MUST beat offensive Saint Core announcement
    const soloBoth = new BreakthroughEngine('solo');
    soloBoth.startMatch('solo');
    soloBoth.state.economy.blue.points = 20;
    soloBoth.state.economy.red.points = 20;
    soloBoth.step(1 / 60, { ...idle, spawnRequest: 'tank' }, { ...idle, spawnRequest: 'tank' });
    const bTank = soloBoth.state.units.find((u) => u.team === 'blue')!;
    const rTank = soloBoth.state.units.find((u) => u.team === 'red')!;
    bTank.x = 0;
    bTank.z = -50;
    rTank.x = 0;
    rTank.z = 50;
    soloBoth.step(1 / 60, idle, idle);
    expect(soloBoth.state.announcement?.text).toContain('SAINT TANK');
    expect(soloBoth.state.announcement?.text).not.toContain('YOUR TANK IS');

    // Same-frame unpin + deploy resolves auto-follow corridor BEFORE spawning
    const sameFrame = new BreakthroughEngine('split');
    sameFrame.startMatch('split');
    sameFrame.state.economy.blue.points = 20;
    sameFrame.state.blueMech.x = -34; // Standing in West corridor
    sameFrame.step(1 / 60, { ...idle, lanePinToggle: 'east' }, idle);
    expect(sameFrame.state.economy.blue.lanePinned).toBe(true);
    expect(sameFrame.state.economy.blue.activeLane).toBe('east');
    sameFrame.step(1 / 60, { ...idle, lanePinToggle: 'east', spawnRequest: 'tank' }, idle);
    expect(sameFrame.state.economy.blue.lanePinned).toBe(false);
    expect(sameFrame.state.economy.blue.activeLane).toBe('west');
    expect(sameFrame.state.units[0].lane).toBe('west');

    // Air cap (8/8) reserves 2 slots for Hovertanks so Choppers/Dreadnoughts can never softlock a win
    const capTest = new BreakthroughEngine('solo');
    capTest.startMatch('solo');
    for (let i = 0; i < 8; i++) {
      capTest.state.economy.blue.points = 30;
      expect(capTest.trySpawnUnit('blue', 'chopper')).toBe(true);
    }
    capTest.state.economy.blue.points = 30;
    expect(capTest.trySpawnUnit('blue', 'chopper')).toBe(false);
    expect(capTest.state.economy.blue.deployNotice?.text).toContain('AIR CAP');
    // Hovertanks can still deploy into the 2 reserved slots (9/10 and 10/10)
    expect(capTest.trySpawnUnit('blue', 'tank')).toBe(true);
    expect(capTest.trySpawnUnit('blue', 'tank')).toBe(true);
    expect(capTest.state.economy.blue.activeUnits).toBe(10);
    // 11th unit at 10/10 (8 air + 2 tanks) gives UNIT CAP even when requesting an aircraft
    expect(capTest.trySpawnUnit('blue', 'tank')).toBe(false);
    expect(capTest.state.economy.blue.deployNotice?.text).toContain('UNIT CAP');
    expect(capTest.trySpawnUnit('blue', 'chopper')).toBe(false);
    expect(capTest.state.economy.blue.deployNotice?.text).toContain('UNIT CAP');

    // Veteran AI respects MAX_AIR_UNITS and deploys Hovertanks into the 2 reserved slots
    const aiCap = new BreakthroughEngine('solo', 'veteran');
    aiCap.startMatch('solo');
    for (let i = 0; i < 8; i++) {
      aiCap.state.economy.red.points = 30;
      aiCap.trySpawnUnit('red', 'chopper');
    }
    aiCap.state.economy.red.points = 30;
    aiCap.state.redBaseThreat = 0.8;
    const vet = new NullSaintAI('veteran');
    let vetSpawn: string | null = null;
    for (let i = 0; i < 200; i++) {
      const inp = vet.computeInput(aiCap.state, 0.1);
      if (inp.spawnRequest) {
        vetSpawn = inp.spawnRequest;
        break;
      }
    }
    expect(vetSpawn).toBe('tank');

    // Holding all 5 outposts with 0 tanks emits objective reminder & beacon on Saint Core;
    // standing on Saint Core without a tank explains only Hovertanks breach HQ
    const hintTest = new BreakthroughEngine('solo');
    hintTest.startMatch('solo');
    for (const s of hintTest.state.structures) {
      if (s.kind === 'outpost') s.owner = 'blue';
    }
    hintTest.step(1 / 60, idle, idle);
    expect(hintTest.state.announcement?.text).toContain('ALL OUTPOSTS HELD');
    expect(hintTest.state.markers.some((m) => m.label.includes('SEND TANK'))).toBe(true);

    const redBase = hintTest.state.structures.find((s) => s.id === 'base_red')!;
    hintTest.state.blueMech.x = redBase.x;
    hintTest.state.blueMech.z = redBase.z;
    hintTest.step(1 / 60, idle, idle);
    expect(hintTest.state.announcement?.text).toContain('ONLY A HOVERTANK');
  });
});

describe('HARD CURFEW — Boot Camp 4-Stage Flow & Reset Hygiene', () => {
  test('progresses cleanly through all 4 stages, Stage 3 scripted tank advances south, Stage 4 reaches Saint Core', () => {
    const engine = new BreakthroughEngine('tutorial');
    const tutorial = new TutorialController();
    engine.startMatch('tutorial');
    tutorial.setupMatch(engine);
    tutorial.update(engine);

    expect(engine.state.tutorial?.stepIndex).toBe(0);

    // Premature spawn & lane cycle blocked in Stage 1
    const filtered = tutorial.filterBlueInput(engine, {
      ...createIdleInput(),
      spawnRequest: 'tank',
      laneCycle: 'west',
    });
    expect(filtered.spawnRequest).toBeNull();
    expect(filtered.laneCycle).toBeNull();

    // Complete Stage 1: transform + reach waypoint
    engine.state.blueMech.mode = 'hover';
    engine.state.blueMech.x = 24;
    engine.state.blueMech.z = 6;
    tutorial.update(engine);
    expect(engine.state.tutorial?.stepIndex).toBe(1);

    // Complete Stage 2: capture Floodgate Square
    const plaza = engine.state.structures.find((s) => s.id === 'outpost_center')!;
    plaza.owner = 'blue';
    plaza.captureProgress = 1;
    tutorial.update(engine);
    expect(engine.state.tutorial?.stepIndex).toBe(2);

    // Verify Stage 3 scripted Red tank spawns at waypointIndex 4 and moves south (+Z)
    const redTank = engine.state.units.find((u) => u.team === 'red' && u.kind === 'tank')!;
    expect(redTank).toBeDefined();
    expect(redTank.waypointIndex).toBe(4);
    const startZ = redTank.z;
    for (let i = 0; i < 60; i++) {
      engine.step(1 / 60, createIdleInput(), createIdleInput());
    }
    expect(redTank.z).toBeGreaterThan(startZ + 2);

    // Clear Stage 3 targets -> advance to Stage 4
    engine.state.units = engine.state.units.filter((u) => u.id !== redTank.id);
    const northTurret = engine.state.structures.find((s) => s.id === 'turret_mid_n')!;
    northTurret.owner = 'neutral';
    tutorial.update(engine);
    expect(engine.state.tutorial?.stepIndex).toBe(3);

    // Stage 4: laneCycle still locked, spawn allowed
    const stage4Input = tutorial.filterBlueInput(engine, {
      ...createIdleInput(),
      spawnRequest: 'tank',
      laneCycle: 'east',
    });
    expect(stage4Input.spawnRequest).toBe('tank');
    expect(stage4Input.laneCycle).toBeNull();

    // Neutralize the guard turret and deploy escort tank -> verify victory
    const guard = engine.state.structures.find((s) => s.id === 'turret_red_w')!;
    guard.owner = 'neutral';
    engine.step(1 / 60, stage4Input, createIdleInput());
    tutorial.update(engine);

    for (let i = 0; i < 60 * 35; i++) {
      engine.step(1 / 60, createIdleInput(), createIdleInput());
      tutorial.update(engine);
      if (engine.state.phase === 'victory') break;
    }

    expect(engine.state.phase).toBe('victory');
    expect(engine.state.tutorial?.completed).toBe(true);
    // Tutorial wins do not inflate PvP/Solo sessionScore
    expect(engine.state.sessionScore.blue).toBe(0);

    // Transition cleanly to Solo mode -> zero leaked tutorial state/markers
    tutorial.reset();
    engine.startMatch('solo');
    expect(engine.state.tutorial).toBeNull();
    expect(engine.state.markers.length).toBe(0);
    expect(engine.state.redMech.alive).toBe(true);
  });
});

describe('HARD CURFEW — Hit-Stop & Session Score Persistence', () => {
  test('mech kill triggers hit-stop and rematch preserves session score', () => {
    const engine = new BreakthroughEngine('split');
    engine.startMatch('split');

    // Place Blue directly firing at low-HP Red mech
    engine.state.redMech.shield = 0;
    engine.state.redMech.hp = 10;
    engine.state.redMech.x = 0;
    engine.state.redMech.z = 20;
    engine.state.blueMech.x = 0;
    engine.state.blueMech.z = 25;
    engine.state.blueMech.aimYaw = Math.PI;

    let hitStopTriggered = false;
    for (let i = 0; i < 20; i++) {
      engine.step(
        1 / 60,
        { ...createIdleInput(), aimX: 0, aimZ: 20, firePrimary: true },
        createIdleInput(),
      );
      if (engine.state.hitStopActive) {
        hitStopTriggered = true;
        break;
      }
    }
    expect(hitStopTriggered).toBe(true);
    expect(engine.consumeHitStop(0.05)).toBe(0);
    // Remaining 0.025s consumed out of a 0.05s frame -> 0.025s left for simulation
    const remainder = engine.consumeHitStop(0.05);
    expect(remainder).toBeGreaterThan(0.02);
    expect(remainder).toBeLessThan(0.03);
    expect(engine.state.hitStopActive).toBe(false);

    // Dreadnought kill also triggers hit-stop
    engine.state.economy.red.points = 15;
    engine.trySpawnUnit('red', 'dreadnought', { x: 0, z: 20 });
    const dread = engine.state.units.find((u) => u.kind === 'dreadnought')!;
    dread.hp = 10;
    let dreadHitStop = false;
    for (let i = 0; i < 20; i++) {
      engine.step(
        1 / 60,
        { ...createIdleInput(), aimX: 0, aimZ: 20, firePrimary: true },
        createIdleInput(),
      );
      if (engine.state.hitStopActive) {
        dreadHitStop = true;
        break;
      }
    }
    expect(dreadHitStop).toBe(true);
    engine.consumeHitStop(0.05);
    engine.consumeHitStop(0.05);

    // Score a Blue win and verify rematch preserves sessionScore
    engine.state.economy.blue.points = 10;
    engine.trySpawnUnit('blue', 'tank');
    const tank = engine.state.units[0];
    tank.x = 0;
    tank.z = -63;
    const events = engine.step(1 / 60, createIdleInput(), createIdleInput());

    expect(engine.state.winner).toBe('blue');
    expect(engine.state.sessionScore.blue).toBe(1);
    expect(events.some((e) => e.type === 'victory' && e.winner === 'blue')).toBe(true);

    // Rematch preserves score
    engine.startMatch('split');
    expect(engine.state.sessionScore.blue).toBe(1);
    expect(engine.state.winner).toBeNull();
  });
});
