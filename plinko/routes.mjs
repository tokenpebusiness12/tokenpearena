import { centsFromInput, createHouseGame } from "../lib/house.mjs";
import { drop, PAYTABLE } from "./engine.mjs";

export function createPlinkoRoutes(shared, { publicDir }) {
  const house = createHouseGame(shared, {
    game: "plinko",
    label: "Plinko",
    publicDir,
    assets: new Set(["plinko.js", "plinko.css", "physics.js"]),
    activeView: () => null,
    actions: {
      drop(session, body, { credit }) {
        const betCents = centsFromInput(body.betUsd);
        if (betCents === null) return { ok: false, status: 400, error: "Enter a bet like 0.50." };
        return drop(session, {
          betCents,
          rows: Number(body.rows),
          risk: String(body.risk || ""),
          credit,
        });
      },
    },
  });

  return {
    async handle(req, res, url) {
      if (req.method === "GET" && url.pathname === "/api/plinko/paytable") {
        shared.json(res, 200, { paytable: PAYTABLE });
        return true;
      }
      return house.handle(req, res, url);
    },
    summary: house.summary,
  };
}
