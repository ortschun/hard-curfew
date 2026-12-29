import type { ArenaMap, GameState, MechState, Owner, Team } from '../game/types';

const TONE: Record<Owner, string> = { blue: '#2cc4ff', red: '#ff3858', neutral: '#ffb830' };
const PAD = 7;

/** One player's radar. The far edge is always the enemy's: north-up for Metro, south-up for NULL SAINT. */
export class Radar {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly size: number;
  /** World metres to CSS pixels; negative turns the map round for the red side. */
  private readonly scale: number;

  constructor(canvas: HTMLCanvasElement, private readonly map: ArenaMap, private readonly viewer: Team) {
    this.size = canvas.width;
    const dpr = 2;
    canvas.width = canvas.height = this.size * dpr;
    this.ctx = canvas.getContext('2d')!;
    this.ctx.scale(dpr, dpr);
    const fit = (this.size - PAD * 2) / Math.max(map.width, map.depth);
    this.scale = viewer === 'red' ? -fit : fit;
  }

  draw(state: GameState): void {
    const { ctx, map, size } = this;
    const at = (x: number, z: number): [number, number] => [size / 2 + x * this.scale, size / 2 + z * this.scale];
    const rect = (x: number, z: number, w: number, d: number) => {
      const [px, py] = at(x, z);
      const k = Math.abs(this.scale);
      ctx.fillRect(px - (w * k) / 2, py - (d * k) / 2, w * k, d * k);
    };
    const dot = (x: number, z: number, r: number) => {
      ctx.beginPath();
      ctx.arc(...at(x, z), r, 0, Math.PI * 2);
    };

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(120, 160, 210, 0.08)';
    rect(0, 0, map.width, map.depth);
    ctx.fillStyle = 'rgba(0, 210, 190, 0.3)';
    for (const c of map.canals) rect(c.x, c.z, c.w, c.d);
    ctx.fillStyle = 'rgba(150, 175, 215, 0.24)';
    for (const b of map.blocks) rect(b.x, b.z, b.w, b.d);

    // Highlight the viewer's currently active deployment lane brightly on their own radar
    const econ = state.economy[this.viewer];
    const lanePts = map.lanes[econ.activeLane];
    if (lanePts && lanePts.length > 1) {
      const pts = this.viewer === 'blue' ? lanePts : [...lanePts].reverse();
      ctx.save();
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const [px, py] = at(p.x, p.z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      // Outer soft glow
      ctx.strokeStyle = this.viewer === 'blue' ? 'rgba(44, 196, 255, 0.28)' : 'rgba(255, 56, 88, 0.28)';
      ctx.lineWidth = econ.lanePinned ? 5.5 : 4.2;
      ctx.stroke();
      // Crisp animated dashed core line moving toward enemy HQ
      ctx.strokeStyle = this.viewer === 'blue' ? '#6ce0ff' : '#ff6b84';
      ctx.lineWidth = econ.lanePinned ? 2.1 : 1.5;
      if (!econ.lanePinned) {
        ctx.setLineDash([4, 3]);
        ctx.lineDashOffset = -(state.time * 14);
      }
      ctx.stroke();
      ctx.restore();
    }

    for (const s of state.structures) {
      ctx.fillStyle = TONE[s.owner];
      if (s.kind === 'base') rect(s.x, s.z, 15, 9);
      else if (s.kind === 'turret') rect(s.x, s.z, 3.6, 3.6);
      else {
        dot(s.x, s.z, 3.4);
        ctx.fill();
      }
    }

    const pulse = 0.5 + 0.5 * Math.sin(state.time * 6);
    ctx.lineWidth = 1.5;
    for (const m of state.markers) {
      if (m.viewer && m.viewer !== 'both' && m.viewer !== this.viewer) continue;
      ctx.strokeStyle = TONE[m.tone];
      dot(m.x, m.z, 5 + pulse * 3);
      ctx.stroke();
    }

    for (const u of state.units) {
      ctx.fillStyle = u.team === 'blue' ? '#9be9ff' : '#ff9dab';
      const s = u.kind === 'dreadnought' ? 5 : u.kind === 'tank' ? 4 : 2.8;
      const [x, y] = at(u.x, u.z);
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
    }
    this.mech(state.redMech, at);
    this.mech(state.blueMech, at);
  }

  /** Arrowhead along the line of fire; the viewer's own is larger. */
  private mech(m: MechState, at: (x: number, z: number) => [number, number]): void {
    if (!m.alive) return;
    const { ctx } = this;
    const k = m.team === this.viewer ? 1.25 : 1;
    ctx.save();
    ctx.translate(...at(m.x, m.z));
    ctx.rotate(-m.aimYaw + (this.scale < 0 ? Math.PI : 0));
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.moveTo(0, 6);
    ctx.lineTo(4, -4);
    ctx.lineTo(0, -2);
    ctx.lineTo(-4, -4);
    ctx.closePath();
    ctx.fillStyle = TONE[m.team];
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.1;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
