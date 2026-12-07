// HASHRATE rig: claims $HASHRATE creator fees (paid in WBTC) and buys every
// WBTC-paired pump.fun coin that bonds and passes the rule, straight in its
// own WBTC pool on PumpSwap. One buy, one block. State lives in rig.json.
//
// Shared by rig.cjs (live) and selftest.cjs (simulation only).

const fs = require("node:fs");
const path = require("node:path");
const { Connection, Keypair, PublicKey, VersionedTransaction, TransactionMessage, ComputeBudgetProgram } = require("@solana/web3.js");
const { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } = require("@solana/spl-token");
const bs58 = require("bs58").default || require("bs58");
const { OnlinePumpSdk, PUMP_SDK, canonicalPumpPoolPdaWithQuote } = require("@pump-fun/pump-sdk");
const { PUMP_AMM_SDK } = require("@pump-fun/pump-swap-sdk");

const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
const WBTC = new PublicKey("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh");
const RULE = CONFIG.rule;
const JUP = "https://lite-api.jup.ag";
const RPC = process.env.RPC_URL || "https://solana-rpc.publicnode.com";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, opts = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { accept: "application/json", ...(opts.headers || {}) } });
      if (r.status === 429) { await sleep(2500 * (i + 1)); continue }
      if (!r.ok) throw new Error(`${r.status} ${url.slice(0, 80)}`);
      return await r.json();
    } catch (e) { if (i === tries - 1) throw e; await sleep(1200) }
  }
}


/* ---------- 1. scan every WBTC bond ---------- */
async function scanBonds() {
  const pools = [];
  for (let p = 1; p <= 5; p++) {
    const j = await getJSON(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${WBTC.toBase58()}/pools?page=${p}&sort=h24_volume_usd_desc`);
    if (!j.data?.length) break;
    for (const d of j.data) {
      const a = d.attributes, dex = d.relationships.dex.data.id;
      const base = d.relationships.base_token.data.id.replace("solana_", ""), quote = d.relationships.quote_token.data.id.replace("solana_", "");
      if (dex === "pumpswap" && quote === WBTC.toBase58()) pools.push({ pool: a.address, base, liq: +a.reserve_in_usd || 0, created: a.pool_created_at });
    }
    await sleep(2200); // GeckoTerminal free tier: 30 calls a minute
  }
  const recent = pools.filter(p => Date.now() - new Date(p.created).getTime() < 74 * 3600e3);
  if (!recent.length) return { coins: [], btcUsd: null };
  const toks = await getJSON(`${JUP}/tokens/v2/search?query=${recent.map(p => p.base).join(",")}`);
  const by = Object.fromEntries(toks.map(t => [t.id, t]));
  const w = await getJSON(`${JUP}/tokens/v2/search?query=${WBTC.toBase58()}`).catch(() => null);
  const coins = recent.map(p => {
    const t = by[p.base];
    if (!t || t.graduatedPool !== p.pool || !t.graduatedAt) return null; // only canonical pump.fun graduations
    const hAgo = (Date.now() - new Date(t.graduatedAt).getTime()) / 3600e3;
    return { sym: t.symbol, ca: t.id, pool: p.pool, decimals: t.decimals ?? 6, gradAt: t.graduatedAt, hAgo: +hAgo.toFixed(2), org: +(t.organicScore ?? 0).toFixed(1), liq: Math.round(p.liq || t.liquidity || 0), mcap: Math.round(t.mcap || 0) };
  }).filter(c => c && c.hAgo <= 72);
  return { coins, btcUsd: w?.[0]?.usdPrice || null };
}
const passes = c => c.hAgo <= RULE.maxAgeH && c.org >= RULE.minOrg && c.liq >= RULE.minLiqUsd && c.mcap >= RULE.minMcapUsd;

/* ---------- 2. claim creator fees in WBTC ---------- */
async function wbtcBalance(conn, owner) {
  const ata = getAssociatedTokenAddressSync(WBTC, owner, true, TOKEN_PROGRAM_ID);
  try { const b = await conn.getTokenAccountBalance(ata, "confirmed"); return BigInt(b.value.amount) } catch (e) { return 0n }
}

async function claimIxs(conn, online, rig, mint) {
  const ixs = [];
  const bc = await online.fetchBondingCurve(mint);
  if (!bc.quoteMint.equals(WBTC)) throw new Error("mint is not paired with WBTC");
  // fees left on the curve by v3 trades
  ixs.push(await PUMP_SDK.sweepCreatorFeeInstruction({ payer: rig, mint, creator: bc.creator, quoteMint: WBTC, quoteTokenProgram: TOKEN_PROGRAM_ID }));
  if (bc.complete) {
    // fees left in the canonical PumpSwap pool by v2 trades
    const poolKey = canonicalPumpPoolPdaWithQuote(mint, WBTC);
    const info = await conn.getAccountInfo(poolKey);
    if (info) {
      const pool = PUMP_AMM_SDK.decodePool(info);
      ixs.push(await PUMP_SDK.sweepPoolCreatorFeeInstruction({ payer: rig, mint, coinCreator: pool.coinCreator, quoteMint: WBTC, quoteTokenProgram: TOKEN_PROGRAM_ID }));
    }
  }
  ixs.push(...await online.collectCoinCreatorFeeV2Instructions(rig, WBTC, TOKEN_PROGRAM_ID, rig));
  return ixs;
}

async function sendIxs(conn, kp, ixs, cu = 400000) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50000 }), ...ixs] }).compileToV0Message();
  const tx = new VersionedTransaction(msg); tx.sign([kp]);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error("tx failed " + JSON.stringify(res.value.err) + " " + sig);
  return sig;
}

/* ---------- 3. buy in the coin's own WBTC pool ---------- */
async function directQuote(coin, amountSats) {
  const q = await getJSON(`${JUP}/swap/v1/quote?inputMint=${WBTC.toBase58()}&outputMint=${coin.ca}&amount=${amountSats}&slippageBps=${CONFIG.slippageBps}&onlyDirectRoutes=true`);
  const hops = q.routePlan || [];
  // the whole point: one hop, through this coin's canonical WBTC pool on PumpSwap
  if (hops.length !== 1 || hops[0].swapInfo.ammKey !== coin.pool) throw new Error(`no direct route through ${coin.pool}`);
  return q;
}

async function buy(conn, kp, q) {
  const s = await getJSON(`${JUP}/swap/v1/swap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: kp.publicKey.toBase58(), wrapAndUnwrapSol: false, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 300000, priorityLevel: "high" } } }) });
  const tx = VersionedTransaction.deserialize(Buffer.from(s.swapTransaction, "base64"));
  tx.sign([kp]);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  const bh = await conn.getLatestBlockhash("confirmed");
  const res = await conn.confirmTransaction({ signature: sig, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: s.lastValidBlockHeight || bh.lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error("swap failed " + JSON.stringify(res.value.err) + " " + sig);
  return sig;
}


module.exports = { CONFIG, WBTC, RULE, JUP, RPC, log, sleep, getJSON, scanBonds, passes, wbtcBalance, claimIxs, sendIxs, directQuote, buy };
