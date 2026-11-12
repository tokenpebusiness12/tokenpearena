import { api, esc, money, modeLabel, paintHeader } from "/ui.js";

const $ = (id) => document.getElementById(id);
let loading = false;

function claimActions(claim, demoMode) {
  if (claim.status === "paid") return "";
  if (claim.status === "processing" || claim.status === "pending") return "";
  const release = `<button class="btn small" data-claim="${esc(claim.id)}" data-action="release">Retry release</button>`;
  const simulate =
    demoMode && claim.status !== "paid"
      ? `<button class="btn small ghost" data-claim="${esc(claim.id)}" data-action="simulate">Simulate</button>`
      : "";
  return `<div class="seat-actions">${release}${simulate}</div>`;
}

function renderClaims(data) {
  const rows = data.claims;
  if (!rows.length) {
    $("claims").innerHTML = '<p class="empty">No claims yet. Win a game and redeem the code.</p>';
    return;
  }
  const explorer = "https://sepolia.basescan.org";
  $("claims").innerHTML = `
    <table class="table">
      <thead><tr><th>Claim</th><th>Pot</th><th>Status</th><th>Destination</th><th>Detail</th><th></th></tr></thead>
      <tbody>
        ${rows
          .map(
            (claim) => `
            <tr>
              <td class="mono">${esc(claim.id)}<br /><span class="hint">${esc(claim.game || "rps")} · ${esc(claim.roomId)}</span></td>
              <td>${money(claim.potUsd)}<br /><span class="hint">${esc(modeLabel(claim.payoutMode))}</span></td>
              <td><span class="pill" data-status="${esc(claim.status)}">${esc(claim.status.replace("_", " "))}</span></td>
              <td>
                <span class="mono">${esc(claim.walletAddress.slice(0, 10))}…${esc(claim.walletAddress.slice(-6))}</span>
                ${
                  claim.destChain
                    ? `<br /><span class="hint">${esc(claim.destChain)} · ${esc(claim.destSymbol || "")}</span>`
                    : ""
                }
              </td>
              <td>
                ${
                  claim.txHash
                    ? `<a class="link mono" href="${esc(explorer)}/tx/${esc(claim.txHash)}" target="_blank" rel="noreferrer">${esc(claim.txHash.slice(0, 16))}…</a>`
                    : claim.simulated
                      ? "simulated"
                      : claim.withdrawalId
                        ? `<span class="mono">${esc(claim.withdrawalId)}</span>`
                        : "—"
                }
                ${claim.error ? `<div class="error">${esc(claim.error)}</div>` : ""}
                ${claim.notes ? `<div class="hint">${esc(claim.notes)}</div>` : ""}
                ${
                  claim.mode
                    ? `<div class="hint">${esc(claim.mode === "flow" ? "dynamic flow" : claim.mode)}${
                        claim.flowId ? ` · ${esc(claim.flowId)}` : ""
                      }</div>`
                    : ""
                }
              </td>
              <td>${claimActions(claim, data.config.demoMode)}</td>
            </tr>`,
          )
          .join("")}
      </tbody>
    </table>`;
}

function renderRooms(rows) {
  if (!rows.length) {
    $("rooms").innerHTML = '<p class="empty">No rooms yet.</p>';
    return;
  }
  $("rooms").innerHTML = `
    <table class="table">
      <thead><tr><th>Room</th><th>Phase</th><th>Pot</th><th>Winner</th><th>Players</th><th>Claimed</th></tr></thead>
      <tbody>
        ${rows
          .map(
            (room) => `
            <tr>
              <td class="mono">${esc(room.joinCode)}<br /><span class="hint">${esc(room.id)}</span></td>
              <td><span class="pill" data-status="${esc(room.phase === "resolved" ? "settled" : room.phase)}">${esc(room.phase)}</span></td>
              <td>${room.potUsd ? money(room.potUsd) : money(room.entryFeeUsd * 2)}</td>
              <td>${room.winnerSeat ? esc(room.winnerSeat.toUpperCase()) : "—"}</td>
              <td>${room.players.map((p) => `${esc(p.name)}${p.paid ? " · paid" : " · open"}`).join("<br />")}</td>
              <td>${room.claimed ? "yes" : "no"}</td>
            </tr>`,
          )
          .join("")}
      </tbody>
    </table>`;
}

function gameRows(game) {
  if (game.game === "poker") {
    return {
      head: "<th>Table</th><th>Phase</th><th>Hands</th><th>Pot</th><th>Players</th><th>Claimed</th>",
      row: (t) => `
        <td class="mono">${esc(t.joinCode)}<br /><span class="hint">${esc(t.id)}</span></td>
        <td><span class="pill" data-status="${esc(t.phase === "resolved" ? "settled" : t.phase)}">${esc(t.phase)}</span></td>
        <td>${t.handNumber}</td>
        <td>${t.potUsd ? money(t.potUsd) : money(t.buyInUsd * 2)}</td>
        <td>${t.players.map((p) => `${esc(p.name)}${p.paid ? ` · ${p.stack ?? "paid"}` : " · open"}`).join("<br />")}</td>
        <td>${t.claimed ? "yes" : "no"}</td>`,
    };
  }
  return {
    head: "<th>Session</th><th>Phase</th><th>Buy-in</th><th>Balance</th><th>Rounds</th><th>Claimed</th>",
    row: (s) => `
      <td class="mono">${esc(s.id)}<br /><span class="hint">${esc(s.name)}</span></td>
      <td><span class="pill" data-status="${esc(s.phase === "cashed_out" ? "settled" : s.phase)}">${esc(s.phase.replace("_", " "))}</span></td>
      <td>${money(s.buyInUsd)}</td>
      <td>${s.potUsd ? money(s.potUsd) : money(s.balanceUsd)}</td>
      <td>${s.rounds}</td>
      <td>${s.claimed ? "yes" : "no"}</td>`,
  };
}

function renderGames(games = []) {
  $("games").innerHTML = games
    .map((game) => {
      const { head, row } = gameRows(game);
      const body = game.recent.length
        ? `<table class="table"><thead><tr>${head}</tr></thead><tbody>${game.recent
            .map((item) => `<tr>${row(item)}</tr>`)
            .join("")}</tbody></table>`
        : `<p class="empty">No ${esc(game.label.toLowerCase())} games yet.</p>`;
      return `<section class="block"><h2>${esc(game.label)}</h2><div class="table-wrap">${body}</div></section>`;
    })
    .join("");
}

function renderDeposits(data) {
  const rows = data.payments || [];
  if (data.paymentsError) {
    $("deposits").innerHTML = `<p class="empty">${esc(data.paymentsError)}</p>`;
    return;
  }
  if (!rows.length) {
    $("deposits").innerHTML = '<p class="empty">No payments yet.</p>';
    return;
  }
  $("deposits").innerHTML = `
    <table class="table">
      <thead><tr><th>Payment</th><th>Amount</th><th>Status</th><th>Memo</th><th>Created</th></tr></thead>
      <tbody>
        ${rows
          .map(
            (payment) => `
            <tr>
              <td class="mono">${esc(String(payment.id || "").slice(0, 16))}…</td>
              <td>${money(payment.amountUsd)}</td>
              <td><span class="pill" data-status="${esc(payment.status)}">${esc(payment.status)}</span></td>
              <td>${esc(payment.memo || "—")}</td>
              <td class="hint">${payment.createdAt ? esc(new Date(payment.createdAt).toLocaleString()) : "—"}</td>
            </tr>`,
          )
          .join("")}
      </tbody>
    </table>`;
}

function render(data) {
  const config = data.config;

  paintHeader(config);
  const badge = $("mode-badge");
  badge.textContent = modeLabel(config.payoutMode);
  badge.dataset.mode = config.payoutMode;

  const banner = $("mode-banner");
  if (config.payoutMode === "simulated") {
    banner.className = "banner warn";
    banner.textContent =
      "Simulated payouts: claims are marked paid locally and no USDC leaves the merchant wallet. Set TOKENPE_PORTAL_EMAIL and TOKENPE_PORTAL_PASSWORD, then restart, to move real funds.";
  } else if (config.payoutMode === "portal") {
    banner.className = "banner";
    banner.textContent =
      "Real payouts through the merchant portal session. Each claim is grossed up by Tokenpe's fee and gas so the winner receives the full pot.";
  } else {
    banner.className = "banner warn";
    banner.textContent =
      "API-key payouts only succeed when the winner's address is the merchant's registered payout address.";
  }

  const available = data.balance?.availableUsd;
  $("balance").textContent = available !== undefined ? money(available) : "—";

  const released = data.claims
    .filter((claim) => claim.status === "paid")
    .reduce((sum, claim) => sum + Number(claim.potUsd || 0), 0);
  $("released").textContent = money(released);
  $("claims-count").textContent = String(data.claims.length);

  $("console-error").textContent = data.balance?.error || "";

  renderClaims(data);
  renderRooms(data.rooms);
  renderGames(data.games);
  renderDeposits(data);
}

async function load() {
  if (loading) return;
  loading = true;
  try {
    render(await api("/api/console/summary"));
  } catch (err) {
    $("console-error").textContent = err.message;
  } finally {
    loading = false;
  }
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-claim]");
  if (!button) return;
  button.disabled = true;
  try {
    await api(`/api/console/claims/${encodeURIComponent(button.dataset.claim)}/${button.dataset.action}`, {
      method: "POST",
    });
    await load();
  } catch (err) {
    $("console-error").textContent = err.message;
    button.disabled = false;
  }
});

$("refresh").addEventListener("click", load);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
});

load();
setInterval(load, 10_000);
