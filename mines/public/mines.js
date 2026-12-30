import { createHouse } from "/house.js";
import { money } from "/ui.js";

const $ = (id) => document.getElementById(id);
const TILES = 25;

$("mines").innerHTML = Array.from({ length: 24 }, (_, i) => i + 1)
  .map((n) => `<option value="${n}"${n === 3 ? " selected" : ""}>${n}</option>`)
  .join("");
$("board").innerHTML = Array.from(
  { length: TILES },
  (_, i) => `<button class="tile" data-tile="${i}" aria-label="Tile ${i + 1}"></button>`,
).join("");

function paintBoard(view) {
  const round = view.active;
  const last = !round ? view.history?.[0] : null;
  for (const tile of document.querySelectorAll(".tile")) {
    const i = Number(tile.dataset.tile);
    tile.className = "tile";
    tile.textContent = "";
    tile.disabled = !round;
    if (round) {
      if (round.revealed.includes(i)) {
        tile.classList.add("gem");
        tile.disabled = true;
      }
      continue;
    }
    if (!last) continue;
    if (last.revealed.includes(i)) tile.classList.add("gem");
    else if (last.mineTiles.includes(i)) tile.classList.add(last.hit === i ? "boom" : "mine");
    else tile.classList.add("dim");
  }
}

function nextCash(round) {
  if (!round?.nextMultiplier) return null;
  return (round.betCents * round.nextMultiplier) / 100;
}

function renderGame(view) {
  const round = view.active;
  paintBoard(view);
  $("round-info").hidden = !round;
  $("bet").disabled = Boolean(round);
  $("mines").disabled = Boolean(round);
  const button = $("play-btn");

  if (round) {
    $("mult-now").textContent = `${round.multiplier.toFixed(2)}×`;
    $("mult-next").textContent = round.nextMultiplier ? `${round.nextMultiplier.toFixed(2)}×` : "—";
    const upcoming = nextCash(round);
    if (round.revealed.length) {
      button.textContent = upcoming
        ? `Cash out ${money(round.cashOutCents / 100)} · next ${money(upcoming)}`
        : `Cash out ${money(round.cashOutCents / 100)}`;
      button.disabled = false;
    } else {
      button.textContent = upcoming ? `Next ${money(upcoming)}` : "Next";
      button.disabled = true;
    }
    $("round-note").textContent = `${money(round.betCents / 100)} on ${round.mines} mine${round.mines === 1 ? "" : "s"}.`;
    return;
  }

  button.textContent = "Bet";
  button.disabled = false;
  const last = view.history?.[0];
  $("round-note").textContent = !last
    ? "Pick a bet and the number of mines. More mines pay more per tile."
    : last.hit !== null
      ? `Mine on round ${last.nonce}. The ${money(last.betUsd)} bet is lost.`
      : `Round ${last.nonce} paid ${money(last.winUsd)} at ${last.multiplier.toFixed(2)}×.`;
}

const house = createHouse({
  game: "mines",
  label: "Mines",
  homePath: "/",
  renderGame,
  preview: () => paintBoard({ active: null }),
  historyHead: "<th>Mines</th><th>Tiles</th>",
  historyRow: (row) => `<td>${row.mines}</td><td>${row.revealed.length}${row.hit !== null ? " · mine" : ""}</td>`,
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

$("play-btn").addEventListener("click", () => {
  const round = house.state.view?.active;
  if (round) {
    if (round.revealed.length) house.act("collect");
    return;
  }
  house.act("start", { betUsd: betValue().toFixed(2), mines: Number($("mines").value) });
});

$("board").addEventListener("click", async (event) => {
  const tile = event.target.closest(".tile");
  if (!tile || tile.disabled) return;
  const res = await house.act("reveal", { tile: Number(tile.dataset.tile) });
  if (res?.outcome?.hit) house.toast("Mine. The bet is lost.");
  else if (res?.outcome?.cashedOut) house.toast(`Board cleared: ${money(res.outcome.winCents / 100)} paid.`, "ok");
});

house.boot();
