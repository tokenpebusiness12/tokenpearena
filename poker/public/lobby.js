import { api, modeLabel, paintHeader, saveSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");

function enterTable(payload) {
  saveSession(payload.tableId, { seat: payload.seat, token: payload.playerToken });
  location.href = `/poker/table?id=${encodeURIComponent(payload.tableId)}`;
}

async function boot() {
  try {
    const config = await api("/api/config");
    paintHeader(config);
    const poker = config.games?.poker || {};
    $("buy-in").textContent = poker.buyInUsd || config.entryFeeUsd;
    $("buy-in-blurb").textContent = poker.buyInUsd || config.entryFeeUsd;
    $("chips-blurb").textContent = Number(poker.startingChips || 1000).toLocaleString();
    $("clock-blurb").textContent = poker.actionSeconds || 60;

    const badge = $("payout-badge");
    badge.textContent = modeLabel(config.payoutMode);
    badge.dataset.mode = config.payoutMode;
    $("mode-note").textContent =
      config.payoutMode === "simulated"
        ? "Practice mode. A claim is marked paid and no USDC moves."
        : "A real claim sends the pot from the merchant wallet to the winner.";
  } catch (err) {
    toast(toastEl, err.message);
  }

  const lastName = localStorage.getItem("arena:name");
  if (lastName) {
    $("create-name").value = lastName;
    $("join-name").value = lastName;
  }
  const join = new URLSearchParams(location.search).get("join");
  if (join) {
    $("join-code").value = join.toUpperCase();
    $("join-name").focus();
  }
}

$("create-btn").addEventListener("click", async () => {
  const name = $("create-name").value.trim();
  if (!name) return toast(toastEl, "Give your player a name.");
  $("create-btn").disabled = true;
  try {
    const payload = await api("/api/poker/tables", { method: "POST", body: { name } });
    localStorage.setItem("arena:name", name);
    enterTable(payload);
  } catch (err) {
    toast(toastEl, err.message);
    $("create-btn").disabled = false;
  }
});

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
