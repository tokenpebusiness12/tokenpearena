import { api, copyText, esc, money, paintHeader, readSession, saveSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");
const params = new URLSearchParams(location.search);
const tableId = params.get("id");

const SUIT = { s: "♠", h: "♥", d: "♦", c: "♣" };
const STREETS = { preflop: "Preflop", flop: "Flop", turn: "Turn", river: "River" };

let session = tableId ? readSession(tableId) : null;
let config = null;
let view = null;
let busy = false;
let inFlight = false;
let timer = null;
let actionKey = "";
let misses = 0;

function cardHtml(card) {
  if (!card) return '<span class="card slot"></span>';
  if (card === "back") return '<span class="card back"></span>';
  const rank = card[0] === "T" ? "10" : card[0];
  const red = card[1] === "h" || card[1] === "d";
  return `<span class="card${red ? " red" : ""}"><b>${rank}</b><i>${SUIT[card[1]]}</i></span>`;
}

const chips = (n) => Number(n || 0).toLocaleString();

function nameOf(seat) {
  return view?.players.find((p) => p.seat === seat)?.name || `Seat ${seat.toUpperCase()}`;
}

function statusText(player) {
  if (player.paid) return "Bought in";
  if (player.status === "awaiting_payment") return "Waiting for the wallet";
  if (player.status === "processing") return "Confirming payment";
  if (["failed", "cancelled", "expired"].includes(player.status)) return "Payment did not complete";
  return "Not bought in";
}

function phaseTitle(table) {
  if (table.phase === "waiting") return "Waiting for an opponent";
  if (table.phase === "awaiting_deposits") return "Buy in to deal";
  if (table.phase === "playing") return `Hand ${table.handNumber}`;
  return "Game over";
}

function phaseSub(table) {
  if (table.demo && table.phase === "waiting") return "Free game. Send the join code to a friend. The hand starts when they sit down. Nothing is paid out.";
  if (table.phase === "waiting") return "Share the join code. Cards are dealt when both buy-ins land.";
  if (table.phase === "awaiting_deposits") return "Both buy-ins must be paid before the first hand.";
  if (table.bot && table.phase === "playing") return "House has the other seat. Nothing is paid out.";
  if (table.demo && table.phase === "playing") return "Free game against your friend. Nothing is paid out.";
  if (table.phase === "playing") return `${chips(table.startingChips)} chips each to start. Take every chip to win the pot.`;
  if (table.demo) return "Demo over. Nothing was paid out.";
  return "One player has every chip. The winner redeems a code for the pot.";
}

function renderSeats() {
  const { table, players, you, demoMode } = view;
  const show = table.phase === "waiting" || table.phase === "awaiting_deposits";
  $("seats").hidden = !show;
  if (!show) return;
  const seats = ["a", "b"].map((seat) => players.find((p) => p.seat === seat) || null);
  $("seats").innerHTML = seats
    .map((player, i) => {
      if (!player) {
        return `<div class="seat"><div class="seat-top"><span class="seat-label">Seat ${i ? "B" : "A"}</span></div>
          <h3>Open seat</h3><p class="seat-meta">Share the join code.</p></div>`;
      }
      const mine = you?.seat === player.seat;
      const canPay = mine && !player.paid && players.length === 2;
      return `
        <div class="seat${mine ? " you" : ""}${player.paid ? " paid" : ""}">
          <div class="seat-top">
            <span class="seat-label">Seat ${player.seat.toUpperCase()}${mine ? " · you" : ""}</span>
            <span class="pill" data-status="${player.paid ? "paid" : esc(player.status)}">${esc(statusText(player))}</span>
          </div>
          <h3>${esc(player.name)}</h3>
          <p class="seat-meta">${table.demo ? "Play money" : `${money(table.buyInUsd)} buy-in`}</p>
          ${
            canPay
              ? `<div class="seat-actions">
                  <button class="btn primary" data-action="deposit" ${busy ? "disabled" : ""}>Buy in ${money(table.buyInUsd)}</button>
                  ${demoMode ? `<button class="btn ghost" data-action="simulate" ${busy ? "disabled" : ""}>Simulate payment</button>` : ""}
                </div>`
              : mine && !player.paid
                ? '<p class="hint">You can buy in once your opponent joins.</p>'
                : ""
          }
        </div>`;
    })
    .join("");
}

function seatRow(player, cards, isHero) {
  if (!player) return "";
  const hand = view.hand;
  const acting = hand?.toAct === player.seat;
  return `
    <div class="felt-player${acting ? " acting" : ""}">
      <div class="felt-cards">${cards.map(cardHtml).join("")}</div>
      <div class="felt-info">
        <span class="seat-label">${esc(player.name)}${isHero ? " · you" : ""}${player.isButton ? ' <span class="dealer">D</span>' : ""}</span>
        <strong>${chips(player.stack)}</strong>
        <span class="seat-meta">${player.allIn ? "All-in" : acting ? "To act" : "&nbsp;"}</span>
      </div>
      ${player.bet ? `<span class="bet-chip">${chips(player.bet)}</span>` : ""}
    </div>`;
}

function renderFelt() {
  const { table, players, you, hand } = view;
  const show = table.phase === "playing" || table.phase === "resolved";
  $("felt").hidden = !show;
  if (!show) return;

  const heroSeat = you?.seat || "a";
  const hero = players.find((p) => p.seat === heroSeat);
  const villain = players.find((p) => p.seat !== heroSeat);
  const heroCards = hand ? hero?.cards || ["back", "back"] : view.lastHand?.hole?.[heroSeat] || [null, null];
  const villainCards = hand ? ["back", "back"] : view.lastHand?.hole?.[villain?.seat] || [null, null];

  $("opponent").innerHTML = seatRow(villain, villainCards, false);
  $("hero").innerHTML = seatRow(hero, heroCards, Boolean(you));

  const board = hand ? hand.board : view.lastHand?.board || [];
  $("board").innerHTML = Array.from({ length: 5 }, (_, i) => cardHtml(board[i])).join("");
  $("street").textContent = hand ? STREETS[hand.street] : "Final hand";
  $("hand-pot").textContent = hand ? `Pot ${chips(hand.pot)}` : `Pot ${chips(view.lastHand?.result.pot)}`;
  $("blinds").textContent = hand ? `Blinds ${chips(hand.smallBlind)} / ${chips(hand.bigBlind)} · level ${hand.level}` : "";
}

function presetRaise(kind, legal) {
  const hand = view.hand;
  const potAfterCall = hand.pot + legal.toCall;
  const current = Math.max(hand.bets.a, hand.bets.b);
  let to = legal.raise.max;
  if (kind === "half") to = current + Math.floor(potAfterCall / 2);
  if (kind === "pot") to = current + potAfterCall;
  return Math.max(legal.raise.min, Math.min(legal.raise.max, to));
}

function renderActions() {
  const { hand, you, table } = view;
  const show = table.phase === "playing" && hand && you;
  $("actions").hidden = !show;
  if (!show) return;

  const legal = hand.legal;
  const key = `${hand.number}:${hand.street}:${hand.toAct}:${hand.bets.a}:${hand.bets.b}:${busy}`;
  if (key === actionKey) return;
  actionKey = key;

  if (!legal) {
    $("turn-title").textContent = `${nameOf(hand.toAct)} to act`;
    $("turn-sub").textContent = "Waiting for your opponent.";
    $("action-row").innerHTML = '<div class="waiting"><span class="spinner"></span>Their move.</div>';
    $("raise-row").hidden = true;
    return;
  }

  $("turn-title").textContent = "Your move";
  $("turn-sub").textContent = legal.call ? `${chips(legal.toCall)} to call.` : "No bet to you.";
  const dis = busy ? "disabled" : "";
  $("action-row").innerHTML = `
    <button class="btn" data-act="fold" ${dis}>Fold</button>
    ${
      legal.check
        ? `<button class="btn" data-act="check" ${dis}>Check</button>`
        : `<button class="btn" data-act="call" ${dis}>Call ${chips(legal.toCall)}</button>`
    }
    ${legal.raise ? `<button class="btn primary" data-act="raise" ${dis}>${legal.raise.isBet ? "Bet" : "Raise to"} <span id="raise-label"></span></button>` : ""}`;

  $("raise-row").hidden = !legal.raise;
  if (legal.raise) {
    const range = $("raise-range");
    const input = $("raise-amount");
    range.min = input.min = legal.raise.min;
    range.max = input.max = legal.raise.max;
    range.step = input.step = 1;
    const start = presetRaise("half", legal);
    range.value = input.value = start;
    $("raise-label").textContent = chips(start);
  }
}

function tickClock() {
  const deadline = view?.hand?.deadline;
  if (!deadline || view.table.phase !== "playing") {
    $("clock").textContent = "";
    return;
  }
  const left = Math.max(0, Math.ceil((Date.parse(deadline) - Date.now()) / 1000));
  $("clock").textContent = `${left}s`;
  $("clock").dataset.low = left <= 10 ? "1" : "";
}

function describeResult(last) {
  const r = last.result;
  if (r.reason === "fold") {
    const loser = last.log.findLast((row) => row.action === "fold")?.seat;
    return `${esc(nameOf(r.winners[0]))} wins ${chips(r.pot)} — ${esc(nameOf(loser))} folded${
      last.log.at(-1)?.timedOut ? " on the clock" : ""
    }.`;
  }
  if (r.winners.length === 2) return `Split pot of ${chips(r.pot)}: both play ${esc(r.hands.a.name.toLowerCase())}.`;
  const w = r.winners[0];
  return `${esc(nameOf(w))} wins ${chips(r.pot)} with ${esc(r.hands[w].name.toLowerCase())}.`;
}

function renderLastHand() {
  const last = view.lastHand;
  const show = Boolean(last) && (view.table.phase === "resolved" || view.hand?.number === last.number + 1);
  $("last-hand").hidden = !show;
  if (!show) return;
  const hands = last.result.hands;
  $("last-hand").innerHTML = `
    <p class="eyebrow">Hand ${last.number}</p>
    <p class="last-line">${describeResult(last)}</p>
    ${
      last.hole
        ? `<div class="showdown">
            ${["a", "b"]
              .map(
                (seat) => `
              <div><span class="seat-label">${esc(nameOf(seat))} · ${esc(hands[seat].name)}</span>
              <div class="felt-cards small">${last.hole[seat].map(cardHtml).join("")}</div></div>`,
              )
              .join("")}
            <div><span class="seat-label">Board</span><div class="felt-cards small">${last.board.map(cardHtml).join("")}</div></div>
          </div>`
        : ""
    }`;
}

function renderLog() {
  const log = view.hand?.log || [];
  $("log-block").hidden = !log.length;
  $("log").innerHTML = log
    .map(
      (row) =>
        `<li><span class="seat-label">${esc(STREETS[row.street] || row.street)}</span> ${esc(nameOf(row.seat))} ${esc(row.action)}${
          row.amount ? ` ${chips(row.amount)}` : ""
        }${row.timedOut ? " (clock)" : ""}</li>`,
    )
    .join("");
}

function renderResult() {
  const { table, result, you } = view;
  $("result").hidden = table.phase !== "resolved";
  if (table.phase !== "resolved") return;
  const winner = nameOf(result.winnerSeat);
  if (table.demo) {
    $("result-body").innerHTML = `
      <div class="result ${result.youWon ? "win" : "lose"}">
        <p class="eyebrow">${result.youWon ? "You won the demo" : "Demo over"}</p>
        <h3>${esc(winner)} takes the play chips</h3>
        <p class="hint">Nothing was paid out.</p>
        <a class="btn" href="/poker">Play again</a>
      </div>`;
    return;
  }
  if (result.youWon) {
    $("result-body").innerHTML = `
      <div class="result win">
        <p class="eyebrow">You won</p>
        <h3>${money(result.potUsd)} is yours</h3>
        <div class="code-box">
          <code>${esc(result.claimCode || "—")}</code>
          <button class="btn small ghost" data-action="copy-code">Copy</button>
        </div>
        <a class="btn primary" href="/claim?game=poker&id=${encodeURIComponent(table.id)}">Claim to my wallet</a>
        <p class="hint">Valid until ${esc(new Date(result.codeExpiresAt).toLocaleString())}.${
          result.claimed ? " This code has already been redeemed." : ""
        }</p>
      </div>`;
    return;
  }
  $("result-body").innerHTML = `
    <div class="result lose">
      <p class="eyebrow">${you ? "You lost" : "Result"}</p>
      <h3>${esc(winner)} takes ${money(result.potUsd)}</h3>
      <p class="hint">The winner takes the pot to the cashier.</p>
      <a class="btn" href="/poker">Open a new table</a>
    </div>`;
}

function render() {
  if (!view) return;
  const { table, pot } = view;
  document.title = `Table ${table.joinCode} · TokenPe Poker`;
  $("table-id").textContent = table.joinCode;
  $("join-code").textContent = table.joinCode;
  $("phase-title").textContent = phaseTitle(table);
  $("phase-sub").textContent = phaseSub(table);
  $("pot").textContent = money(pot.potUsd);
  $("pot-sub").textContent = table.demo
    ? "Free demo. Nothing is paid out."
    : `${pot.funded} of 2 buy-ins paid · ${money(table.buyInUsd)} each`;
  $("share-box").hidden = table.phase !== "waiting";

  if (config?.payoutMode) paintHeader(config);

  renderSeats();
  renderFelt();
  renderActions();
  renderLastHand();
  renderLog();
  renderResult();
  tickClock();

  const canJoin = !session && table.phase === "waiting" && view.players.length < 2;
  $("join-inline").hidden = !canJoin;
  if (table.phase === "resolved" && timer) {
    clearInterval(timer);
    timer = null;
  }
}

async function poll() {
  if (inFlight || !tableId) return;
  inFlight = true;
  try {
    const opts = session ? { headers: { "X-Player-Token": session.token } } : {};
    view = await api(`/api/poker/tables/${encodeURIComponent(tableId)}`, opts);
    misses = 0;
    render();
  } catch (err) {
    // A new table can miss once while another server copy catches up.
    if (err.status === 404 && misses < 5) {
      misses += 1;
      return;
    }
    toast(toastEl, err.status === 404 ? "That table no longer exists." : err.message);
    if (err.status === 404 && timer) clearInterval(timer);
  } finally {
    inFlight = false;
  }
}

async function post(action, body = {}) {
  busy = true;
  render();
  try {
    const res = await api(`/api/poker/tables/${encodeURIComponent(tableId)}/${action}`, {
      method: "POST",
      body: { ...body, playerToken: session.token },
    });
    if (res.table) view = res;
    return res;
  } catch (err) {
    toast(toastEl, err.message);
    return null;
  } finally {
    busy = false;
    render();
  }
}

document.addEventListener("click", async (event) => {
  const actBtn = event.target.closest("[data-act]");
  if (actBtn && !actBtn.disabled) {
    const act = actBtn.dataset.act;
    const body = { action: act };
    if (act === "raise") body.amount = Number($("raise-amount").value);
    await post("act", body);
    return;
  }

  const size = event.target.closest("[data-size]");
  if (size && view?.hand?.legal?.raise) {
    const to = presetRaise(size.dataset.size, view.hand.legal);
    $("raise-range").value = $("raise-amount").value = to;
    $("raise-label").textContent = chips(to);
    return;
  }

  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (action === "copy-join") {
    const ok = await copyText(`${location.origin}/poker?join=${view?.table.joinCode || ""}`);
    toast(toastEl, ok ? "Join link copied." : "Could not copy the link.", ok ? "ok" : "error");
  } else if (action === "copy-code") {
    const ok = await copyText(view?.result?.claimCode || "");
    toast(toastEl, ok ? "Code copied." : "Could not copy the code.", ok ? "ok" : "error");
  } else if (action === "deposit") {
    const res = await post("deposit");
    if (res?.checkoutUrl) location.href = res.checkoutUrl;
  } else if (action === "simulate") {
    await post("demo-pay");
  }
});

for (const id of ["raise-range", "raise-amount"]) {
  $(id).addEventListener("input", (event) => {
    const value = event.target.value;
    $("raise-range").value = value;
    if (id === "raise-range") $("raise-amount").value = value;
    const label = $("raise-label");
    if (label) label.textContent = chips(value);
  });
}

$("join-inline-btn").addEventListener("click", async () => {
  const name = $("join-name-inline").value.trim();
  if (!name) return toast(toastEl, "Give your player a name.");
  try {
    const res = await api("/api/poker/join", { method: "POST", body: { joinCode: view?.table.joinCode, name } });
    session = { seat: res.seat, token: res.playerToken };
    saveSession(res.tableId, session);
    localStorage.setItem("arena:name", name);
    location.reload();
  } catch (err) {
    toast(toastEl, err.message);
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) poll();
});

async function boot() {
  if (!tableId) {
    location.replace("/poker");
    return;
  }
  try {
    config = await api("/api/config");
    paintHeader(config);
  } catch (err) {
    toast(toastEl, err.message);
  }
  if (params.get("canceled")) toast(toastEl, "Checkout canceled. Your buy-in is still open.", "ok");
  await poll();
  timer = setInterval(poll, 1200);
  setInterval(tickClock, 500);
}

boot();
