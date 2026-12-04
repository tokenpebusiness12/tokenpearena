import { createHouse } from "/house.js";
import { api, money } from "/ui.js";
import { BIN_W, layout, pegCenter, poseAt, simulate, slotFrame } from "./physics.js";

const $ = (id) => document.getElementById(id);
const canvas = $("board");
const ctx = canvas.getContext("2d");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const PEG = "#f2f6f8";
const SLOT_INK = "#1a1208";
const LOW = [255, 196, 0];
const HIGH = [255, 0, 55];

let paytable = null;
let requestInFlight = false;
let inflight = [];
let serverCents = 0;
let serverView = null;
let balls = [];
let pops = [];
let floaters = [];
let raf = 0;
let audioCtx = null;

const house = createHouse({
  game: "plinko",
  label: "Plinko",
  renderGame,
  preview: () => drawBoard(),
  historyHead: "<th>Rows</th><th>Risk</th>",
  historyRow: (row) => `<td>${row.rows}</td><td>${row.risk}</td>`,
  holdApply: () => requestInFlight || inflight.some((ball) => !ball.landed),
});

function betValue() {
  return Number($("bet").value) || 0;
}

function shownCents() {
  const pending = inflight.filter((ball) => !ball.landed).reduce((sum, ball) => sum + ball.winCents, 0);
  return Math.max(0, serverCents - pending);
}

function formatMult(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  const text = Number.isInteger(rounded) ? String(rounded) : String(rounded);
  return `${text}×`;
}

function boardChoice() {
  const live = balls.find((ball) => !ball.gone);
  const marked = live || pops[pops.length - 1] || floaters[floaters.length - 1];
  return {
    rows: marked?.rows || Number($("rows").value),
    risk: marked?.risk || $("risk").value,
  };
}

function paintMoney() {
  const cents = shownCents();
  const text = money(cents / 100);
  $("balance").textContent = text;
  if (!$("cashout-bar").hidden) $("cashout-btn").textContent = `End session and cash out ${text}`;
  const betCents = Math.round(betValue() * 100);
  $("drop").disabled = requestInFlight || betCents < 1 || cents < betCents;
  const flying = balls.some((ball) => !ball.gone) || pops.length > 0;
  $("rows").disabled = flying;
  $("risk").disabled = flying;
}

function renderGame(view) {
  if (!requestInFlight && inflight.length === 0) {
    serverCents = view.session.balanceCents;
    serverView = view;
  }
  paintMoney();
  const last = view.history?.[0];
  $("drop-note").textContent = last
    ? `Last drop: ${formatMult(last.multiplier)} on ${money(last.betUsd)} paid ${money(last.winUsd)}.`
    : "Edges pay the most and land the least.";
  if (!balls.some((ball) => !ball.gone) && !$("game").hidden) drawBoard();
}

function resize(rows) {
  const g = layout(rows, canvas.clientWidth || 560);
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(g.width * ratio);
  const h = Math.round(g.height * ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  canvas.style.height = `${g.height}px`;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return g;
}

function slotColor(x100, max) {
  const t = x100 <= 100 || max <= 100 ? 0 : Math.log(x100 / 100) / Math.log(max / 100);
  const mix = LOW.map((channel, i) => Math.round(channel + (HIGH[i] - channel) * t));
  return mix;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function flashFor(row, index, now) {
  let best = 0;
  for (const ball of balls) {
    if (ball.gone) continue;
    const elapsed = ball.skip ? ball.sim.duration : (now - ball.start) / 1000;
    for (const hit of ball.sim.hits) {
      if (hit.row !== row || hit.index !== index || elapsed < hit.t) continue;
      best = Math.max(best, Math.max(0, 1 - (elapsed - hit.t) / 0.2));
    }
  }
  return best;
}

function popFor(slot, now) {
  let best = 0;
  for (const pop of pops) {
    if (pop.slot !== slot) continue;
    const age = (now - pop.at) / 1000;
    if (age < 0 || age > 0.55) continue;
    best = Math.max(best, Math.sin((age / 0.55) * Math.PI));
  }
  return best;
}

function drawBoard(now = performance.now()) {
  const { rows, risk } = boardChoice();
  const g = resize(rows);
  ctx.clearRect(0, 0, g.width, g.height);

  for (let row = 0; row < rows; row += 1) {
    const count = row + 3;
    for (let index = 0; index < count; index += 1) {
      const peg = pegCenter(row, index);
      const x = g.center + peg.x * g.spacing;
      const y = g.top + peg.y * g.spacing;
      const flash = flashFor(row, index, now);
      const radius = g.pegR * (1 + flash * 0.45);
      if (flash > 0) {
        ctx.fillStyle = `rgba(255,255,255,${flash * 0.28})`;
        ctx.beginPath();
        ctx.arc(x, y, radius + g.spacing * 0.07 * flash, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = flash > 0.2 ? "#ffffff" : PEG;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const table = paytable?.[rows]?.[risk] || [];
  const max = Math.max(...table, 100);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  table.forEach((x100, slot) => {
    const bin = slotFrame(rows, slot);
    const x = g.center + bin.x * g.spacing;
    const y = g.top + bin.y * g.spacing;
    const w = g.spacing * BIN_W;
    const h = bin.h * g.spacing;
    const pop = popFor(slot, now);
    const lift = pop * Math.min(12, g.spacing * 0.22);
    const [r, gc, b] = slotColor(x100, max);
    const bright = 1 + pop * 0.18;
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    roundRect(x - w / 2, y + 3 - lift * 0.2, w, h, 5);
    const grad = ctx.createLinearGradient(x, y - lift, x, y - lift + h);
    grad.addColorStop(0, `rgb(${Math.min(255, r * bright)},${Math.min(255, gc * bright)},${Math.min(255, b * bright)})`);
    grad.addColorStop(1, `rgb(${Math.round(r * 0.78)},${Math.round(gc * 0.72)},${Math.round(b * 0.72)})`);
    ctx.fillStyle = grad;
    roundRect(x - w / 2, y - lift, w, h, 5);
    let size = Math.max(8, Math.min(15, g.spacing * 0.3));
    const label = formatMult(x100 / 100);
    ctx.fillStyle = SLOT_INK;
    do {
      ctx.font = `800 ${size}px Figtree, sans-serif`;
      size -= 0.5;
    } while (size > 7 && ctx.measureText(label).width > w - 4);
    ctx.fillText(label, x, y - lift + h / 2);
  });

  const live = balls.filter((ball) => !ball.gone);
  for (const ball of live) {
    const elapsed = ball.skip ? ball.sim.duration : (now - ball.start) / 1000;
    const alpha = elapsed <= ball.sim.duration ? 1 : Math.max(0, 1 - (elapsed - ball.sim.duration) / 0.28);
    for (const lag of [0.07, 0.045, 0.022]) {
      if (elapsed - lag <= 0) continue;
      drawBall(g, poseAt(ball.sim.samples, elapsed - lag), alpha * 0.16, true);
    }
    drawBall(g, poseAt(ball.sim.samples, Math.min(elapsed, ball.sim.duration)), alpha, false);
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const floater of floaters) {
    const age = (now - floater.at) / 1000;
    if (age < 0 || age > 0.95) continue;
    const bin = slotFrame(rows, floater.slot);
    const x = g.center + bin.x * g.spacing;
    const y = g.top + bin.y * g.spacing - age * g.spacing * 0.85;
    ctx.globalAlpha = Math.max(0, 1 - age / 0.95);
    ctx.font = `800 ${Math.max(13, g.spacing * 0.42)}px Figtree, sans-serif`;
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.strokeText(floater.text, x, y);
    ctx.fillStyle = floater.hot ? "#ffffff" : "#ffe08a";
    ctx.fillText(floater.text, x, y);
    ctx.globalAlpha = 1;
  }
}

function drawBall(g, pose, alpha, trail) {
  if (alpha <= 0) return;
  const x = g.center + pose.x * g.spacing;
  const y = g.top + pose.y * g.spacing;
  const radius = g.ballR * (trail ? 0.72 : 1);
  ctx.save();
  ctx.globalAlpha = alpha;
  if (!trail) {
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    ctx.beginPath();
    ctx.ellipse(x + 1, y + radius * 0.78, radius * 0.68, radius * 0.26, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const speed = Math.hypot(pose.vx, pose.vy);
  const stretch = trail ? 0 : Math.min(0.12, speed / 55);
  const angle = Math.atan2(pose.vy, pose.vx || 0.0001);
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(1 + stretch, Math.max(0.8, 1 - stretch * 0.6));
  const grad = ctx.createRadialGradient(-radius * 0.32, -radius * 0.38, radius * 0.12, 0, 0, radius);
  grad.addColorStop(0, "#fff7fb");
  grad.addColorStop(0.45, "#ff4b78");
  grad.addColorStop(1, "#9d123c");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();
  if (!trail) {
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.beginPath();
    ctx.ellipse(-radius * 0.26, -radius * 0.32, radius * 0.26, radius * 0.14, -0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function unlockAudio() {
  if (reduceMotion) return;
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch {
    audioCtx = null;
  }
}

function blip(freq, dur, gain, type = "triangle") {
  if (!audioCtx) return;
  const t0 = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const amp = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * 0.65), t0 + dur);
  amp.gain.setValueAtTime(gain, t0);
  amp.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(amp).connect(audioCtx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function playHits(ball, elapsed) {
  if (!audioCtx || ball.skip) return;
  while (ball.heard < ball.sim.hits.length && ball.sim.hits[ball.heard].t <= elapsed) {
    const hit = ball.sim.hits[ball.heard];
    if (elapsed - hit.t < 0.09) blip(340 + hit.row * 32, 0.055, 0.045);
    ball.heard += 1;
  }
}

function landSound(mult) {
  if (!audioCtx) return;
  const notes = mult >= 10 ? [523, 659, 784] : mult >= 1 ? [392, 523] : [180, 140];
  notes.forEach((freq, i) => {
    const t0 = audioCtx.currentTime + i * 0.06;
    const osc = audioCtx.createOscillator();
    const amp = audioCtx.createGain();
    osc.type = mult >= 1 ? "sine" : "triangle";
    osc.frequency.setValueAtTime(freq, t0);
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.exponentialRampToValueAtTime(0.06, t0 + 0.02);
    amp.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
    osc.connect(amp).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.24);
  });
}

function patchedView() {
  const landed = new Set(inflight.filter((ball) => ball.landed).map((ball) => ball.nonce));
  const live = new Set(inflight.map((ball) => ball.nonce));
  const cents = shownCents();
  return {
    ...serverView,
    history: serverView.history.filter((row) => !live.has(row.nonce) || landed.has(row.nonce)),
    session: {
      ...serverView.session,
      phase: "playing",
      balanceCents: cents,
      balanceUsd: (cents / 100).toFixed(2),
    },
  };
}

function flush() {
  if (requestInFlight || !serverView) return;
  if (inflight.some((ball) => !ball.landed)) {
    house.apply(patchedView());
    return;
  }
  if (!inflight.length) return;
  const view = serverView;
  inflight = [];
  house.apply(view);
}

function settle(ball) {
  const now = performance.now();
  pops.push({ slot: ball.slot, at: now, rows: ball.rows, risk: ball.risk });
  floaters.push({
    slot: ball.slot,
    at: now,
    rows: ball.rows,
    risk: ball.risk,
    text: formatMult(ball.multiplier),
    hot: ball.multiplier >= 1,
  });
  landSound(ball.multiplier);
  canvas.setAttribute("aria-label", `Plinko board. Last ball paid ${formatMult(ball.multiplier)}.`);
  if (ball.multiplier >= 2) house.toast(`${formatMult(ball.multiplier)} — ${money(ball.winCents / 100)} paid.`, "ok");
  flush();
}

function frame(now) {
  raf = 0;
  if ($("game").hidden) {
    balls = [];
    pops = [];
    floaters = [];
    return;
  }
  pops = pops.filter((pop) => now - pop.at < 700);
  floaters = floaters.filter((floater) => now - floater.at < 1000);
  for (const ball of balls) {
    if (ball.gone) continue;
    const elapsed = ball.skip ? ball.sim.landTime : (now - ball.start) / 1000;
    playHits(ball, elapsed);
    if (!ball.landed && elapsed >= ball.sim.landTime) {
      ball.landed = true;
      settle(ball);
    }
    if (!ball.skip && elapsed >= ball.sim.duration + 0.28) ball.gone = true;
    if (ball.skip && ball.landed) ball.gone = true;
  }
  drawBoard(now);
  const moving = balls.some((ball) => !ball.gone) || pops.length > 0 || floaters.length > 0;
  if (moving) raf = requestAnimationFrame(frame);
  else {
    balls = [];
    paintMoney();
  }
}

function ensureLoop() {
  if (!raf) raf = requestAnimationFrame(frame);
}

function launch(drop, rows, risk) {
  const sim = simulate(drop.path);
  const ball = {
    sim,
    rows,
    risk,
    slot: drop.slot,
    nonce: drop.nonce,
    multiplier: drop.multiplier,
    winCents: drop.winCents,
    landed: false,
    heard: 0,
    gone: false,
    skip: reduceMotion,
    start: performance.now(),
  };
  balls.push(ball);
  inflight.push(ball);
  ensureLoop();
}

async function dropBall() {
  if (requestInFlight || $("game").hidden) return;
  const betCents = Math.round(betValue() * 100);
  if (betCents < 1 || shownCents() < betCents) return;
  unlockAudio();
  requestInFlight = true;
  paintMoney();
  const rows = Number($("rows").value);
  const risk = $("risk").value;
  const res = await house.act(
    "drop",
    { betUsd: betValue().toFixed(2), rows, risk },
    { defer: true },
  );
  requestInFlight = false;
  const drop = res?.outcome?.drop;
  if (!drop || !res.session) {
    paintMoney();
    flush();
    return;
  }
  serverView = res;
  serverCents = res.session.balanceCents;
  launch(drop, rows, risk);
  paintMoney();
  flush();
}

document.querySelector(".quick").addEventListener("click", (event) => {
  const kind = event.target.dataset.bet;
  if (!kind) return;
  const balance = shownCents() / 100;
  let next = betValue();
  if (kind === "half") next /= 2;
  if (kind === "double") next *= 2;
  if (kind === "max") next = balance;
  $("bet").value = Math.max(0.01, Math.min(balance || 0.01, Math.floor(next * 100) / 100)).toFixed(2);
  paintMoney();
});

$("bet").addEventListener("input", paintMoney);

for (const id of ["rows", "risk"]) {
  $(id).addEventListener("change", () => {
    if (!balls.some((ball) => !ball.gone)) drawBoard();
  });
}

$("drop").addEventListener("click", () => {
  dropBall();
});

window.addEventListener("keydown", (event) => {
  if ($("game").hidden) return;
  const tag = document.activeElement?.tagName;
  const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  if (event.target?.id === "drop") return;
  if (event.key === "Enter" && tag !== "SELECT") {
    event.preventDefault();
    dropBall();
    return;
  }
  if (event.code === "Space" && !typing) {
    event.preventDefault();
    dropBall();
  }
});

window.addEventListener("resize", () => {
  if (!raf && !$("game").hidden) drawBoard();
});

api("/api/plinko/paytable")
  .then((res) => {
    paytable = res.paytable;
    if (!$("game").hidden && !balls.some((ball) => !ball.gone)) drawBoard();
  })
  .catch(() => {});

house.boot();
