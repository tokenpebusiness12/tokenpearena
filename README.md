# Northstar Play

A sample merchant site for Tokenpe client demos. The public page is one Mines game: the player
pays through the **real hosted checkout**, plays, and withdraws the balance from the
**merchant's Tokenpe wallet**. Other game engines stay on the server for tests, and their pages
redirect home so a client sees only this storefront.

| Surface | Path | What a client sees |
| --- | --- | --- |
| Sample store | `/` | Northstar Play Mines: deposit, play, withdraw |
| Withdraw | `/claim` | Payout code and wallet form |
| Presenter console | `/console` | Merchant wallet, deposits, claims |

Poker, Plinko, Cross the Road, and the old lobby stay in the repo for tests. Their public pages
redirect to `/`. Each game folder holds its rules (`engine.mjs`), its HTTP routes (`routes.mjs`)
and its pages (`public/`).

This is a demo app, not a product surface. It exists to show the money path on one screen.

```
player A ─┐                        ┌─ tokenpe balance ─┐
          ├─ hosted checkout ─────►│  merchant wallet  │──► winner wallet
player B ─┘                        └───────────────────┘
                 winner code ──► claim page ──► withdrawal
```

- No build step and no dependencies: Node's `http` and `fetch`.
- The merchant key and portal password live on the server and never reach the browser.
- All Tokenpe calls are server-side, so the browser origin never needs to be in
  `CORS_ALLOWED_ORIGINS`.
- Game state and claims persist to `data/state.json` (atomic write), so a restart does not lose
  a winning code.

## Run it

```sh
cp .env.example .env      # add a merchant key
npm start                 # http://localhost:4400
```

Create the key by onboarding a merchant in the `paygate` admin console. Match the key to the
deployment's network: check `GET /api/catalog` — if it lists mainnet chains, the `tk_live_` key
moves real funds. `api.staging.tokenpe.com` is on **mainnet** today, so `.env` here uses
`PAYOUT_CHAIN_ID=8453` (Base).

`GET /healthz` reports whether the key is loaded (it never echoes it).

| Variable | Default | Notes |
| --- | --- | --- |
| `TOKENPE_API_KEY` | — | Required for deposits. `tk_test_` on testnet, `tk_live_` on mainnet. |
| `TOKENPE_API_URL` | `https://api.staging.tokenpe.com` | Point at `http://localhost:8080` for the local API. |
| `ARENA_PORT` | `4400` | Also honours `PORT`, which Vercel sets. |
| `ARENA_BASE_URL` | request origin | Used to build `successUrl` / `cancelUrl`. Set it behind a proxy. |
| `ENTRY_FEE_USD` | `2.00` | Fixed server-side; the client cannot change it. |
| `DEMO_MODE` | `true` | Shows the "simulate payment" and "simulate release" buttons. |
| `PAYOUT_MODE` | `auto` | `auto` / `portal` / `api` / `simulated`. `auto` = portal when credentials exist, else simulated. |
| `PAYOUT_ASSET` | `base:usdc` | Source custody wallet. Mainnet payments settle as `solana:usdc`; use that when the merchant holds Solana USDC. |
| `PAYOUT_CHAIN_ID` | `84532` | Destination chain. Use `8453` for Base mainnet, `84532` for Base Sepolia. |
| `PAYOUT_DEST_ASSET` | `USDC` | |
| `PAYOUT_ADDRESS` | — | Only for `PAYOUT_MODE=api`. Must be the merchant's saved payout address. |
| `TOKENPE_PORTAL_EMAIL` / `TOKENPE_PORTAL_PASSWORD` | — | Needed to pay an arbitrary winner wallet. |
| `CONSOLE_USER` / `CONSOLE_PASSWORD` | `arena` / `change-me` | HTTP Basic gate for `/console`. |
| `POKER_BUY_IN_USD` | `ENTRY_FEE_USD` | Per player. The pot is twice this. |
| `POKER_STARTING_CHIPS` | `1000` | Chips per stack. Blinds start at 1%/2% of the stack. |
| `POKER_HANDS_PER_LEVEL` | `6` | Hands before the blinds rise. |
| `POKER_ACTION_SECONDS` | `60` | After this, the player to act checks, or folds facing a bet. |
| `HOUSE_BUY_INS_USD` | `1.00,2.00,5.00` | Buy-ins offered for Mines and Plinko. |
| `HOUSE_MAX_PAYOUT_USD` | `25.00` | A house session's balance never goes above this. |
| `HOUSE_EDGE_BPS` | `100` | Mines house edge. Plinko's paytables carry about 1%. |
| `CLAIM_TTL_HOURS` | `24` | How long a winning code stays valid. |
| `STATE_FILE` | `./data/state.json` | `/tmp/…` automatically on Vercel when KV is absent. |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | — | Injected by the Vercel Upstash integration; enables durable state. |

## Deploying on Vercel

`server.mjs` is a zero-config Node server entrypoint, so Vercel builds the whole app as one
function. `public/` is served by the CDN; `/console` and every `/api/*` route go through the
function.

```sh
vercel link
vercel env add TOKENPE_API_KEY production
vercel env add TOKENPE_PORTAL_EMAIL production
vercel env add TOKENPE_PORTAL_PASSWORD production
vercel env add CONSOLE_PASSWORD production
vercel env add PAYOUT_MODE production        # portal
vercel env add PAYOUT_ASSET production       # solana:usdc on mainnet
vercel env add PAYOUT_CHAIN_ID production    # 8453 (Base mainnet)
vercel --prod
```

Set the same variables for `preview` if you want preview deployments to work.

**State:** the Upstash KV integration injects `KV_REST_API_URL` and `KV_REST_API_TOKEN`. When both
are set, every request takes a short Redis lock, loads the room document, and writes it back after
the response — so rooms survive a cold start and multiple instances. Without them the arena uses a
local file (`/tmp` on Vercel, which is per instance and not durable).

Payouts are awaited inside the request because work after the response is not guaranteed on
Vercel. The claim id remains the withdrawal idempotency key, so a retry cannot pay twice.

## The demo path

Open `/`. The player deposits with Tokenpe, plays Mines, then withdraws the balance to a wallet.
`/console` is the presenter view of the merchant wallet. If checkout is unavailable, **Play free**
starts a labeled play-money session that is not paid out.

The older room flow is still on the API:

1. **Create a room** at `/`. Seat A gets a six-character join code and a share link.
2. **Second browser** (incognito) opens `/?join=CODE`, joins as seat B, and both seats show
   `funded 0 of 2`.
3. Both press **Deposit $2.00**. The browser redirects to the Tokenpe hosted checkout. Returning
   to the room polls the API until both payments are `paid`.
4. **Pick rock, paper or scissors.** Picks stay hidden until both players have chosen. A draw
   replays the round with no extra deposit.
5. The winner sees the pot and an eight-character code. The loser sees the reveal.
6. The winner opens **Claim to my wallet**, enters the code (pre-filled from their session),
   chooses the payout token, and enters the wallet address for that chain.
7. The claim page polls until `paid`, showing the tx hash. `/console` (Basic auth) shows the
   merchant balance, deposits, rooms and claims, and can retry a failed payout.

The code is shown only to the winner's seat, single-use, and expires.

### If on-chain payment is not funded

`DEMO_MODE=true` adds **Simulate payment** on each seat. It marks the entry paid locally and
lets the demo reach the winner without a funded buyer wallet. The UI labels simulated entries
and simulated releases; nothing pretends to be an on-chain transfer.

## Poker

`/poker` opens a table with a join code, the same way a room works. Both players pay
`POKER_BUY_IN_USD` through checkout; when both payments are `paid` each gets
`POKER_STARTING_CHIPS` chips and hand 1 is dealt. It is a freezeout: hands continue until one
player holds every chip, then that player gets the winning code for both buy-ins (the
`merchantNetUsd` of the two payments, like the arena pot).

- Heads-up order: the button posts the small blind and acts first before the flop; the big blind
  acts first after it. The button moves every hand.
- No-limit: a raise must be at least the last raise, an all-in for less is allowed, and a bet is
  capped at what the other stack can call. Any uncalled chips go back.
- An all-in that is called runs the board out. Ties split, the odd chip to the big blind.
- The deck is shuffled with `crypto.randomInt` and stays on the server. A player sees only their
  own hole cards; both hands are shown after a showdown.
- The action clock is enforced when anyone polls the table, so a player who leaves cannot stall
  the game.

## Mines and Plinko

Both play against the merchant. A player opens a session, picks a buy-in from
`HOUSE_BUY_INS_USD` and pays it through checkout; the paid amount becomes their balance. Rounds
take the bet from the balance and credit any win. **End session and cash out** turns the balance
into a winning code, claimed on the same `/claim` page.

- **Mines**: 25 tiles, 1–24 mines. A safe tile pays the fair odds less `HOUSE_EDGE_BPS`
  (3 mines, 2 tiles is 0.99 × 25/22 × 24/21 = 1.28×). A mine loses the bet. Mine positions stay on
  the server until the round ends.
- **Plinko**: 8, 12 or 16 rows; low, medium or high risk. Each paytable returns about 99%
  (`test/plinko.test.mjs` checks every one). The ball's path comes from the server; the page only
  animates it.
- **Provably fair**: each session commits to `sha256(serverSeed)` before the first round. Round
  `n` uses `HMAC-SHA256(serverSeed, "clientSeed:n:block")`. The server seed is revealed when the
  session ends.
- **Cap**: a balance never goes above `HOUSE_MAX_PAYOUT_USD`. A win past the cap is cut to it and
  the round is marked `capped`. Keep the cap below what the merchant wallet can cover.

## Money rules

- **Pot** = the sum of `merchantNetUsd` of the two paid payments, frozen at resolution. If the
  API omits it, the entry fee is used.
- **Deposit** = `POST /api/v1/payments` with the entry fee, a memo, `metadata`
  (`{arena, roomId, seat}`) and an idempotency key. The customer pays on `checkoutUrl`, which is
  the hosted checkout at `APP_BASE_URL` (`https://tokenpe-checkout.vercel.app` on staging).
- **Status** = polled through `GET /api/payments/{id}` (the buyer-facing read, which self-syncs
  from Dynamic every 3s). The merchant read alone does not sync.
- **Payout** = `POST /api/portal/withdrawals` with the merchant portal session and password —
  the same endpoint the merchant dashboard uses. The portal sets `ConnectedWallet`, which is the
  only way the API will send to an address that is not the merchant's saved payout address.
  The source/destination pair chooses the mode: `solana:usdc → 8453` is a Dynamic **flow**;
  same-chain custody → direct. The claim page shows the flow id and keeps polling until the
  withdrawal settles, even if it outlives the first request.
- **Destination** = the winner picks from `GET /api/payout-options`, which mirrors Tokenpe's
  `withdrawTokens` catalog. On this deployment that is USDC/USDT on Arbitrum, Base, Ethereum,
  Polygon and Solana. The claim stores the chosen chain/asset and the payout uses them; the
  address is validated per family (EVM `0x…`, Solana base58). A token the catalog does not list
  is rejected before the code is consumed.
- **Fees** are the merchant's: the request is grossed up to `pot + feeUsd + gasCostUsd`, and the
  quote is re-checked so `netUsd === pot`. The winner receives the full pot.
- **Balance** is checked against the quote's `available` before creating the withdrawal.
- **Idempotency** uses the claim id, so a console retry cannot pay twice.

## API

| Method + path | Purpose |
| --- | --- |
| `GET /` | Sample merchant Mines page |
| `POST /api/rooms` | Create a room (seat A) |
| `POST /api/join` | Join with a join code (seat B) |
| `POST /api/rooms/:id/deposit` | Create/reuse this seat's Tokenpe payment |
| `GET /api/rooms/:id?token=` | Poll the room (token reveals your private view) |
| `POST /api/rooms/:id/pick` | Submit a move; resolves when both are in |
| `POST /api/demo/pay` | Demo-only local funding |
| `POST /api/claims` | Redeem a code to a wallet address and token |
| `GET /api/payout-options` | The payout token catalog the API will accept |
| `GET /api/claims/:id` | Claim/payout status |
| `GET /api/config` | Public config and active payout mode |
| `GET /healthz` | Liveness and mode flags |
| `GET /console` | Merchant console (Basic auth) |
| `GET /api/console/summary` | Balance, deposits, rooms, claims |
| `POST /api/console/claims/:id/release` | Retry a payout |
| `POST /api/console/claims/:id/simulate` | Force a simulated release (demo only) |
| `POST /api/poker/tables` | Open a poker table (seat A) |
| `POST /api/poker/join` | Join a table with its join code (seat B) |
| `GET /api/poker/tables/:id?token=` | Poll the table; the token shows your cards and legal actions |
| `POST /api/poker/tables/:id/deposit` | Create/reuse this seat's buy-in payment |
| `POST /api/poker/tables/:id/demo-pay` | Demo-only local funding |
| `POST /api/poker/tables/:id/act` | `{action: fold\|check\|call\|raise\|allin, amount}`; `amount` is the raise-to total |
| `POST /api/{mines,plinko}/sessions` | Open a session `{name, buyInUsd, clientSeed?}` |
| `GET /api/{mines,plinko}/sessions/:id` | Session, balance, history and fairness (token required) |
| `POST /api/{mines,plinko}/sessions/:id/deposit` | Create/reuse the buy-in payment |
| `POST /api/{mines,plinko}/sessions/:id/demo-pay` | Demo-only local funding |
| `POST /api/{mines,plinko}/sessions/:id/cashout` | End the session; a positive balance becomes a winning code |
| `POST /api/mines/sessions/:id/start` | `{betUsd, mines}` |
| `POST /api/mines/sessions/:id/reveal` | `{tile}` (0–24) |
| `POST /api/mines/sessions/:id/collect` | Cash out the current round |
| `POST /api/plinko/sessions/:id/drop` | `{betUsd, rows, risk}` |
| `GET /api/plinko/paytable` | Multipliers in hundredths |

Player identity is a random token held in `localStorage`; the room view never leaks the other
player's pick or the winner's code. Claim attempts are rate-limited per IP.

## Tests

```sh
npm test
```

81 tests, no network: pick resolution, pot math, code normalization/one-time hashes, fee gross-up,
portal-session caching, config mode selection, state persistence across a restart, and an
end-to-end flow against a fake Tokenpe API (real deposits → win → claim → portal payout, plus
simulated and API-key modes). The games add hand ranking and heads-up betting rules
(`test/poker.test.mjs`), Mines and Plinko odds, caps and determinism (`test/mines.test.mjs`,
`test/plinko.test.mjs`), and checkout → play → claim flows for all three
(`test/games-flow.test.mjs`).

## Known limits

- **This deployment is mainnet.** `api.staging.tokenpe.com` reports Base/Ethereum/Arbitrum/Solana
  mainnet, the key is `tk_live_`, and the merchant wallet is
  `0x1EbF3e5887Ac1d627498860a6AE86B99689AFA3D`. Use **Simulate payment** and **Simulate release**
  to rehearse; a real deposit is real money.
- **Mainnet deposits settle as Solana USDC.** The merchant's balance sits in
  `468PSbAWy7s2ma8bdA3fquh5yxvV8TReEGpM5qaVd3CU` on Solana, so the payout source is
  `solana:usdc`, not `base:usdc`. Paying an EVM winner is a cross-chain Dynamic flow
  (`destChainId=8453`); the quote reports `feeUsd: 0.00` and `gasCostUsd: 0.00`.
- **The payout spends the merchant balance.** Each seat deposits `$2.00`, so the pot is `$4.00`.
  A real claim fails until that balance is actually there.
- **Only the tokens in the payout catalog can be paid.** The deployed catalog's `destinations`
  (native-coin flows) is empty, so ETH/SOL/BTC payouts are not offered. Adding a chain or token
  requires Tokenpe's payout catalog to expose it first; the arena never offers a quote the API
  would reject.
- **A real deposit needs a funded buyer** on a supported mainnet rail.
- **Dynamic's webhook target is still the old Vercel app**, so confirmation is poll-driven; the
  arena's 3s poll is the status channel. No webhook receiver is needed for this demo.
- `tk_test_` only works against a testnet deployment; it is not interchangeable with `tk_live_`
  here.
- The console's Basic auth is a demo gate, not production security. Portal credentials can move
  arbitrary funds; keep them in `.env`, and never log them.
- The withdrawal must fall under the merchant's approval threshold (platform default `$10,000`),
  or it lands in `pending_approval` and waits for an admin.

### Before a real demo

1. Confirm the merchant's Solana USDC balance with `GET /api/v1/balance` — `2.00` is one pot.
2. Confirm the merchant has tax `0` and platform fee `0`, and that the portal password works.
3. Put `TOKENPE_PORTAL_EMAIL` / `TOKENPE_PORTAL_PASSWORD` in `.env` so `auto` resolves to
   `portal`, or set `PAYOUT_MODE=portal` explicitly.
4. `curl localhost:4400/healthz` and `/api/config` — confirm `keyConfigured`, `payoutMode=portal`,
   `payout.asset=solana:usdc` and `payout.chainId=8453`.
5. Rehearse with simulated payments, then run one claim with a real payout.

### Hand-off to the full merchant dashboard

The built-in console is a stand-in. To move payout approval into the real dashboard, keep the
claim record and emit a signed `payout.requested` callback (HMAC over the claim, same scheme as
Tokenpe's outbound webhooks) instead of releasing inline. The claim code and pot stay in this
app; the money path moves with the dashboard.
