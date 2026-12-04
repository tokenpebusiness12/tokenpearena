import { api, paintHeader } from "/ui.js";

const search = document.getElementById("lobby-search");
const empty = document.getElementById("lobby-empty");
const cards = [...document.querySelectorAll(".game-card")];
const chips = [...document.querySelectorAll("[data-filter]")];
let filter = "all";

function apply() {
  const term = (search?.value || "").trim().toLowerCase();
  let shown = 0;
  for (const card of cards) {
    const kindOk = filter === "all" || card.dataset.kind === filter;
    const textOk = !term || card.innerText.toLowerCase().includes(term);
    const visible = kindOk && textOk;
    card.hidden = !visible;
    if (visible) shown += 1;
  }
  if (empty) empty.hidden = shown > 0;
}

for (const chip of chips) {
  chip.addEventListener("click", () => {
    filter = chip.dataset.filter;
    for (const other of chips) other.setAttribute("aria-pressed", other === chip ? "true" : "false");
    apply();
  });
}

search?.addEventListener("input", apply);

async function boot() {
  try {
    paintHeader(await api("/api/config"));
  } catch {
    /* The lobby still works if config is slow. */
  }
}

boot();
