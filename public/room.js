import { api, copyText, esc, money, modeLabel, paintHeader, readSession, saveSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");
const params = new URLSearchParams(location.search);
const roomId = params.get("id") || params.get("room");

const THROWS = { rock: "Rock", paper: "Paper", scissors: "Scissors" };
const BEATS = { rock: "crushes scissors", paper: "covers rock", scissors: "cut paper" };

let session = roomId ? readSession(roomId) : null;
let view = null;
let config = null;
let busy = false;
let inFlight = false;
let timer = null;

function expiryText(iso) {
  if (!iso) return "soon";
  return new Date(iso).toLocaleString();
}

function statusText(status, paid, simulated) {
  if (paid && simulated) return "Entry marked paid (demo)";
  if (paid) return "Entry paid";
  if (status === "awaiting_payment") return "Waiting for the wallet";
  if (status === "processing") return "Confirming payment";
  if (status === "pending") return "Deposit open";
  if (status === "failed" || status === "cancelled" || status === "expired") {
    return "Payment did not complete — try again";
  }
  return "Not funded";
}

function phaseTitle(room) {
  if (room.phase === "waiting") return "Waiting for an opponent";
  if (room.phase === "awaiting_deposits") return "Fund the pot to start";
  if (room.phase === "playing") return `Round ${room.round} — make your move`;
  if (room.phase === "resolved") return "Game over";
  return "This room has closed";
}

function phaseSub(room) {
  if (room.phase === "waiting") return "Share the join code. The game starts when both seats are funded.";
  if (room.phase === "awaiting_deposits") return "Both entries need to land before the first round.";
  if (room.phase === "playing") return "Pick in secret. Both throws reveal together.";
  if (room.phase === "resolved") return "The pot is won. Redeem the code to move it to a wallet.";
  return "This room is no longer accepting players.";
}

function showRoomError(message) {
  $("phase-title").textContent = "Room not found";
  $("phase-sub").textContent = message;
  $("seats").innerHTML = "";
  $("share-box").hidden = true;
  $("play-title").textContent = "Start a new game";
  $("play-sub").textContent = "This room's state is no longer available.";
  $("play-body").innerHTML = '<a class="btn primary" href="/">Back to the arena</a>';
  $("join-inline").hidden = true;
}

function playerName(seat) {
  return view?.players.find((player) => player.seat === seat)?.name || `Seat ${seat.toUpperCase()}`;
}

function revealHtml(reveal) {
  if (!reveal) return "";
  const outcome =
    reveal.outcome === "draw"
      ? `Draw · round ${reveal.round} replays`
      : `${playerName(reveal.outcome)} wins round ${reveal.round}`;
  return `
    <div class="reveal">
      <div class="throw"><span>${esc(playerName("a"))}</span><strong>${THROWS[reveal.a] || "—"}</strong></div>
      <span class="vs">vs</span>
      <div class="throw"><span>${esc(playerName("b"))}</span><strong>${THROWS[reveal.b] || "—"}</strong></div>
      <span class="pill" data-status="${reveal.outcome === "draw" ? "pending" : "paid"}">${esc(outcome)}</span>
    </div>`;
}

function renderSeats(room, players, you, demoMode) {
  $("seats").innerHTML = ["a", "b"]
    .map((seat) => {
      const player = players.find((row) => row.seat === seat);
      if (!player) {
        return `
          <article class="seat">
            <div class="seat-top">
              <span class="seat-label">Seat ${seat.toUpperCase()}</span>
              <span class="pill">open</span>
            </div>
            <h3>Waiting…</h3>
            <div class="seat-meta">Share the join code to fill this seat.</div>
          </article>`;
      }

      const isYou = you?.seat === seat;
      const paid = player.paid;
      const canReopen = ["pending", "awaiting_payment"].includes(you?.status);
      const actions =
        isYou && !paid
          ? `<div class="seat-actions">
               <button class="btn primary small" data-action="deposit" ${busy ? "disabled" : ""}>Deposit ${money(room.entryFeeUsd)}</button>
               ${demoMode ? `<button class="btn ghost small" data-action="simulate" ${busy ? "disabled" : ""}>Simulate payment</button>` : ""}
               ${you.checkoutUrl && canReopen ? `<a class="link" href="${esc(you.checkoutUrl)}" rel="noreferrer">Reopen checkout</a>` : ""}
             </div>`
          : "";

      return `
        <article class="seat ${isYou ? "you" : ""} ${paid ? "paid" : ""}">
          <div class="seat-top">
            <span class="seat-label">Seat ${seat.toUpperCase()}${isYou ? " · you" : ""}</span>
            <span class="pill" data-status="${esc(player.status)}">${esc(player.status)}</span>
          </div>
          <h3>${esc(player.name)}</h3>
          <div class="seat-meta">${esc(statusText(player.status, paid, isYou && you?.simulated))}</div>
          ${actions}
        </article>`;
    })
    .join("");
}

function renderPlay(room, picks, result, you, players, demoMode) {
  const title = $("play-title");
  const sub = $("play-sub");
  const body = $("play-body");

  if (room.phase === "waiting" || room.phase === "awaiting_deposits" || room.phase === "expired") {
    title.textContent =
      room.seats === 1
        ? "The arena is open"
        : view.pot.funded === 0
          ? "Fund the pot to start"
          : "One deposit to go";
    sub.textContent =
      room.phase === "expired" ? "This room expired." : "Deposits are handled by the Tokenpe hosted checkout.";
    const message =
      room.seats === 1
        ? "Waiting for a second player to take the open seat."
        : you && !you.paid
          ? "Your entry is the missing piece. Deposit to start the round."
          : you && you.paid
            ? "Your entry is in. Waiting for the other seat to fund."
            : "Waiting for both entries.";
    body.innerHTML = `<div class="waiting"><span class="spinner"></span>${esc(message)}</div>${revealHtml(picks.reveal)}`;
    return;
  }

  if (room.phase === "playing") {
    if (!you) {
      title.textContent = "Spectating";
      sub.textContent = "The players are picking. This page updates live.";
      body.innerHTML = `<div class="waiting"><span class="spinner"></span>Waiting for the throws to reveal.</div>${revealHtml(picks.reveal)}`;
      return;
    }

    if (picks.yourPick) {
      title.textContent = "Locked in";
      sub.textContent = "Your throw is sealed until your opponent picks.";
      body.innerHTML = `<div class="waiting"><span class="spinner"></span>You picked <strong>&nbsp;${THROWS[picks.yourPick]}&nbsp;</strong>. ${
        picks.opponentPicked ? "Revealing…" : "Waiting for your opponent."
      }</div>${revealHtml(picks.reveal)}`;
      return;
    }

    title.textContent = picks.opponentPicked ? "Your opponent picked — your move" : "Make your move";
    sub.textContent = "Best of one. A draw replays the round with no extra deposit.";
    body.innerHTML = `
      <div class="moves">
        ${["rock", "paper", "scissors"]
          .map(
            (move) => `
            <button class="move" data-action="pick" data-move="${move}" ${busy ? "disabled" : ""}>
              <span class="glyph">${THROWS[move]}</span>
              <span class="sub">${BEATS[move]}</span>
            </button>`,
          )
          .join("")}
      </div>
      ${revealHtml(picks.reveal)}`;
    return;
  }

  if (room.phase === "resolved") {
    title.textContent = "Game over";
    sub.textContent = "The merchant holds the pot until the code is redeemed.";
    const winner = players.find((player) => player.seat === result?.winnerSeat);

    if (result?.youWon) {
      body.innerHTML = `
        <div class="result win">
          <p class="eyebrow">You won</p>
          <h3>${money(view.pot.potUsd)} is yours</h3>
          <div class="code-box">
            <code>${esc(result.claimCode || "—")}</code>
            <button class="btn small ghost" data-action="copy-code">Copy</button>
          </div>
          <a class="btn primary" href="/claim?room=${encodeURIComponent(room.id)}">Claim to my wallet</a>
          <p class="hint">
            Enter this code with the wallet address you want to be paid to. It is valid until
            ${esc(expiryText(result.codeExpiresAt))}.
            ${result.claimed ? " This code has already been redeemed." : ""}
          </p>
        </div>
        ${revealHtml(picks.reveal)}`;
      return;
    }

    body.innerHTML = `
      <div class="result lose">
        <p class="eyebrow">${you ? "You lost" : "Result"}</p>
        <h3>${esc(winner?.name || "The winner")} takes ${money(view.pot.potUsd)}</h3>
        <p class="hint">The pot is withdrawn from the merchant's Tokenpe balance when the winner redeems their code.</p>
      </div>
      ${revealHtml(picks.reveal)}`;
  }
}

function render() {
  if (!view) return;
  const { room, players, pot, picks, result, you, demoMode } = view;

  document.title = `Room ${room.joinCode} · Tokenpe Arena`;
  $("room-id").textContent = room.id;
  $("join-code").textContent = room.joinCode;
  $("phase-title").textContent = phaseTitle(room);
  $("phase-sub").textContent = phaseSub(room);
  $("pot").textContent = money(pot.potUsd);
  $("pot-sub").textContent = `${pot.funded} of ${pot.seats} seats funded · ${money(room.entryFeeUsd)} each`;
  $("round-pill").textContent = room.phase === "resolved" ? "Settled" : `Round ${room.round}`;
  $("share-box").hidden = room.seats > 1 || room.phase !== "waiting";

  const badge = $("payout-badge");
  badge.textContent = modeLabel(config?.payoutMode || "…");
  badge.dataset.mode = config?.payoutMode || "";

  renderSeats(room, players, you, demoMode);
  renderPlay(room, picks, result, you, players, demoMode);

  const canJoin = !session && room.phase === "waiting" && room.seats < 2;
  const wasHidden = $("join-inline").hidden;
  $("join-inline").hidden = !canJoin;
  if (canJoin && wasHidden) $("join-name-inline").focus();
}

function applyView(next) {
  view = next;
  render();
}

async function poll() {
  if (inFlight || !roomId) return;
  inFlight = true;
  try {
    const query = session ? { headers: { "X-Player-Token": session.token } } : {};
    applyView(await api(`/api/rooms/${encodeURIComponent(roomId)}`, query));
  } catch (err) {
    if (err.status === 404) {
      clearInterval(timer);
      toast(toastEl, "That room no longer exists.", "error");
      showRoomError("This room is no longer available. Start a new game.");
    } else {
      showRoomError(err.message);
    }
  } finally {
    inFlight = false;
  }
}

async function deposit() {
  if (!session) return;
  busy = true;
  render();
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(roomId)}/deposit`, {
      method: "POST",
      body: { playerToken: session.token },
    });
    if (res.checkoutUrl) {
      location.href = res.checkoutUrl;
      return;
    }
    await poll();
  } finally {
    busy = false;
    render();
  }
}

async function simulate() {
  if (!session) return;
  busy = true;
  render();
  try {
    applyView(await api("/api/demo/pay", { method: "POST", body: { roomId, playerToken: session.token } }));
  } finally {
    busy = false;
    render();
  }
}

async function pick(move) {
  if (!session) return;
  busy = true;
  render();
  try {
    applyView(
      await api(`/api/rooms/${encodeURIComponent(roomId)}/pick`, {
        method: "POST",
        body: { playerToken: session.token, move },
      }),
    );
  } finally {
    busy = false;
    render();
  }
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;

  try {
    if (action === "copy-join") {
      const ok = await copyText(`${location.origin}/?join=${view?.room.joinCode || ""}`);
      toast(toastEl, ok ? "Join link copied." : "Could not copy the link.", ok ? "ok" : "error");
    } else if (action === "copy-code") {
      const code = view?.result?.claimCode;
      if (!code) return;
      const ok = await copyText(code);
      toast(toastEl, ok ? "Code copied." : "Could not copy the code.", ok ? "ok" : "error");
    } else if (action === "deposit") {
      await deposit();
    } else if (action === "simulate") {
      await simulate();
    } else if (action === "pick") {
      await pick(target.dataset.move);
    }
  } catch (err) {
    toast(toastEl, err.message, "error");
  }
});

$("join-inline-btn").addEventListener("click", async () => {
  const name = $("join-name-inline").value.trim();
  if (!name) return toast(toastEl, "Give your player a name.");
  try {
    const res = await api("/api/join", {
      method: "POST",
      body: { joinCode: view?.room.joinCode, name },
    });
    session = { seat: res.seat, token: res.playerToken };
    saveSession(res.roomId, session);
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
  if (!roomId) {
    location.replace("/");
    return;
  }
  try {
    config = await api("/api/config");
    paintHeader(config);
    if (params.get("canceled")) {
      toast(toastEl, "Checkout canceled. Your deposit is still open — try again when ready.", "ok");
    }
    await poll();
    timer = setInterval(poll, 1500);
  } catch (err) {
    toast(toastEl, err.message);
    showRoomError(err.message);
  }
}

boot();
