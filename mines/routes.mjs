import { centsFromInput, createHouseGame } from "../lib/house.mjs";
import { activeView, cashOutRound, revealTile, startRound } from "./engine.mjs";

export function createMinesRoutes(shared, { publicDir }) {
  const edgeBps = shared.settings.houseEdgeBps;

  return createHouseGame(shared, {
    game: "mines",
    label: "Mines",
    publicDir,
    assets: new Set(["mines.js", "mines.css"]),
    activeView: (round) => activeView(round, edgeBps),
    actions: {
      start(session, body) {
        const betCents = centsFromInput(body.betUsd);
        if (betCents === null) return { ok: false, status: 400, error: "Enter a bet like 0.50." };
        return startRound(session, { betCents, mines: Number(body.mines) });
      },
      reveal(session, body, { credit }) {
        return revealTile(session, Number(body.tile), { edgeBps, credit });
      },
      collect(session, _body, { credit }) {
        return cashOutRound(session, { edgeBps, credit });
      },
    },
  });
}
