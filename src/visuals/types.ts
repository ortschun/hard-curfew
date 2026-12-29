import { ArenaMap, FxEvent, GameState, Vec2 } from '../game/types';

/**
 * Contract between the simulation engine (src/game/*) and the 3D renderer (src/visuals/*).
 * The renderer owns Three.js scene setup, procedural meshes and materials, lighting, shaders,
 * particle effects, and camera tracking (single full-screen camera for 'solo' mode, and
 * side-by-side dual scissor cameras for 'split' couch 2P mode:
 *   - Left viewport (Metro, blue): looks North (-Z) from behind the blue mech
 *   - Right viewport (NULL SAINT, red): looks South (+Z) from behind the red mech
 * ).
 * It must never mutate GameState.
 */
export interface GameRenderer {
  init(container: HTMLElement, map: ArenaMap): void;
  render(state: GameState, events: FxEvent[], dt: number): void;
  /** Raycast screen coordinates onto the y=0 arena plane for mouse aiming (Blue camera). */
  screenToGround(clientX: number, clientY: number): Vec2 | null;
  dispose(): void;
}
