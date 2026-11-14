import assert from "node:assert/strict";
import test from "node:test";
import { BALL_R, GAP, PEG_R, poseAt, simulate, slotFrame } from "../plinko/public/physics.js";

const R = PEG_R + BALL_R;

function pathsOf(rows) {
  const out = [];
  for (let n = 0; n < 2 ** rows; n += 1) {
    out.push(Array.from({ length: rows }, (_, i) => (n >> i) & 1));
  }
  return out;
}

function samplePaths(rows, count) {
  const out = [Array(rows).fill(0), Array(rows).fill(1)];
  out.push(Array.from({ length: rows }, (_, i) => i % 2));
  out.push(Array.from({ length: rows }, (_, i) => (i % 2 === 0 ? 1 : 0)));
  let seed = (rows * 997) | 0;
  while (out.length < count) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    const bits = seed >>> 0;
    out.push(Array.from({ length: rows }, (_, i) => (bits >> (i % 24)) & 1));
  }
  return out;
}

function pegs(rows) {
  const list = [];
  for (let row = 0; row < rows; row += 1) {
    const count = row + 3;
    for (let index = 0; index < count; index += 1) {
      list.push({ x: index - (count - 1) / 2, y: row * GAP, row, index });
    }
  }
  return list;
}

function inspect(path) {
  const sim = simulate(path);
  const bodies = pegs(path.length);
  const limit = R * 0.955;
  let min = Infinity;
  let minAt = null;
  let maxJump = 0;
  for (let i = 0; i < sim.samples.length; i += 1) {
    const s = sim.samples[i];
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y), "sample is finite");
    if (i) {
      const prev = sim.samples[i - 1];
      assert.ok(s.t >= prev.t - 1e-9, "time moves forward");
      const jump = Math.hypot(s.x - prev.x, s.y - prev.y);
      if (jump > maxJump) maxJump = jump;
    }
    for (const peg of bodies) {
      const d = Math.hypot(s.x - peg.x, s.y - peg.y);
      if (d < min) minAt = { t: s.t, x: s.x, y: s.y, peg, d };
      if (d < min) min = d;
    }
  }
  const bin = slotFrame(path.length, sim.slot);
  const landed = poseAt(sim.samples, sim.landTime);
  const rest = sim.samples[sim.samples.length - 1];
  return { sim, min, minAt, maxJump, limit, bin, landed, rest };
}

function assertPhysical(path) {
  const shot = inspect(path);
  const { sim, bin, landed, rest } = shot;
  assert.equal(sim.slot, path.reduce((sum, bit) => sum + bit, 0));
  assert.equal(sim.hits.length, path.length);
  assert.ok(sim.landTime < sim.duration, "lands before the ball fades");
  assert.ok(shot.min >= shot.limit, `clips a peg by ${shot.limit - shot.min} at ${JSON.stringify(shot.minAt)}`);
  assert.ok(shot.maxJump < 0.2, `teleport of ${shot.maxJump}`);
  assert.ok(Math.abs(landed.x - bin.x) < 0.34, `landed x ${landed.x} slot ${bin.x}`);
  assert.ok(landed.y > bin.y && landed.y < bin.y + bin.h, `landed y ${landed.y} bin ${bin.y}`);
  assert.ok(Math.abs(rest.x - bin.x) <= 0.34, `rest x ${rest.x}`);
  assert.ok(sim.duration > path.length * 0.08 && sim.duration < path.length * 0.55 + 1.4);
  return shot;
}

test("every 8-row path bounces into the decided slot without crossing a peg", () => {
  for (const path of pathsOf(8)) assertPhysical(path);
});

test("12- and 16-row paths, including both edges, stay on the decided slot", () => {
  for (const rows of [12, 16]) {
    for (const path of samplePaths(rows, 48)) assertPhysical(path);
  }
});

test("the same path always replays the same flight", () => {
  const path = [1, 0, 1, 1, 0, 0, 1, 0];
  assert.deepEqual(simulate(path), simulate(path));
});
