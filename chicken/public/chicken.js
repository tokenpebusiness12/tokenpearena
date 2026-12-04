import { createHouse } from "/house.js";
import { money } from "/ui.js";

const $ = (id) => document.getElementById(id);
const LANES = 20;
const CHANCE = { easy: 0.08, medium: 0.16, hard: 0.28, expert: 0.45 };

function formatMult(value) {
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 1000) return `${Math.round(value).toLocaleString()}×`;
  if (value >= 100) return `${value.toFixed(0)}×`;
  return `${value.toFixed(2)}×`;
}

function edgeBps() {
  return house?.state.config?.games?.house?.edgeBps ?? 100;
}

function lanePay(steps) {
  const chance = CHANCE[$("difficulty").value] ?? 0.16;
  let value = 1 - edgeBps() / 10000;
  const survive = 1 - chance;
  for (let i = 0; i < steps; i += 1) value /= survive;
  return Math.floor(value * 100) / 100;
}

function paintRoad(view) {
  const round = view.active;
  const last = !round ? view.history?.[0] : null;
  const lanes = round?.lanes || last?.lanes || LANES;
  const step = round ? round.step : last?.step || 0;
  const hit = !round && last && last.hit !== null && last.hit !== undefined ? last.hit : null;
  const parts = [];
  for (let i = -1; i < lanes; i += 1) {
    const classes = ["lane"];
    if (i < 0) classes.push("curb");
    if (round && i >= 0 && i < step) classes.push("safe");
    if (round && i === step) classes.push("next");
    if (!round && last && i >= 0 && i < step) classes.push("safe");
    if (hit === i) classes.push("crash");
    else if (!round && last?.crashes?.[i]) classes.push("car");
    const showChick = hit === i || (hit === null && i === step - 1) || (hit === null && step === 0 && i < 0);
    const mult = i >= 0 ? `<span class="lane-mult">${formatMult(lanePay(i + 1))}</span>` : "";
    parts.push(
      `<div class="${classes.join(" ")}">${showChick ? '<span class="chick"></span>' : ""}${
        hit === i ? '<span class="car"></span>' : ""
      }${mult}</div>`,
    );
  }
  $("road").innerHTML = parts.join("");
  const current = $("road").querySelector(".chick");
  current?.parentElement?.scrollIntoView({ inline: "center", block: "nearest" });
}

function renderGame(view) {
  const round = view.active;
  paintRoad(view);
  $("round-info").hidden = !round;
  $("bet").disabled = Boolean(round);
  $("difficulty").disabled = Boolean(round);
  $("step").hidden = !round;
  const button = $("play-btn");

  if (round) {
    $("mult-now").textContent = `${round.multiplier.toFixed(2)}×`;
    $("mult-next").textContent = round.nextMultiplier ? `${round.nextMultiplier.toFixed(2)}×` : "—";
    $("lane-now").textContent = `${round.step} / ${round.lanes}`;
    button.textContent = round.step ? `Cash out ${money(round.cashOutCents / 100)}` : "Cash out";
    button.disabled = !round.step;
    $("step").disabled = false;
    $("round-note").textContent = `${money(round.betCents / 100)} on ${round.difficulty}.`;
    return;
  }

  button.textContent = "Bet";
  button.disabled = false;
  $("step").disabled = true;
  const last = view.history?.[0];
  $("round-note").textContent = !last
    ? "Pick a bet and a difficulty. Harder roads pay more for each lane."
    : last.hit !== null && last.hit !== undefined
      ? `Hit on lane ${last.hit + 1}. The ${money(last.betUsd)} bet is lost.`
      : `Cashed out after ${last.step} lane${last.step === 1 ? "" : "s"} at ${last.multiplier.toFixed(2)}×.`;
}

const house = createHouse({
  game: "chicken",
  label: "Cross the Road",
  renderGame,
  preview: () => paintRoad({ active: null }),
  historyHead: "<th>Road</th><th>Lanes</th>",
  historyRow: (row) =>
    `<td>${row.difficulty}</td><td>${row.step}${row.hit !== null && row.hit !== undefined ? " · hit" : ""}</td>`,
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

$("difficulty").addEventListener("change", () => {
  if (!house.state.view?.active) paintRoad({ active: null, history: house.state.view?.history });
});

$("play-btn").addEventListener("click", () => {
  const round = house.state.view?.active;
  if (round) {
    if (round.step) house.act("collect");
    return;
  }
  house.act("start", { betUsd: betValue().toFixed(2), difficulty: $("difficulty").value });
});

$("step").addEventListener("click", async () => {
  const res = await house.act("step");
  if (res?.outcome?.hit) house.toast("Hit. The bet is lost.");
  else if (res?.outcome?.cashedOut) house.toast(`Across: ${money(res.outcome.winCents / 100)} paid.`, "ok");
});

house.boot();
