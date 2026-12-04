export async function api(path, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: text.slice(0, 300) };
  }
  if (!res.ok) {
    const err = new Error(parsed.error || `Request failed (${res.status}).`);
    err.status = res.status;
    err.body = parsed;
    throw err;
  }
  return parsed;
}

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : "—";
}

export function toast(el, message, kind = "error") {
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => {
    el.hidden = true;
  }, 4200);
}

export function readSession(roomId) {
  try {
    const raw = localStorage.getItem(`arena:${roomId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(roomId, session) {
  localStorage.setItem(`arena:${roomId}`, JSON.stringify(session));
}

export function modeLabel(mode) {
  if (mode === "simulated") return "Practice payout";
  if (mode === "portal" || mode === "api") return "Live payout";
  return mode;
}

function settlePill(el) {
  if (!el) return;
  el.classList.remove("pill-load");
  el.removeAttribute("aria-busy");
  const skel = el.querySelector(".skel");
  if (skel) skel.remove();
}

export function paintHeader(config) {
  const net = document.getElementById("network-pill");
  if (net) {
    const label = config?.networkLabel || "";
    settlePill(net);
    net.textContent = label;
    net.dataset.network = config?.network || "";
    net.hidden = !label;
  }

  const badge = document.getElementById("payout-badge") || document.getElementById("mode-badge");
  if (badge && config?.payoutMode) {
    settlePill(badge);
    badge.textContent = modeLabel(config.payoutMode);
    badge.dataset.mode = config.payoutMode;
  }

  if (config?.operatorsUrl) {
    for (const cta of document.querySelectorAll("#operators-cta, [data-operators]")) {
      cta.href = config.operatorsUrl;
    }
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const input = document.createElement("textarea");
    input.value = text;
    document.body.appendChild(input);
    input.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    input.remove();
    return ok;
  }
}
