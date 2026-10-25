import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const empty = () => ({ rooms: {}, claims: {}, payments: {} });

export function createStore(file, { log = console } = {}) {
  let state = empty();
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    state = { ...empty(), ...raw };
    state.rooms ||= {};
    state.claims ||= {};
    state.payments ||= {};
  } catch (err) {
    if (err.code !== "ENOENT") log.warn(`arena: could not read ${file}: ${err.message}`);
  }

  let timer = null;

  function saveNow() {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, file);
  }

  function save() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        saveNow();
      } catch (err) {
        log.error(`arena: could not write ${file}: ${err.message}`);
      }
    }, 25);
    if (typeof timer.unref === "function") timer.unref();
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      saveNow();
    } catch (err) {
      log.error(`arena: could not write ${file}: ${err.message}`);
    }
  }

  return { state, save, flush };
}
