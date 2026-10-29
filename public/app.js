import { api, modeLabel, paintHeader, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");

function enterRoom(payload) {
  localStorage.setItem(
    `arena:${payload.roomId}`,
    JSON.stringify({ seat: payload.seat, token: payload.playerToken }),
  );
  location.href = `/room?id=${encodeURIComponent(payload.roomId)}`;
}

async function boot() {
  try {
    const config = await api("/api/config");
    $("entry-fee").textContent = config.entryFeeUsd;
    const blurb = document.getElementById("entry-blurb");
    if (blurb) blurb.textContent = config.entryFeeUsd;
    paintHeader(config);

    const badge = $("payout-badge");
    badge.textContent = modeLabel(config.payoutMode);
    badge.dataset.mode = config.payoutMode;

    $("mode-note").textContent =
      config.payoutMode === "simulated"
        ? "Practice mode. A claim is marked paid and no USDC moves."
        : "A real claim sends the pot from the merchant wallet to the winner.";

    if (!config.keyConfigured) {
      toast(toastEl, "TOKENPE_API_KEY is not set, so deposits will fail. Add a tk_test_ key to .env.");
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
    } else {
      $("create-name").focus();
    }

    if (new URLSearchParams(location.search).get("canceled")) {
      toast(toastEl, "Checkout canceled. Your deposit is still open in the room.", "ok");
    }
  } catch (err) {
    toast(toastEl, err.message);
  }
}

$("create-btn").addEventListener("click", async () => {
  const name = $("create-name").value.trim();
  if (!name) return toast(toastEl, "Give your player a name.");
  const button = $("create-btn");
  button.disabled = true;
  try {
    const payload = await api("/api/rooms", { method: "POST", body: { name } });
    localStorage.setItem("arena:name", name);
    enterRoom(payload);
  } catch (err) {
    toast(toastEl, err.message);
    button.disabled = false;
  }
});

$("join-btn").addEventListener("click", async () => {
  const name = $("join-name").value.trim();
  const joinCode = $("join-code").value.trim();
  if (!joinCode) return toast(toastEl, "Enter the six-character join code.");
  if (!name) return toast(toastEl, "Give your player a name.");
  const button = $("join-btn");
  button.disabled = true;
  try {
    const payload = await api("/api/join", { method: "POST", body: { joinCode, name } });
    localStorage.setItem("arena:name", name);
    enterRoom(payload);
  } catch (err) {
    toast(toastEl, err.message);
    button.disabled = false;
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
