import { api, esc, money, paintHeader, saveSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");

function enterTable(payload) {
  saveSession(payload.tableId, { seat: payload.seat, token: payload.playerToken });
  location.href = `/poker/table?id=${encodeURIComponent(payload.tableId)}`;
}

function typedAmount(value) {
  const text = String(value ?? "").trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!Number.isInteger(cents) || cents < 1 || cents > 100_000) return null;
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function showPay(amount, joinCode = "") {
  const savedName = localStorage.getItem("arena:name") || "";
  document.querySelector(".ticket").outerHTML = `
    <section class="ticket" id="pay-card">
      <h2>Deposit</h2>
      <p class="hint">Set the amount, then pay at checkout. The table opens after the payment lands.</p>
      <label class="field">
        <span>Amount</span>
        <div class="bet-group">
          <span class="bet-unit">$</span>
          <input id="deposit-amount" inputmode="decimal" value="${amount}" autocomplete="off" />
        </div>
      </label>
      <button class="btn primary" id="pay-btn" type="button">Deposit ${money(amount)}</button>
      <button class="btn" id="demo-btn" type="button">Play free demo</button>
      <div class="demo-choices" id="demo-choices" hidden>
        <button class="btn" id="demo-bot" type="button">Play the house</button>
        <button class="btn" id="demo-friend" type="button">Play a friend</button>
        <p class="hint">The house is a bot. A friend gets a join code and sits across from you. Nothing is paid out.</p>
      </div>
      <p class="hint">Free play does not pay out.</p>
      <div class="ticket-split">
        <h2>Join with a code</h2>
        <label class="field">
          <span>Join code</span>
          <input id="join-code" maxlength="8" value="${esc(joinCode)}" autocomplete="off" />
        </label>
        <label class="field">
          <span>Your name</span>
          <input id="join-name" maxlength="24" value="${esc(savedName)}" placeholder="Grace" autocomplete="nickname" />
        </label>
        <button class="btn" id="join-btn" type="button">Take the seat</button>
      </div>
    </section>`;
  const input = $("deposit-amount");
  const button = $("pay-btn");
  input.addEventListener("input", () => {
    const next = typedAmount(input.value);
    button.textContent = next ? `Deposit ${money(next)}` : "Deposit";
  });
  button.addEventListener("click", () => payTable(typedAmount(input.value)));
  bindDemoChoices();
  $("join-btn").addEventListener("click", joinTable);
  for (const field of [$("join-code"), $("join-name")]) {
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") joinTable();
    });
  }
  if (joinCode) $("join-name").focus();
}

async function joinTable() {
  const name = $("join-name").value.trim();
  const joinCode = $("join-code").value.trim();
  const button = $("join-btn");
  if (!joinCode) return toast(toastEl, "Enter the six-character join code.");
  if (!name) return toast(toastEl, "Give your player a name.");
  button.disabled = true;
  try {
    const payload = await api("/api/poker/join", { method: "POST", body: { joinCode, name } });
    localStorage.setItem("arena:name", name);
    enterTable(payload);
  } catch (err) {
    toast(toastEl, err.message);
    button.disabled = false;
  }
}

async function payTable(buyInUsd) {
  const button = $("pay-btn");
  if (!buyInUsd) {
    toast(toastEl, "Enter a deposit from $0.01 to $1,000.00.");
    return;
  }
  button.disabled = true;
  const name = localStorage.getItem("arena:name") || "Player";
  try {
    const payload = await api("/api/poker/tables", { method: "POST", body: { name, buyInUsd, demo: false } });
    localStorage.setItem("arena:name", name);
    saveSession(payload.tableId, { seat: payload.seat, token: payload.playerToken });
    const deposit = await api(`/api/poker/tables/${encodeURIComponent(payload.tableId)}/deposit`, {
      method: "POST",
      body: { playerToken: payload.playerToken },
    });
    if (!deposit.checkoutUrl) {
      toast(toastEl, "Checkout did not open.");
      button.disabled = false;
      return;
    }
    location.href = deposit.checkoutUrl;
  } catch (err) {
    toast(toastEl, err.message);
    button.disabled = false;
  }
}

async function boot() {
  const params = new URLSearchParams(location.search);
  let config = null;
  try {
    config = await api("/api/config");
    paintHeader(config);
  } catch (err) {
    toast(toastEl, err.message);
  }

  const showDemoChoices = params.get("demo") === "1";

  const poker = config?.games?.poker || {};
  const buyIn = poker.buyInUsd || config?.entryFeeUsd || "2.00";
  if ($("buy-in-blurb")) $("buy-in-blurb").textContent = money(buyIn);
  if ($("chips-blurb")) $("chips-blurb").textContent = Number(poker.startingChips || 1000).toLocaleString();
  if ($("clock-blurb")) $("clock-blurb").textContent = poker.actionSeconds || 60;
  if ($("mode-note")) {
    $("mode-note").textContent =
      config?.payoutMode === "simulated"
        ? "Practice mode. A claim is marked paid and no funds move."
        : "A win is paid to the wallet entered at the cashier.";
  }
  showPay(buyIn, (params.get("join") || "").toUpperCase());
  if (showDemoChoices) {
    const choices = $("demo-choices");
    if (choices) choices.hidden = false;
  }
}

function bindDemoChoices() {
  $("demo-btn")?.addEventListener("click", () => {
    const choices = $("demo-choices");
    if (choices) choices.hidden = false;
  });
  $("demo-bot")?.addEventListener("click", () => openTable(true, "house"));
  $("demo-friend")?.addEventListener("click", () => openTable(true, "friend"));
}

async function openTable(demo, opponent) {
  const name = ($("create-name")?.value || $("join-name")?.value || localStorage.getItem("arena:name") || "Player").trim();
  if (!name) return toast(toastEl, "Give your player a name.");
  const button = demo ? $(opponent === "friend" ? "demo-friend" : "demo-bot") : $("create-btn");
  if (button) button.disabled = true;
  try {
    const payload = await api("/api/poker/tables", {
      method: "POST",
      body: { name, demo, ...(demo ? { opponent } : {}) },
    });
    localStorage.setItem("arena:name", name);
    enterTable(payload);
  } catch (err) {
    toast(toastEl, err.message);
    if (button) button.disabled = false;
  }
}

$("create-btn").addEventListener("click", () => openTable(false));
bindDemoChoices();

$("join-btn").addEventListener("click", async () => {
  const name = $("join-name").value.trim();
  const joinCode = $("join-code").value.trim();
  if (!joinCode) return toast(toastEl, "Enter the six-character join code.");
  if (!name) return toast(toastEl, "Give your player a name.");
  $("join-btn").disabled = true;
  try {
    const payload = await api("/api/poker/join", { method: "POST", body: { joinCode, name } });
    localStorage.setItem("arena:name", name);
    enterTable(payload);
  } catch (err) {
    toast(toastEl, err.message);
    $("join-btn").disabled = false;
  }
});

for (const input of [$("join-code"), $("join-name")]) {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") $("join-btn").click();
  });
}
$("create-name").addEventListener("keydown", (event) => {
  if (event.key === "Enter") $("create-btn").click();
});

boot();
