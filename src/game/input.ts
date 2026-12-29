import { GameState, LaneId, PlayerInput, PlayMode, Team, UnitKind, Vec2 } from './types';

export interface AimResolver {
  screenToGround(clientX: number, clientY: number): Vec2 | null;
}

/**
 * Handles Couch 2P Split-Screen (shared keyboard + up to 2 Gamepads) AND Solo (WASD + Mouse or Gamepad 0).
 *
 * Player 1 (Blue — Metro Tactical):
 *   - Solo: WASD move, Mouse aim, LMB / F / Space primary, RMB / G missiles, Left Shift / E transform,
 *     1/2/3 deploy, Z / X / C direct lane pin (Left / Mid / Right; tap again to return to auto-follow)
 *   - Split: WASD move, F primary, G missiles, Left Shift / E transform, 1/2/3 deploy, Z / X / C lane pin
 *   - Gamepad 0 (both modes): L-Stick move, R-Stick aim, R2 primary, L2 missiles, L1/Y transform,
 *     X/A/B deploy (Tank/Chopper/Dreadnought), D-pad Left/Up/Right direct lane pin
 *
 * Player 2 (Red — NULL SAINT — Split-Screen):
 *   - Keyboard: Arrow keys move (screen-relative: Up pushes South toward Metro HQ!),
 *     K / / / , / Numpad1 primary, L / . / Numpad2 missiles, Right Shift / ; / Numpad0 transform,
 *     8/9/0 (or Numpad 7/8/9) deploy, I / O / P direct lane pin (Left / Mid / Right from P2's view)
 *   - Gamepad 1: same layout as Gamepad 0, automatically screen-relative to Red camera
 */
export class InputController {
  private keys = new Set<string>();
  private mouseX = window.innerWidth * 0.5;
  private mouseY = window.innerHeight * 0.5;
  private mouseLeft = false;
  private mouseRight = false;
  private mouseMovedRecently = false;

  private pendingSpawn: Record<Team, UnitKind | null> = { blue: null, red: null };
  private pendingLanePin: Record<Team, LaneId | null> = { blue: null, red: null };
  private prevGpButtons: Map<number, boolean[]> = new Map();

  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onMouseMoveBound: (e: MouseEvent) => void;
  private onMouseDownBound: (e: MouseEvent) => void;
  private onMouseUpBound: (e: MouseEvent) => void;
  private onContextMenuBound: (e: MouseEvent) => void;
  private onBlurBound: () => void;

  constructor() {
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.keys.delete(e.code);
    this.onMouseMoveBound = (e) => {
      this.mouseX = e.clientX;
      this.mouseY = e.clientY;
      this.mouseMovedRecently = true;
    };
    this.onMouseDownBound = (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('button, a, input, select, .player-hud, .top-bar, .title-overlay, .end-overlay, .tutorial-card')) {
        return;
      }
      if (e.button === 0) this.mouseLeft = true;
      if (e.button === 2) this.mouseRight = true;
    };
    this.onMouseUpBound = (e) => {
      if (e.button === 0) this.mouseLeft = false;
      if (e.button === 2) this.mouseRight = false;
    };
    this.onContextMenuBound = (e) => e.preventDefault();
    this.onBlurBound = () => {
      this.keys.clear();
      this.mouseLeft = false;
      this.mouseRight = false;
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('contextmenu', this.onContextMenuBound);
    window.addEventListener('blur', this.onBlurBound);
  }

  public requestSpawn(team: Team, kind: UnitKind): void {
    this.pendingSpawn[team] = kind;
  }

  public requestLanePin(team: Team, lane: LaneId): void {
    this.pendingLanePin[team] = lane;
  }

  public resetPending(): void {
    this.pendingSpawn.blue = null;
    this.pendingSpawn.red = null;
    this.pendingLanePin.blue = null;
    this.pendingLanePin.red = null;
  }

  public getConnectedGamepadCount(): number {
    if (!navigator.getGamepads) return 0;
    return Array.from(navigator.getGamepads()).filter(Boolean).length;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    const isFresh = !this.keys.has(e.code);
    this.keys.add(e.code);
    if (!isFresh) return;

    // Player 1 unit spawning & direct lane pin (Left / Mid / Right)
    if (e.code === 'Digit1') this.pendingSpawn.blue = 'tank';
    if (e.code === 'Digit2') this.pendingSpawn.blue = 'chopper';
    if (e.code === 'Digit3') this.pendingSpawn.blue = 'dreadnought';
    if (e.code === 'KeyZ') this.pendingLanePin.blue = 'west';
    if (e.code === 'KeyX') this.pendingLanePin.blue = 'center';
    if (e.code === 'KeyC') this.pendingLanePin.blue = 'east';

    // Player 2 unit spawning & direct lane pin (Left / Mid / Right from P2's south-facing view!)
    if (e.code === 'Digit8' || e.code === 'Numpad7') this.pendingSpawn.red = 'tank';
    if (e.code === 'Digit9' || e.code === 'Numpad8') this.pendingSpawn.red = 'chopper';
    if (e.code === 'Digit0' || e.code === 'Numpad9') this.pendingSpawn.red = 'dreadnought';
    if (e.code === 'KeyI') this.pendingLanePin.red = 'east';
    if (e.code === 'KeyO') this.pendingLanePin.red = 'center';
    if (e.code === 'KeyP') this.pendingLanePin.red = 'west';
  }

  public sampleBlue(state: GameState, playMode: PlayMode, aimResolver: AimResolver): PlayerInput {
    let moveX = 0;
    let moveZ = 0;

    if (this.keys.has('KeyA')) moveX -= 1;
    if (this.keys.has('KeyD')) moveX += 1;
    if (this.keys.has('KeyW')) moveZ -= 1;
    if (this.keys.has('KeyS')) moveZ += 1;

    let firePrimary = this.keys.has('KeyF');
    let fireSecondary = this.keys.has('KeyG');
    let toggleTransform = this.keys.has('ShiftLeft') || this.keys.has('KeyE');
    let aimX = Number.NaN;
    let aimZ = Number.NaN;

    if (playMode === 'solo' || playMode === 'tutorial') {
      firePrimary = firePrimary || this.mouseLeft || this.keys.has('Space');
      fireSecondary = fireSecondary || this.mouseRight;
      if (this.mouseMovedRecently) {
        const ground = aimResolver.screenToGround(this.mouseX, this.mouseY);
        if (ground) {
          aimX = ground.x;
          aimZ = ground.z;
        }
      }
    }

    // Gamepad 0 overlay for Player 1
    const gp = this.sampleGamepad(0, state.blueMech.x, state.blueMech.z, false, 'blue');
    if (gp) {
      if (Math.hypot(gp.moveX, gp.moveZ) > 0.15) {
        moveX = gp.moveX;
        moveZ = gp.moveZ;
      }
      if (Number.isFinite(gp.aimX) && Number.isFinite(gp.aimZ)) {
        aimX = gp.aimX;
        aimZ = gp.aimZ;
      }
      firePrimary = firePrimary || gp.firePrimary;
      fireSecondary = fireSecondary || gp.fireSecondary;
      toggleTransform = toggleTransform || gp.toggleTransform;
    }

    const lanePinToggle = this.pendingLanePin.blue;
    this.pendingLanePin.blue = null;

    const spawnRequest = this.pendingSpawn.blue;
    this.pendingSpawn.blue = null;

    return {
      moveX,
      moveZ,
      aimX,
      aimZ,
      firePrimary,
      fireSecondary,
      toggleTransform,
      spawnRequest,
      laneCycle: null,
      lanePinToggle,
    };
  }

  public sampleRed(state: GameState): PlayerInput {
    // Screen-relative movement for Red camera (which looks South / +Z):
    // Up -> +Z, Down -> -Z, Right -> -X, Left -> +X
    let screenX = 0;
    let screenY = 0;

    if (this.keys.has('ArrowLeft')) screenX -= 1;
    if (this.keys.has('ArrowRight')) screenX += 1;
    if (this.keys.has('ArrowUp')) screenY += 1;
    if (this.keys.has('ArrowDown')) screenY -= 1;

    let moveX = -screenX;
    let moveZ = screenY;

    let firePrimary =
      this.keys.has('KeyK') || this.keys.has('Slash') || this.keys.has('Numpad1') || this.keys.has('Comma');
    let fireSecondary =
      this.keys.has('KeyL') || this.keys.has('Period') || this.keys.has('Numpad2');
    let toggleTransform =
      this.keys.has('ShiftRight') || this.keys.has('Semicolon') || this.keys.has('Numpad0');

    let aimX = Number.NaN;
    let aimZ = Number.NaN;

    // Gamepad 1 overlay for Player 2 (camera rotated 180 deg)
    const gp = this.sampleGamepad(1, state.redMech.x, state.redMech.z, true, 'red');
    if (gp) {
      if (Math.hypot(gp.moveX, gp.moveZ) > 0.15) {
        moveX = gp.moveX;
        moveZ = gp.moveZ;
      }
      if (Number.isFinite(gp.aimX) && Number.isFinite(gp.aimZ)) {
        aimX = gp.aimX;
        aimZ = gp.aimZ;
      }
      firePrimary = firePrimary || gp.firePrimary;
      fireSecondary = fireSecondary || gp.fireSecondary;
      toggleTransform = toggleTransform || gp.toggleTransform;
    }

    const lanePinToggle = this.pendingLanePin.red;
    this.pendingLanePin.red = null;

    const spawnRequest = this.pendingSpawn.red;
    this.pendingSpawn.red = null;

    return {
      moveX,
      moveZ,
      aimX,
      aimZ,
      firePrimary,
      fireSecondary,
      toggleTransform,
      spawnRequest,
      laneCycle: null,
      lanePinToggle,
    };
  }

  private sampleGamepad(
    index: number,
    mechX: number,
    mechZ: number,
    flipForSouthCamera: boolean,
    team: Team,
  ): {
    moveX: number;
    moveZ: number;
    aimX: number;
    aimZ: number;
    firePrimary: boolean;
    fireSecondary: boolean;
    toggleTransform: boolean;
  } | null {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    const gp = pads[index];
    if (!gp) return null;

    const deadzone = 0.18;
    const lx = Math.abs(gp.axes[0] ?? 0) > deadzone ? gp.axes[0] : 0;
    const ly = Math.abs(gp.axes[1] ?? 0) > deadzone ? gp.axes[1] : 0;
    const rx = Math.abs(gp.axes[2] ?? 0) > 0.25 ? gp.axes[2] : 0;
    const ry = Math.abs(gp.axes[3] ?? 0) > 0.25 ? gp.axes[3] : 0;

    const sign = flipForSouthCamera ? -1 : 1;
    const moveX = lx * sign;
    const moveZ = ly * sign;

    let aimX = Number.NaN;
    let aimZ = Number.NaN;
    if (Math.hypot(rx, ry) > 0.25) {
      aimX = mechX + rx * sign * 20;
      aimZ = mechZ + ry * sign * 20;
    }

    const btn = (i: number) => Boolean(gp.buttons[i]?.pressed);
    const prev = this.prevGpButtons.get(index) ?? [];
    const justPressed = (i: number) => btn(i) && !prev[i];

    // Spawn buttons: X(2)=Tank, A(0)=Chopper, B(1)=Dreadnought
    if (justPressed(2)) this.pendingSpawn[team] = 'tank';
    if (justPressed(0)) this.pendingSpawn[team] = 'chopper';
    if (justPressed(1)) this.pendingSpawn[team] = 'dreadnought';

    // Direct lane pin on D-pad: Left(14), Up(12)=Mid, Right(15) — screen-relative!
    if (justPressed(14)) this.pendingLanePin[team] = flipForSouthCamera ? 'east' : 'west';
    if (justPressed(12)) this.pendingLanePin[team] = 'center';
    if (justPressed(15)) this.pendingLanePin[team] = flipForSouthCamera ? 'west' : 'east';

    this.prevGpButtons.set(
      index,
      gp.buttons.map((b) => b.pressed),
    );

    return {
      moveX,
      moveZ,
      aimX,
      aimZ,
      firePrimary: btn(7), // R2 / RT
      fireSecondary: btn(6), // L2 / LT
      toggleTransform: btn(4) || btn(3), // L1 / Triangle / Y
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('contextmenu', this.onContextMenuBound);
    window.removeEventListener('blur', this.onBlurBound);
  }
}
