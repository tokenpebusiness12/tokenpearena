import { api, esc, money, modeLabel, paintHeader, readSession, toast } from "/ui.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");
const params = new URLSearchParams(location.search);
const roomId = params.get("room");

let config = null;
let claimId = null;
let timer = null;
let inFlight = false;
let payoutOptions = [];

function selectedOption() {
  const select = $("payout-option");
  if (!select || !select.value || $("token-field").hidden) return null;
  return payoutOptions.find((option) => option.id === select.value) || null;
}

function validAddress(family, value) {
  if (family === "EVM") return /^0x[a-fA-F0-9]{40}$/.test(value);
  if (family === "SOL") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
  if (family === "BTC") return /^(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,90}$/.test(value);
  if (family === "SUI") return /^0x[a-fA-F0-9]{64}$/.test(value);
  if (family === "TRON") return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value);
  return value.length >= 16;
}

function addressError(family) {
  if (family === "SOL") return "Enter a Solana wallet address.";
  if (family === "EVM") return "Enter an EVM wallet address: 0x followed by 40 hex characters.";
  if (family === "BTC") return "Enter a Bitcoin wallet address.";
  if (family === "SUI") return "Enter a Sui wallet address.";
  if (family === "TRON") return "Enter a Tron wallet address.";
  return `Enter a ${family} wallet address.`;
}

function updatePayoutHint() {
  const option = selectedOption();
  const hint = $("payout-hint");
  if (!option) {
    hint.hidden = true;
    hint.textContent = "";
    $("wallet").placeholder = "0x…";
    return;
  }
  hint.hidden = false;
  hint.textContent =
    option.id === config?.payout?.asset
      ? "Direct transfer from the merchant's custody wallet."
      : `Cross-chain Dynamic flow to ${option.chain}.`;
  $("wallet").placeholder =
    option.family === "SOL" ? "Base58 Solana address" : option.family === "EVM" ? "0x…" : "Wallet address";
}

const COPY = {
  pending: ["Verifying the code", "Checking the code and the merchant balance."],
  processing: ["Releasing the pot", "The withdrawal is leaving the merchant wallet now."],
  pending_approval: ["Waiting for approval", "This withdrawal is above the approval threshold."],
  paid: ["Paid", "The pot left the merchant wallet."],
  failed: ["Payout failed", "The merchant console can retry this claim."],
};

function renderClaim(claim) {
  const [title, defaultText] = COPY[claim.status] || ["Working", "Updating the claim."];
  const text =
    claim.status === "processing" && claim.mode === "flow"
      ? "The Dynamic flow is moving the pot to the wallet you entered."
      : defaultText;
  const terminal = claim.status === "paid" || claim.status === "failed";
  const waiting = !terminal && claim.status !== "pending_approval";
  const explorer = config?.payout?.explorer || "https://sepolia.basescan.org";

  $("status-card").hidden = false;
  $("form-card").hidden = true;
  $("status-body").innerHTML = `
    <div class="status-card">
      ${waiting ? '<span class="spinner"></span>' : `<span class="pill" data-status="${esc(claim.status)}">${esc(claim.status.replace("_", " "))}</span>`}
      <div>
        <strong>${esc(title)}</strong>
        <p>${text}</p>
        <p>${money(claim.potUsd)} pot → <span class="mono">${esc(claim.walletAddress)}</span></p>
        ${
          claim.destChain
            ? `<p>${esc(claim.destChain)}${claim.destSymbol ? ` · ${esc(claim.destSymbol)}` : ""}</p>`
            : ""
        }
        ${
          claim.simulated
            ? "<p>Simulated release. No funds moved from the merchant wallet.</p>"
            : claim.txHash
              ? `<p>Transaction <a class="link mono" href="${esc(explorer)}/tx/${esc(claim.txHash)}" target="_blank" rel="noreferrer">${esc(claim.txHash.slice(0, 18))}…</a></p>`
              : ""
        }
        ${claim.error ? `<p class="error">${esc(claim.error)}</p>` : ""}
        ${claim.notes ? `<p>${esc(claim.notes)}</p>` : ""}
        ${
          claim.mode
            ? `<p>${
                claim.mode === "flow"
                  ? "Dynamic flow"
                  : claim.mode === "direct"
                    ? "Direct transfer"
                    : esc(claim.mode)
              }${claim.flowId ? ` · <span class="mono">${esc(claim.flowId)}</span>` : ""}</p>`
            : ""
        }
        <p>Requested ${money(claim.amountRequestedUsd || claim.potUsd)} · ${esc(modeLabel(claim.payoutMode))}${
          claim.withdrawalId ? ` · withdrawal <span class="mono">${esc(claim.withdrawalId)}</span>` : ""
        }</p>
      </div>
    </div>`;
  $("console-link").hidden = claim.status !== "failed";
  $("status-hint").textContent =
    claim.status === "paid"
      ? "Keep this page open as your receipt."
      : claim.status === "failed"
        ? "Retry from the merchant console, or ask the operator to fix the payout and release it again."
        : "This page updates by itself.";
}

async function pollClaim() {
  if (inFlight || !claimId) return;
  inFlight = true;
  try {
    const res = await api(`/api/claims/${encodeURIComponent(claimId)}`);
    renderClaim(res.claim);
    if (res.claim.status === "paid" || res.claim.status === "failed") {
      clearInterval(timer);
      timer = null;
    }
  } catch (err) {
    toast(toastEl, err.message);
  } finally {
    inFlight = false;
  }
}

$("claim-btn").addEventListener("click", async () => {
  const code = $("code").value.trim();
  const walletAddress = $("wallet").value.trim();
  const option = selectedOption();
  if (!code) return toast(toastEl, "Enter the winning code.");

  const family = option?.family || "EVM";
  if (!validAddress(family, walletAddress)) {
    return toast(toastEl, addressError(family));
  }

  const button = $("claim-btn");
  button.disabled = true;
  try {
    const payload = { code, walletAddress };
    if (option) {
      payload.destChainId = option.chainId;
      payload.destAsset = option.id;
    }
    const res = await api("/api/claims", { method: "POST", body: payload });
    claimId = res.claimId;
    renderClaim({
      id: res.claimId,
      status: res.status || "processing",
      potUsd: res.potUsd,
      walletAddress,
      payoutMode: config.payoutMode,
      amountRequestedUsd: res.potUsd,
      destChain: option?.chain || null,
      destSymbol: option?.symbol || null,
    });
    pollClaim();
    timer = setInterval(pollClaim, 1200);
  } catch (err) {
    toast(toastEl, err.message);
    button.disabled = false;
  }
});

$("code").addEventListener("input", (event) => {
  event.target.value = event.target.value.toUpperCase();
});

$("wallet").addEventListener("keydown", (event) => {
  if (event.key === "Enter") $("claim-btn").click();
});

async function boot() {
  try {
    config = await api("/api/config");
    paintHeader(config);
    const potUsd = money(Number(config.entryFeeUsd) * 2);
    $("pot-preview").textContent = potUsd;
    $("pot-preview-2").textContent = potUsd;

    const badge = $("payout-badge");
    badge.textContent = modeLabel(config.payoutMode);
    badge.dataset.mode = config.payoutMode;
    $("mode-note").textContent =
      config.payoutMode === "simulated"
        ? "Practice mode. This claim is marked paid and no USDC moves."
        : "The pot is sent from the merchant wallet to the address you enter.";

    try {
      const catalog = await api("/api/payout-options");
      payoutOptions = Array.isArray(catalog.options) ? catalog.options : [];
      if (payoutOptions.length) {
        $("token-field").hidden = false;
        $("payout-option").innerHTML = payoutOptions
          .map((option) => {
            const direct = option.id === catalog.sourceAsset ? " · direct" : "";
            return `<option value="${esc(option.id)}">${esc(option.chain)} · ${esc(
              option.symbol,
            )}${direct}</option>`;
          })
          .join("");
        $("payout-option").addEventListener("change", updatePayoutHint);
        updatePayoutHint();
      }
    } catch {
      // Keep the default payout with an EVM address if the catalog is unreachable.
    }

    if (roomId) {
      const session = readSession(roomId);
      if (session) {
        try {
          const view = await api(`/api/rooms/${encodeURIComponent(roomId)}`, {
            headers: { "X-Player-Token": session.token },
          });
          if (view.result?.claimCode) {
            $("code").value = view.result.claimCode;
            $("wallet").focus();
          }
          if (view.result?.claimed) {
            $("expiry").textContent = "This code has already been redeemed.";
          } else if (view.result?.codeExpiresAt) {
            $("expiry").textContent = `This code is valid until ${new Date(view.result.codeExpiresAt).toLocaleString()}.`;
          }
        } catch {
          // A stale session only means we cannot prefill the code.
        }
      }
    }
  } catch (err) {
    toast(toastEl, err.message);
  }
}

boot();
