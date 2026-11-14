import { api, copyText, esc, money, modeLabel, paintHeader, readSession, saveSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);

function paymentText(payment) {
  if (!payment) return "Not funded yet.";
  if (payment.status === "paid") return payment.simulated ? "Buy-in marked paid (demo)." : "Buy-in paid.";
  if (payment.status === "awaiting_payment") return "Waiting for the wallet to pay.";
  if (payment.status === "processing") return "Confirming the payment on-chain.";
  if (["failed", "cancelled", "expired"].includes(payment.status)) {
    return "The payment did not complete. Open checkout again.";
  }
  return "Checkout is open.";
}

// The shared shell for a single-player game against the house: buy in through
// checkout, play rounds, then cash the balance out as a winning code. The game
// page renders its own board into #game.
export function createHouse({ game, label, renderGame, historyRow, historyHead, holdApply }) {
  const toastEl = $("toast");
  const params = new URLSearchParams(location.search);
  const sessionId = params.get("id");
  const session = sessionId ? readSession(sessionId) : null;
  const apiBase = `/api/${game}/sessions`;

  const state = { config: null, view: null, busy: false };
  let timer = null;
  let inFlight = false;

  function setBusy(value) {
    state.busy = value;
    for (const el of document.querySelectorAll("[data-busy]")) el.disabled = value;
  }

  async function act(action, body = {}, { defer = false } = {}) {
    if (!session) return null;
    setBusy(true);
    let res = null;
    try {
      res = await api(`${apiBase}/${encodeURIComponent(sessionId)}/${action}`, {
        method: "POST",
        body: { ...body, playerToken: session.token },
      });
    } catch (err) {
      toast(toastEl, err.message);
    }
    setBusy(false);
    if (defer && res?.session) return res;
    if (res?.session) apply(res);
    else if (state.view) apply(state.view);
    return res;
  }

  function renderSetup() {
    $("setup").hidden = false;
    const buyIns = state.config?.games?.house?.buyIns || ["1.00"];
    $("buy-in").innerHTML = buyIns
      .map((value) => `<option value="${esc(value)}">${money(value)}</option>`)
      .join("");
    $("cap-note").textContent = `Cash-outs are capped at ${money(state.config?.games?.house?.maxPayoutUsd)} per session.`;
    const lastName = localStorage.getItem("arena:name");
    if (lastName) $("player-name").value = lastName;
    $("title").textContent = label;
  }

  function renderFund(view) {
    const { session: s, payment, demoMode } = view;
    $("fund").hidden = s.phase !== "awaiting_deposit";
    if ($("fund").hidden) return;
    $("fund-body").innerHTML = `
      <p class="hint">${esc(paymentText(payment))}</p>
      <div class="seat-actions">
        <button class="btn primary" data-busy data-house="deposit">Pay ${money(s.buyInUsd)} with Tokenpe</button>
        ${demoMode ? '<button class="btn ghost" data-busy data-house="demo-pay">Simulate payment</button>' : ""}
      </div>`;
  }

  function renderEnded(view) {
    const { session: s, result } = view;
    const ended = s.phase === "cashed_out" || s.phase === "busted";
    $("ended").hidden = !ended;
    if (!ended) return;
    if (s.phase === "busted") {
      $("ended-body").innerHTML = `
        <div class="result lose">
          <p class="eyebrow">Session over</p>
          <h3>The balance ran out</h3>
          <p class="hint">${s.rounds} rounds played from a ${money(s.depositUsd)} buy-in.</p>
          <a class="btn" href="/${game}">Start a new session</a>
        </div>`;
      return;
    }
    $("ended-body").innerHTML = `
      <div class="result win">
        <p class="eyebrow">Cashed out</p>
        <h3>${money(result.potUsd)} is yours</h3>
        <div class="code-box">
          <code>${esc(result.claimCode || "—")}</code>
          <button class="btn small ghost" data-house="copy-code">Copy</button>
        </div>
        <a class="btn primary" href="/claim?game=${game}&id=${encodeURIComponent(s.id)}">Claim to my wallet</a>
        <p class="hint">Valid until ${esc(new Date(result.codeExpiresAt).toLocaleString())}.${
          result.claimed ? " This code has already been redeemed." : ""
        }</p>
      </div>`;
  }

  function renderHistory(view) {
    const rows = view.history || [];
    $("history-block").hidden = !rows.length;
    if (!rows.length) return;
    $("history").innerHTML = `
      <table class="history">
        <thead><tr><th>#</th>${historyHead}<th>Bet</th><th>Multiplier</th><th>Paid</th></tr></thead>
        <tbody>
          ${rows
            .map(
              (row) => `
              <tr>
                <td>${row.nonce}</td>
                ${historyRow(row)}
                <td>${money(row.betUsd)}</td>
                <td>${row.multiplier.toFixed(2)}×</td>
                <td class="${row.winCents > row.betCents ? "win" : row.winCents === 0 ? "loss" : ""}">${money(row.winUsd)}${
                  row.capped ? " · capped" : ""
                }</td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table>`;
  }

  function renderFairness(view) {
    const f = view.session.fairness;
    $("fairness").hidden = false;
    $("fairness-body").innerHTML = `
      <dl>
        <dt>Server seed hash</dt><dd>${esc(f.serverSeedHash)}</dd>
        <dt>Client seed</dt><dd>${esc(f.clientSeed)}</dd>
        <dt>Server seed</dt><dd>${f.serverSeed ? esc(f.serverSeed) : "revealed when the session ends"}</dd>
      </dl>
      <p>Each round uses HMAC-SHA256(server seed, "client seed:round:block"). Check that the revealed
      seed hashes to the value shown before your first round.</p>`;
  }

  function apply(view) {
    state.view = view;
    const s = view.session;
    $("setup").hidden = true;
    $("balance-box").hidden = s.phase === "awaiting_deposit";
    $("balance").textContent = money(s.balanceUsd);
    $("title").textContent = `${label} · ${s.name}`;
    $("sub").textContent =
      s.phase === "awaiting_deposit"
        ? `Buy in for ${money(s.buyInUsd)} to start.`
        : s.phase === "playing"
          ? `Bought in for ${money(s.depositUsd)}. Cash out whenever you like.`
          : "This session has ended.";

    const badge = $("payout-badge");
    badge.textContent = modeLabel(state.config?.payoutMode || "…");
    badge.dataset.mode = state.config?.payoutMode || "";

    renderFund(view);
    renderEnded(view);
    renderHistory(view);
    renderFairness(view);
    $("game").hidden = s.phase !== "playing";
    if (s.phase === "playing") renderGame(view, { act, busy: state.busy });
    $("cashout-bar").hidden = s.phase !== "playing";
    $("cashout-btn").textContent = `End session and cash out ${money(s.balanceUsd)}`;
    $("cashout-btn").disabled = Boolean(view.active) || state.busy || Boolean(holdApply?.());
    if (s.phase !== "awaiting_deposit" && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  async function poll() {
    if (inFlight || !sessionId || !session || state.busy) return;
    if (holdApply?.()) return;
    inFlight = true;
    try {
      apply(await api(`${apiBase}/${encodeURIComponent(sessionId)}`, { headers: { "X-Player-Token": session.token } }));
    } catch (err) {
      toast(toastEl, err.message);
    } finally {
      inFlight = false;
    }
  }

  document.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-house]");
    if (!target) return;
    const action = target.dataset.house;
    if (action === "deposit") {
      const res = await act("deposit");
      if (res?.checkoutUrl) location.href = res.checkoutUrl;
    } else if (action === "demo-pay") {
      await act("demo-pay");
    } else if (action === "copy-code") {
      const ok = await copyText(state.view?.result?.claimCode || "");
      toast(toastEl, ok ? "Code copied." : "Could not copy the code.", ok ? "ok" : "error");
    }
  });

  $("cashout-btn").addEventListener("click", async () => {
    if (!confirm(`End the session and cash out ${money(state.view?.session.balanceUsd)}?`)) return;
    await act("cashout");
  });

  $("start-btn").addEventListener("click", async () => {
    const name = $("player-name").value.trim();
    if (!name) return toast(toastEl, "Give your player a name.");
    const button = $("start-btn");
    button.disabled = true;
    try {
      const res = await api(apiBase, {
        method: "POST",
        body: { name, buyInUsd: $("buy-in").value, clientSeed: $("client-seed").value.trim() },
      });
      localStorage.setItem("arena:name", name);
      saveSession(res.sessionId, { token: res.playerToken });
      location.href = `/${game}?id=${encodeURIComponent(res.sessionId)}`;
    } catch (err) {
      toast(toastEl, err.message);
      button.disabled = false;
    }
  });

  async function boot() {
    try {
      state.config = await api("/api/config");
      paintHeader(state.config);
      const badge = $("payout-badge");
      badge.textContent = modeLabel(state.config.payoutMode);
      badge.dataset.mode = state.config.payoutMode;
    } catch (err) {
      toast(toastEl, err.message);
    }
    if (!sessionId || !session) {
      if (sessionId) toast(toastEl, "This session belongs to another browser. Start your own.");
      renderSetup();
      return;
    }
    if (params.get("canceled")) toast(toastEl, "Checkout canceled. Your buy-in is still open.", "ok");
    await poll();
    timer = setInterval(poll, 2000);
  }

  return { boot, act, apply, state, toast: (message, kind) => toast(toastEl, message, kind) };
}
