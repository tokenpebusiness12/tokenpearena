import { centsFromInput, createHouseGame } from "../lib/house.mjs";
import { activeView, cashOutRound, stepForward, startRound } from "./engine.mjs";

export function createChickenRoutes(shared, { publicDir }) {
  const edgeBps = shared.settings.houseEdgeBps;

  return createHouseGame(shared, {
    game: "chicken",
    label: "Cross the Road",
    publicDir,
    assets: new Set(["chicken.js", "chicken.css"]),
    activeView: (round) => activeView(round, edgeBps),
    actions: {
      start(session, body) {
        const betCents = centsFromInput(body.betUsd);
        if (betCents === null) return { ok: false, status: 400, error: "Enter a bet like 0.50." };
        return startRound(session, { betCents, difficulty: String(body.difficulty || "") });
      },
      step(session, _body, { credit }) {
        return stepForward(session, { edgeBps, credit });
      },
      collect(session, _body, { credit }) {
        return cashOutRound(session, { edgeBps, credit });
      },
    },
  });
}
