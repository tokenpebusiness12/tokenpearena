// Ballistic replay of a server path. The slot is already decided (one fair
// left/right per row). Between pegs the ball is the exact solution of
// constant gravity, and it leaves each peg from the shoulder that sends it
// the way the path says. The bucket is integrated: walls, floor, bounce.

export const GAP = 0.86;
export const TOP = 1.02;
export const PEG_R = 0.072;
export const BALL_R = 0.2;
export const SLOT_H = 0.78;
export const SLOT_GAP = 0.58
export const BIN_W = 0.9;
const R = PEG_R + BALL_R;
const G = 86;
const START_Y = -0.74;

export function layout(rows, cssWidth) {
  const width = Math.max(260, cssWidth || 560);
  const spacing = width / (rows + 3);
  const rowGap = spacing * GAP;
  const top = spacing * TOP;
  const slotHeight = spacing * SLOT_H;
  const height = top + ((rows - 1) * GAP + GAP * SLOT_GAP + SLOT_H) * spacing + spacing * 0.22;
  return {
    rows,
    width,
    spacing,
    rowGap,
    top,
    slotHeight,
    height,
    center: width / 2,
    pegR: spacing * PEG_R,
    ballR: spacing * BALL_R,
  };
}

export function pegCenter(row, index) {
  const count = row + 3;
  return { x: index - (count - 1) / 2, y: row * GAP };
}

export function slotFrame(rows, slot) {
  const top = (rows - 1) * GAP + GAP * SLOT_GAP;
  return { x: slot - rows / 2, y: top, h: SLOT_H };
}

function hash(path, row) {
  let h = 2166136261;
  for (let i = 0; i < path.length; i += 1) h = Math.imul(h ^ (path[i] + 1), 16777619);
  h = Math.imul(h ^ (row + 17), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

function pegsFor(rows) {
  const pegs = [];
  for (let row = 0; row < rows; row += 1) {
    const count = row + 3;
    for (let index = 0; index < count; index += 1) pegs.push(pegCenter(row, index));
  }
  return pegs;
}

function clears(x0, y0, vx, vy, T, pegs) {
  const steps = Math.max(12, Math.ceil(T * 360));
  const limit = R * 0.955;
  for (let i = 0; i <= steps; i += 1) {
    const tt = (T * i) / steps;
    const x = x0 + vx * tt;
    const y = y0 + vy * tt + 0.5 * G * tt * tt;
    for (let p = 0; p < pegs.length; p += 1) {
      const peg = pegs[p];
      const dx = x - peg.x;
      const dy = y - peg.y;
      if (dx * dx + dy * dy < limit * limit) return false;
    }
  }
  return true;
}

function plan(x, y, peg, dir, row, rows, path, pegs) {
  const wobble = (hash(path, row) - 0.5) * 0.1;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const theta = Math.max(0.16, 0.58 + wobble - attempt * 0.04);
    const hop = row === 0 ? 0 : Math.max(0, 0.2 * (1 - row / (rows + rows * 0.35)) - attempt * 0.016);
    const cx = peg.x + dir * Math.sin(theta) * R;
    const cy = peg.y - Math.cos(theta) * R;
    const dy = cy - y;
    if (dy < 0.06) continue;
    const vy0 = row === 0 ? 1.15 + attempt * 0.2 : -Math.sqrt(2 * G * hop);
    const disc = vy0 * vy0 + 2 * G * dy;
    if (disc <= 0) continue;
    const T = (-vy0 + Math.sqrt(disc)) / G;
    if (T < 0.045 || T > 0.55) continue;
    const vx = (cx - x) / T;
    if (!Number.isFinite(vx) || Math.abs(vx) > 9) continue;
    if (!clears(x, y, vx, vy0, T, pegs)) continue;
    return { cx, cy, vx, vy0, T };
  }
  const theta = 0.2;
  const cx = peg.x + dir * Math.sin(theta) * R;
  const cy = peg.y - Math.cos(theta) * R;
  const dy = Math.max(0.08, cy - y);
  const vy0 = 1.4;
  const T = (-vy0 + Math.sqrt(vy0 * vy0 + 2 * G * dy)) / G;
  return { cx, cy, vx: (cx - x) / T, vy0, T };
}

function pushArc(samples, t, x0, y0, vx, vy, T) {
  const steps = Math.max(8, Math.ceil(T * 240));
  let end = t;
  for (let i = 1; i <= steps; i += 1) {
    const tt = (T * i) / steps;
    end = t + tt;
    samples.push({
      t: end,
      x: x0 + vx * tt,
      y: y0 + vy * tt + 0.5 * G * tt * tt,
      vx,
      vy: vy + G * tt,
    });
  }
  return end;
}

function dropIntoBin(samples, t, x, y, vx, vy, slotX, floor, left, right) {
  const dt = 1 / 240;
  const limit = t + 1.6;
  let landTime = null;
  let calm = 0;
  while (t < limit) {
    vy += G * dt;
    vx *= Math.exp(-0.55 * dt);
    x += vx * dt;
    y += vy * dt;
    if (x < left) {
      x = left;
      vx = Math.abs(vx) * 0.46;
    } else if (x > right) {
      x = right;
      vx = -Math.abs(vx) * 0.46;
    }
    if (y >= floor) {
      y = floor;
      if (landTime === null) landTime = t;
      const impact = Math.abs(vy);
      vy = -impact * 0.38;
      vx *= 0.58;
      if (impact < 1.35 && Math.abs(vx) < 0.45) {
        calm += dt;
        vy = 0;
        vx *= 0.5;
        if (calm > 0.08) break;
      } else {
        calm = 0;
      }
    }
    t += dt;
    if (samples.length === 0 || t - samples[samples.length - 1].t >= dt * 0.5) {
      samples.push({ t, x, y, vx, vy });
    }
  }
  const rest = samples.length ? samples[samples.length - 1] : { x: slotX, y: floor };
  samples.push({ t: t + 0.42, x: rest.x, y: floor, vx: 0, vy: 0 });
  return { landTime: landTime ?? t, duration: t + 0.42 };
}

// Samples are in spacing-units: x is offset from the board center, y is down
// from the first peg row. `hits` fire when the ball strikes a peg.
export function simulate(path) {
  const rows = path.length;
  const pegs = pegsFor(rows);
  const samples = [{ t: 0, x: 0, y: START_Y, vx: 0, vy: 0 }];
  const hits = [];
  let t = 0;
  let x = 0;
  let y = START_Y;
  let rights = 0;

  for (let row = 0; row < rows; row += 1) {
    const dir = path[row] ? 1 : -1;
    const peg = pegCenter(row, rights + 1);
    const leg = plan(x, y, peg, dir, row, rows, path, pegs);
    t = pushArc(samples, t, x, y, leg.vx, leg.vy0, leg.T);
    x = leg.cx;
    y = leg.cy;
    hits.push({ t, row, index: rights + 1 });
    rights += path[row] ? 1 : 0;
  }

  const slot = rights;
  const bin = slotFrame(rows, slot);
  const mouthY = bin.y + BALL_R * 0.35;
  const dy = Math.max(0.08, mouthY - y);
  const vy0 = -Math.sqrt(2 * G * 0.045);
  const disc = vy0 * vy0 + 2 * G * dy;
  const T = (-vy0 + Math.sqrt(disc)) / G;
  const vx = (bin.x - x) / T;
  const intoBin = clears(x, y, vx, vy0, T, pegs) ? { vx, vy0, T } : { vx, vy0: 1.2, T: (-1.2 + Math.sqrt(1.44 + 2 * G * dy)) / G };
  t = pushArc(samples, t, x, y, intoBin.vx, intoBin.vy0, intoBin.T);
  x = samples[samples.length - 1].x;
  y = samples[samples.length - 1].y;
  const impact = samples[samples.length - 1];
  const lip = bin.h - BALL_R - 0.02;
  const inset = Math.max(0.04, BIN_W / 2 - BALL_R - 0.012);
  const settled = dropIntoBin(
    samples,
    t,
    x,
    y,
    impact.vx,
    impact.vy,
    bin.x,
    bin.y + lip,
    bin.x - inset,
    bin.x + inset,
  );

  return { samples, hits, slot, landTime: settled.landTime, duration: settled.duration };
}

export function poseAt(samples, time) {
  if (time <= samples[0].t) return samples[0];
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t < time) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const span = b.t - a.t || 1;
  const u = Math.min(1, Math.max(0, (time - a.t) / span));
  return {
    t: time,
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    vx: a.vx + (b.vx - a.vx) * u,
    vy: a.vy + (b.vy - a.vy) * u,
  };
}
