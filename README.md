# Hold-em Conspiracy

A 5-seat No-Limit Texas Hold'em heist simulator where **you and a friend** share a **\$10,000** bankroll and wear custom **Heads-Up AR Glasses** that reveal each other's hole cards in real time. Use that one illicit advantage to beat three obnoxious ultra-wealthy opponents per table and climb from suburban country clubs to billionaire inner sanctums until you win **\$1,000,000** to redistribute to the poor (you and your friends).

## Features

- **5-Seat Dual-Conspirator No-Limit Hold'em**: Strictly 5-max tables (Seats 1 & 3 = You + Partner vs 3 randomly seated rich opponents) with exact 7-card hand evaluation, side pots, uncalled refunds, short all-in non-reopen rules, and automatic **1st & 2nd Conspiracy Sweeps** once all rich opponents are eliminated.
- **Heads-Up AR Glasses Display**: Always shows your partner's live hole cards across the felt inside an AR reticle, plus a real-time **Shared AR Intel Strip** summarizing both hands and your combined table stack.
- **\$10,000 → \$1,000,000 Progression Across 4 Formats & 5 Wealth Tiers**:
  - **Private Cash Games** (\$5/\$10 Country Club up to \$500/\$1,000 Inner Sanctum)
  - **5-Seat Private SNGs** (Top-2 payout; knock out all 3 rich seats to sweep 100% of the pool)
  - **Rich-Target Bounty Knockouts** (50% main prize pool + 50% instant cash bounty on every rich elimination)
  - **Multi-Table Rich Galas (MTTs)** (15–35 players across 5-max tables up to the \$2.5M Sovereign Island Main Event)
- **Solo & Online Co-op Play**:
  - **Solo**: Control both seats yourself with unmistakable active-seat highlighting.
  - **Co-op**: Create a 6-character room with a shareable invite link (`?room=CODE`) powered by a free-tier **Cloudflare Worker + SQLite Durable Object** (`worker/`), each seeing themselves at bottom-center while coordinating over your own voice chat.
- **50 Procedurally-Traited Rich Opponents**: Generated through a 3-stage pipeline (randomized traits → aligned satirical bios → 50 bespoke painterly portrait avatars in `assets/opponents/`).
- **Shared LLM Opponent Banter & AR AI Coach**: One LLM configuration powers both rich opponent table talk and the live **AI Conspiracy Coach** tab in the table drawer. Supports any **OpenAI-compatible API** (optional API key — OpenAI, Ollama, LM Studio, LAN) or **OpenRouter** (API key required) directly from the browser with live streaming. The AI Coach is tailored for Hold-em Conspiracy (4-card AR dead outs & blockers, shared bankroll, conspirators-only rake/survival awareness, 1st & 2nd Sweep ICM, and Bounty KO coverage) and includes an instant deterministic **Offline Coach** fallback when LLM is disabled.
- **Anytime JSON Import / Export**: Export your full campaign and live mid-hand table state at any time (LLM API keys are stored separately and never exported).

## Quick Start (Local)

```bash
npm start
```

Open [http://127.0.0.1:4174](http://127.0.0.1:4174).

## Running Tests

```bash
npm test
```

## Table Controls

- **`F`** — Fold
- **`C`** — Check / Call
- **`R`** — Bet / Raise
- **`A`** — All-In
- **`Space`** — Deal next hand
- Click any rich opponent's seat plate to inspect their **Target Dossier** (bio, traits, net worth, live HUD).

## Deploying Multiplayer Worker (Cloudflare Free Plan)

```bash
cd worker
npm install
npm run deploy
```

Update `DEFAULT_COOP_WORKER_URL` in [src/net/coopClient.js](./src/net/coopClient.js) (or enter your Worker URL in the HQ Co-op Server Settings).
