// HASHRATE rig: claims $HASHRATE creator fees (paid in WBTC) and buys every
// WBTC-paired pump.fun coin that bonds and passes the rule, straight in its
// own WBTC pool on PumpSwap. One buy, one block. State lives in rig.json.
//
// Run: node engine/rig.cjs <path-to-rig.json>
// Env: RIG_KEY (secret, base58 or JSON array), RPC_URL (optional), DRY_RUN=1 (scan only)

const fs = require("node:fs");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const bs58 = require("bs58").default || require("bs58");
const { OnlinePumpSdk } = require("@pump-fun/pump-sdk");
const { CONFIG, RULE, RPC, log, sleep, scanBonds, passes, wbtcBalance, claimIxs, sendIxs, directQuote, buy } = require("./lib.cjs");

const STATE_PATH = process.argv[2] || "rig.json";
const DRY = process.env.DRY_RUN === "1";

function loadState() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) } catch (e) { }
  return { version: 1, feesInSats: 0, claims: [], blocks: [], candidates: [], ...s };
}

/* ---------- run ---------- */
(async () => {
  const state = loadState();
  const run = { at: new Date().toISOString(), notes: [] };

  const { coins, btcUsd, sources } = await scanBonds();
  if (btcUsd) state.btcUsd = btcUsd;
  run.sources = sources;
  state.candidates = coins;
  state.rule = RULE;
  state.mint = CONFIG.mint || null;
  state.rig = CONFIG.rig || null;
  const mined = new Set(state.blocks.map(b => b.ca));
  const eligible = coins.filter(c => passes(c) && !mined.has(c.ca)).sort((a, b) => a.hAgo - b.hAgo);
  log(`${coins.length} WBTC bonds in 72 h, ${eligible.length} eligible: ${eligible.map(c => c.sym).join(", ")}`);

  const key = process.env.RIG_KEY;
  if (DRY || !key || !CONFIG.mint || !CONFIG.rig) {
    run.notes.push(DRY ? "dry run" : "scan only: rig key or mint not set yet");
  } else {
    const kp = Keypair.fromSecretKey(key.trim().startsWith("[") ? Uint8Array.from(JSON.parse(key)) : bs58.decode(key.trim()));
    if (kp.publicKey.toBase58() !== CONFIG.rig) throw new Error("RIG_KEY does not match config.rig");
    const conn = new Connection(RPC, "confirmed");
    const online = new OnlinePumpSdk(conn);
    const mint = new PublicKey(CONFIG.mint);

    // claim
    try {
      const before = await wbtcBalance(conn, kp.publicKey);
      const sig = await sendIxs(conn, kp, await claimIxs(conn, online, kp.publicKey, mint));
      const after = await wbtcBalance(conn, kp.publicKey);
      const got = Number(after - before);
      if (got > 0) { state.feesInSats += got; state.claims.push({ sats: got, tx: sig, at: new Date().toISOString() }); state.claims = state.claims.slice(-200) }
      log(`claimed ${got} sats`, sig);
    } catch (e) { run.notes.push("claim: " + e.message.slice(0, 160)); log("claim failed", e.message) }

    // buy: split what the rig holds evenly across eligible coins
    const bal = Number(await wbtcBalance(conn, kp.publicKey));
    const minBlock = CONFIG.minBlockSats;
    const n = Math.min(eligible.length, Math.floor(bal / minBlock), CONFIG.maxBlocksPerRun);
    if (n > 0) {
      const share = Math.floor(bal / n);
      for (const coin of eligible.slice(0, n)) {
        try {
          // never more than a set slice of the pool, so one block cannot wreck a thin chart
          const liqSats = coin.liq / (state.btcUsd || 1) * 1e8;
          const size = Math.max(minBlock, Math.min(share, Math.floor(liqSats * CONFIG.maxPoolShare)));
          if (coin.liq < RULE.minLiqUsd) { run.notes.push(`${coin.sym}: liquidity under floor`); continue }
          const q = await directQuote(coin, size);
          if (+q.priceImpactPct > CONFIG.maxImpact) { run.notes.push(`${coin.sym}: impact ${(+q.priceImpactPct * 100).toFixed(2)}%`); continue }
          const sig = await buy(conn, kp, q);
          const block = { n: state.blocks.length + 1, sym: coin.sym, ca: coin.ca, pool: coin.pool, sats: +q.inAmount, tokens: +q.outAmount / 10 ** (coin.decimals ?? 6), tx: sig, at: new Date().toISOString() };
          state.blocks.push(block);
          log(`block ${block.n}: ${coin.sym} for ${block.sats} sats`, sig);
          await sleep(1500);
        } catch (e) { run.notes.push(`${coin.sym}: ${e.message.slice(0, 160)}`); log("buy failed", coin.sym, e.message) }
      }
    } else if (eligible.length) run.notes.push(`waiting: ${bal} sats, need ${minBlock} per block`);
    state.wbtcSats = Number(await wbtcBalance(conn, kp.publicKey));
  }

  state.updated = new Date().toISOString();
  state.lastRun = run;
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 1));
  log("state written", STATE_PATH, run.notes.join(" | "));
})().catch(e => { console.error(e); process.exit(1) });
