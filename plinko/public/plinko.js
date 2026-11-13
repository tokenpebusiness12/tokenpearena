import { createHouse } from "/house.js";
import { api, money } from "/ui.js";

const $ = (id) => document.getElementById(id);
const canvas = $("board");
const ctx = canvas.getContext("2d");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const PEG = "#ffffff";
const SLOT_INK = "#05080a";
const BALL = "#ff2e63";
const LOW = [255, 200, 0];
const HIGH = [255, 0, 63];

let paytable = null;
let landed = null;
let animating = false;

function geometry() {
  const rows = Number($("rows").value);
  const width = canvas.clientWidth || 560;
  const spacing = width / (rows + 3);
  const rowGap = spacing * 0.86;
  const top = spacing * 0.9;
  const slotHeight = Math.max(26, spacing * 0.62);
  const height = top + rows * rowGap + slotHeight + 12;
  return { rows, width, spacing, rowGap, top, slotHeight, height, center: width / 2 };
}

function resize() {
  const g = geometry();
  const ratio = window.devicePixelRatio || 1;
  canvas.style.height = `${g.height}px`;
  canvas.width = Math.round(g.width * ratio);
  canvas.height = Math.round(g.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return g;
}

function slotColor(x100, max) {
  const t = x100 <= 100 || max <= 100 ? 0 : Math.log(x100 / 100) / Math.log(max / 100);
  const mix = LOW.map((c, i) => Math.round(c + (HIGH[i] - c) * t));
  return `rgb(${mix.join(",")})`;
}

function draw(g, ball = null) {
  ctx.clearRect(0, 0, g.width, g.height);

  ctx.fillStyle = PEG;
  for (let r = 0; r < g.rows; r += 1) {
    const pegs = r + 3;
    const y = g.top + r * g.rowGap;
    for (let j = 0; j < pegs; j += 1) {
      const x = g.center + (j - (pegs - 1) / 2) * g.spacing;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2, g.spacing * 0.08), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const risk = $("risk").value;
  const table = paytable?.[g.rows]?.[risk] || [];
  const max = Math.max(...table, 100);
  const slotY = g.top + (g.rows - 1) * g.rowGap + g.rowGap * 0.75;
  ctx.font = `800 ${Math.max(9, Math.min(13, g.spacing * 0.3))}px Figtree, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  table.forEach((x100, k) => {
    const x = g.center + (k - g.rows / 2) * g.spacing;
    const w = g.spacing - 4;
    const lift = landed === k ? 4 : 0;
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    roundRect(x - w / 2, slotY + 3, w, g.slotHeight, 4);
    ctx.fillStyle = slotColor(x100, max);
    roundRect(x - w / 2, slotY + lift, w, g.slotHeight, 4);
    ctx.fillStyle = SLOT_INK;
    ctx.fillText(`${x100 / 100}×`, x, slotY + lift + g.slotHeight / 2);
  });

  if (ball) {
    ctx.fillStyle = BALL;
    ctx.shadowColor = BALL;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, Math.max(4, g.spacing * 0.2), 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

// The server already chose the path; this only replays it.
function animate(path) {
  const g = resize();
  landed = null;
  const points = [{ x: g.center, y: g.top - g.rowGap * 0.8 }];
  let offset = 0;
  path.forEach((bit, r) => {
    offset += bit ? 0.5 : -0.5;
    points.push({ x: g.center + offset * g.spacing, y: g.top + r * g.rowGap + g.rowGap * 0.55 });
  });
  const slot = path.reduce((sum, bit) => sum + bit, 0);

  if (reduceMotion) {
    landed = slot;
    draw(g);
    return Promise.resolve();
  }

  const step = 80;
  return new Promise((resolve) => {
    const start = performance.now();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      landed = slot;
      draw(g);
      resolve();
    };
    // A background tab does not run animation frames.
    setTimeout(finish, points.length * step + 400);
    function frame(now) {
      if (done) return;
      // A frame timestamp can be earlier than `start`, which would index points[-1].
      const t = Math.max(0, (now - start) / step);
      const i = Math.min(Math.floor(t), points.length - 1);
      if (i >= points.length - 1) {
        finish();
        return;
      }
      const f = t - i;
      const a = points[i];
      const b = points[i + 1];
      const hop = Math.sin(Math.PI * f) * g.rowGap * 0.28;
      draw(g, { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f - hop });
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
}

function renderGame(view) {
  if (!animating) draw(resize());
  $("drop").disabled = animating || view.session.balanceCents <= 0;
  const last = view.history?.[0];
  $("drop-note").textContent = last
    ? `Last drop: ${last.multiplier}× on ${money(last.betUsd)} paid ${money(last.winUsd)}.`
    : "Edges pay the most and land the least.";
}

const house = createHouse({
  game: "plinko",
  label: "Plinko",
  renderGame,
  historyHead: "<th>Rows</th><th>Risk</th>",
  historyRow: (row) => `<td>${row.rows}</td><td>${row.risk}</td>`,
});

function betValue() {
  return Number($("bet").value) || 0;
}

document.querySelector(".quick").addEventListener("click", (event) => {
  const kind = event.target.dataset.bet;
  if (!kind) return;
  const balance = (house.state.view?.session.balanceCents || 0) / 100;
  let next = betValue();
  if (kind === "half") next = next / 2;
  if (kind === "double") next = next * 2;
  if (kind === "max") next = balance;
  $("bet").value = Math.max(0.01, Math.min(balance, Math.floor(next * 100) / 100)).toFixed(2);
});

for (const id of ["rows", "risk"]) {
  $(id).addEventListener("change", () => {
    landed = null;
    draw(resize());
  });
}

$("drop").addEventListener("click", async () => {
  if (animating) return;
  animating = true;
  $("drop").disabled = true;
  const res = await house.act(
    "drop",
    { betUsd: betValue().toFixed(2), rows: Number($("rows").value), risk: $("risk").value },
    { defer: true },
  );
  $("drop").disabled = true;
  if (res?.outcome?.drop) await animate(res.outcome.drop.path);
  animating = false;
  if (res?.session) house.apply(res);
  else if (house.state.view) house.apply(house.state.view);
  const drop = res?.outcome?.drop;
  if (drop && drop.multiplier >= 2) house.toast(`${drop.multiplier}× — ${money(drop.winCents / 100)} paid.`, "ok");
});

window.addEventListener("resize", () => {
  if (!animating && !$("game").hidden) draw(resize());
});

api("/api/plinko/paytable")
  .then((res) => {
    paytable = res.paytable;
    if (!$("game").hidden) draw(resize());
  })
  .catch(() => {});

house.boot();
