import { api, copyText, esc, money, paintHeader, readSession, saveSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);

function typedAmount(value, maxCents = 100_000) {
  const text = String(value ?? "").trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!Number.isInteger(cents) || cents < 1 || cents > maxCents) return null;
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function paymentText(payment) {
  if (!payment) return "Not funded yet.";
  if (payment.status === "paid") return payment.simulated ? "Deposit marked paid for this rehearsal." : "Paid with Tokenpe.";
  if (payment.status === "awaiting_payment") return "Waiting for the wallet to pay.";
  if (payment.status === "processing") return "Confirming the payment on-chain.";
  if (["failed", "cancelled", "expired"].includes(payment.status)) {
    return "The deposit did not complete. Open it again.";
  }
  return "Checkout is open.";
}

// The shared shell for a single-player game against the house: buy in through
// checkout, play rounds, then cash the balance out as a winning code. The game
// page renders its own board into #game.
export function createHouse({ game, label, renderGame, historyRow, historyHead, holdApply, preview, homePath }) {
  const home = homePath || `/${game}`;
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

  function paintDemoPath(session) {
    const banner = $("paid-banner");
    if (!banner) return;
    if (session?.phase === "playing" && !session.demo) {
      banner.hidden = false;
      banner.textContent = `Paid with Tokenpe · ${money(session.depositUsd)}`;
      return;
    }
    if (session?.phase === "playing" && session.demo) {
      banner.hidden = false;
      banner.textContent = "Free play · $10 play money. Nothing is paid out.";
      return;
    }
    banner.hidden = true;
  }

  function showHome(visible) {
    const homeLayout = $("home-layout");
    if (homeLayout) homeLayout.hidden = !visible;
  }

  function selectedAmount() {
    return $("deposit-amount")?.value || "1.00";
  }

  function setAmount(amount, { other = false } = {}) {
    const input = $("deposit-amount");
    const otherBox = $("other-amount");
    const chips = $("amount-chips");
    if (input) input.value = amount;
    const preset = [...(chips?.querySelectorAll("[data-amount]") || [])].some(
      (chip) => chip.dataset.amount === amount,
    );
    const useOther = other || !preset;
    if (otherBox) otherBox.hidden = !useOther;
    for (const chip of chips?.querySelectorAll("[data-amount]") || []) {
      chip.classList.toggle("is-selected", useOther ? chip.dataset.amount === "other" : chip.dataset.amount === amount);
    }
    const button = $("pay-btn");
    const next = typedAmount(amount, Math.min(100_000, Math.round(Number(state.config?.games?.house?.maxPayoutUsd || 25) * 100)));
    if (button) button.textContent = next ? `Deposit ${money(next)}` : "Deposit";
  }

  function showReturnNote(message) {
    const note = $("return-note");
    if (!note) return;
    note.hidden = !message;
    note.textContent = message || "";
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
    $("fund").hidden = true;
  }

  function renderEnded(view) {
    const { session: s, result } = view;
    const ended = s.phase === "cashed_out" || s.phase === "busted";
    $("ended").hidden = !ended;
    if (!ended) return;
    if (s.demo) {
      $("ended-body").innerHTML = `
        <div class="result ${s.phase === "busted" ? "lose" : "win"}">
          <p class="eyebrow">Demo over</p>
          <h3>${s.phase === "busted" ? "The play balance ran out" : `${money(s.balanceUsd)} in play money`}</h3>
          <p class="hint">${s.rounds} ${s.rounds === 1 ? "round" : "rounds"}. Nothing was paid out.</p>
          <a class="btn" href="${home}">Play again</a>
        </div>`;
      return;
    }
    if (s.phase === "busted") {
      $("ended-body").innerHTML = `
        <div class="result lose">
          <p class="eyebrow">Session over</p>
          <h3>The balance ran out</h3>
          <p class="hint">${s.rounds} rounds played from a ${money(s.depositUsd)} buy-in.</p>
          <a class="btn" href="${home}">Start a new session</a>
        </div>`;
      return;
    }
    $("ended-body").innerHTML = `
      <div class="result win">
        <p class="eyebrow">Ready to withdraw</p>
        <h3>${money(result.potUsd)} leaves the merchant wallet</h3>
        <p class="hint">Tokenpe pays this balance to the player's wallet.</p>
        <div class="code-box">
          <code>${esc(result.claimCode || "—")}</code>
          <button class="btn small ghost" data-house="copy-code">Copy</button>
        </div>
        <a class="btn primary" href="/claim?game=${game}&id=${encodeURIComponent(s.id)}">Withdraw with Tokenpe</a>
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
    if (!$("fairness")) return;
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
    $("balance-box").hidden = s.phase === "awaiting_deposit";
    $("balance").textContent = money(s.balanceUsd);
    paintDemoPath(s);

    if (state.config?.payoutMode) paintHeader(state.config);

    if (s.phase === "awaiting_deposit") {
      renderPay({ amount: s.buyInUsd, message: returnMessage(view) });
      renderEnded(view);
      $("game").hidden = true;
      $("cashout-bar").hidden = true;
      $("history-block").hidden = true;
      return;
    }

    showHome(false);
    $("setup").hidden = true;
    if ($("title") && s.phase !== "playing") {
      $("title").textContent = s.demo ? "Free play ended" : "Withdraw";
    }
    renderFund(view);
    renderEnded(view);
    renderHistory(view);
    renderFairness(view);
    $("game").hidden = s.phase !== "playing";
    const about = $("game-about");
    if (about) about.hidden = s.phase === "playing" || s.phase === "cashed_out" || s.phase === "busted";
    if (s.phase === "playing") renderGame(view, { act, busy: state.busy });
    $("cashout-bar").hidden = s.phase !== "playing";
    $("cashout-btn").textContent = s.demo
      ? "End free play"
      : `Withdraw ${money(s.balanceUsd)}`;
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
    const demo = state.view?.session.demo;
    const message = demo
      ? "End free play? Nothing is paid out."
      : `Withdraw ${money(state.view?.session.balanceUsd)} from the merchant wallet?`;
    if (!confirm(message)) return;
    await act("cashout");
  });

  async function openSession(demo) {
    const name = ($("player-name")?.value || localStorage.getItem("arena:name") || "Player").trim();
    if (!name) return toast(toastEl, "Give your player a name.");
    const button = demo ? $("demo-btn") : $("start-btn");
    if (button) button.disabled = true;
    try {
      const res = await api(apiBase, {
        method: "POST",
        body: {
          name,
          buyInUsd: demo ? undefined : $("buy-in")?.value,
          clientSeed: $("client-seed")?.value.trim() || "",
          demo,
        },
      });
      localStorage.setItem("arena:name", name);
      saveSession(res.sessionId, { token: res.playerToken });
      location.href = `${home}?id=${encodeURIComponent(res.sessionId)}`;
    } catch (err) {
      toast(toastEl, err.message);
      if (button) button.disabled = false;
    }
  }

  $("start-btn")?.addEventListener("click", () => openSession(false));
  $("demo-btn")?.addEventListener("click", () => openSession(true));

  function returnMessage(view) {
    const payment = view?.payment;
    if (params.get("canceled")) return "Payment was cancelled. Your amount is still selected.";
    if (payment && ["failed", "cancelled", "expired"].includes(payment.status)) {
      return "The payment did not complete. Your amount is still selected.";
    }
    if (payment?.status === "awaiting_payment" || payment?.status === "processing") {
      return "Checkout is still open. Deposit again to continue.";
    }
    return "";
  }

  function renderPay({ amount, message } = {}) {
    $("game").hidden = true;
    $("ended").hidden = true;
    $("fund").hidden = true;
    $("cashout-bar").hidden = true;
    $("setup").hidden = false;
    showHome(true);
    paintDemoPath(null);
    if ($("title")) $("title").textContent = "Deposit to play Mines";
    const capNumber = Number(state.config?.games?.house?.maxPayoutUsd || 25);
    const cap = Number.isInteger(capNumber) ? `$${capNumber}` : money(capNumber);
    if ($("sub")) $("sub").textContent = `Find gems, avoid the mines, then withdraw what you win, up to ${cap}.`;
    const buyIns = state.config?.games?.house?.buyIns || ["1.00", "2.00", "5.00"];
    const chips = $("amount-chips");
    if (chips && !chips.dataset.ready) {
      chips.innerHTML = `${buyIns
        .map((value) => `<button type="button" class="amount-chip" data-amount="${esc(value)}">$${Number(value)}</button>`)
        .join("")}<button type="button" class="amount-chip" data-amount="other">Other</button>`;
      chips.dataset.ready = "1";
      chips.addEventListener("click", (event) => {
        const chip = event.target.closest("[data-amount]");
        if (!chip) return;
        if (chip.dataset.amount === "other") {
          setAmount(selectedAmount(), { other: true });
          $("deposit-amount")?.focus();
          return;
        }
        setAmount(chip.dataset.amount);
      });
      $("deposit-amount")?.addEventListener("input", () => setAmount($("deposit-amount").value, { other: true }));
      $("pay-btn")?.addEventListener("click", () => {
        const capCents = Math.min(100_000, Math.round(Number(state.config?.games?.house?.maxPayoutUsd || 25) * 100));
        payNow(typedAmount(selectedAmount(), capCents), money(capCents / 100));
      });
    }
    setAmount(amount || buyIns[0] || "1.00");
    showReturnNote(message || "");
  }

  async function payNow(buyInUsd, capLabel = "$1,000.00") {
    const button = $("pay-btn");
    if (!buyInUsd) {
      toast(toastEl, `Enter a deposit from $0.01 to ${capLabel}.`);
      return;
    }
    if (button) button.disabled = true;
    const name = localStorage.getItem("arena:name") || "Player";
    try {
      let id = sessionId;
      let token = session?.token;
      const retry = id && token && state.view?.session?.phase === "awaiting_deposit" && state.view.session.buyInUsd === buyInUsd;
      if (!retry) {
        const res = await api(apiBase, {
          method: "POST",
          body: { name, buyInUsd, demo: false },
        });
        id = res.sessionId;
        token = res.playerToken;
        localStorage.setItem("arena:name", name);
        saveSession(id, { token });
      }
      const deposit = await api(`${apiBase}/${encodeURIComponent(id)}/deposit`, {
        method: "POST",
        body: { playerToken: token },
      });
      if (!deposit.checkoutUrl) {
        toast(toastEl, "Checkout did not open.");
        if (button) button.disabled = false;
        return;
      }
      location.href = deposit.checkoutUrl;
    } catch (err) {
      toast(toastEl, err.message);
      if (button) button.disabled = false;
    }
  }

  async function boot() {
    try {
      state.config = await api("/api/config");
      paintHeader(state.config);
    } catch (err) {
      toast(toastEl, err.message);
    }
    if (!sessionId || !session) {
      if (sessionId) {
        toast(toastEl, "This session belongs to another browser. Start your own.");
        renderPay();
        return;
      }
      if (params.get("demo") === "1") {
        $("game").hidden = false;
        preview?.();
        const nameField = $("player-name");
        if (nameField && !nameField.value.trim()) {
          nameField.value = localStorage.getItem("arena:name") || "Player";
        }
        openSession(true);
        return;
      }
      renderPay();
      return;
    }
    await poll();
    timer = setInterval(poll, 2000);
  }

  return { boot, act, apply, state, toast: (message, kind) => toast(toastEl, message, kind) };
}
