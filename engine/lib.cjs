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

async function getJSON(url, opts = {}, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { accept: "application/json", ...(opts.headers || {}) } });
      if (r.status === 429) { last = new Error("429 " + url.slice(0, 70)); await sleep(4000 * (i + 1)); continue }
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`);
      return await r.json();
    } catch (e) { last = e; await sleep(1500) }
  }
  throw last || new Error("fetch failed " + url.slice(0, 70));
}

/* ---------- 1. scan every WBTC bond ---------- */
// Two independent sources, merged: GeckoTerminal's WBTC pools, and Jupiter's
// top lists checked against DexScreener. Either one alone is enough to run.
async function poolsFromGecko() {
  const pools = [];
  for (let p = 1; p <= 5; p++) {
    let j; try { j = await getJSON(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${WBTC.toBase58()}/pools?page=${p}&sort=h24_volume_usd_desc`, {}, 3) } catch (e) { log("geckoterminal:", e.message.slice(0, 80)); break }
    if (!j?.data?.length) break;
    for (const d of j.data) {
      const a = d.attributes, dex = d.relationships.dex.data.id;
      const base = d.relationships.base_token.data.id.replace("solana_", ""), quote = d.relationships.quote_token.data.id.replace("solana_", "");
      if (dex === "pumpswap" && quote === WBTC.toBase58()) pools.push({ pool: a.address, base, liq: +a.reserve_in_usd || 0, created: a.pool_created_at });
    }
    await sleep(2200);
  }
  return pools;
}
async function poolsFromJupiter() {
  const lists = ["toptrending/1h", "toptrending/6h", "toptrending/24h", "toporganicscore/1h", "toporganicscore/6h", "toporganicscore/24h", "toptraded/6h", "toptraded/24h"];
  const seen = {};
  for (const l of lists) { try { for (const t of await getJSON(`${JUP}/tokens/v2/${l}?limit=100`, {}, 2)) seen[t.id] = t } catch (e) { } }
  const grads = Object.values(seen).filter(t => t.graduatedPool && t.graduatedAt && Date.now() - new Date(t.graduatedAt).getTime() < 74 * 3600e3);
  const pools = [];
  for (let i = 0; i < grads.length; i += 30) {
    let pairs = []; try { pairs = await getJSON(`https://api.dexscreener.com/tokens/v1/solana/${grads.slice(i, i + 30).map(t => t.id).join(",")}`, {}, 2) } catch (e) { }
    for (const p of pairs) {
      const t = seen[p.baseToken?.address];
      if (t && p.dexId === "pumpswap" && p.pairAddress === t.graduatedPool && p.quoteToken?.address === WBTC.toBase58()) pools.push({ pool: p.pairAddress, base: t.id, liq: p.liquidity?.usd || 0, created: t.graduatedAt });
    }
  }
  return pools;
}
async function scanBonds() {
  const [g, j] = await Promise.all([poolsFromGecko().catch(() => []), poolsFromJupiter().catch(() => [])]);
  const byBase = {};
  for (const p of [...j, ...g]) byBase[p.base] = { ...byBase[p.base], ...p }; // GeckoTerminal wins on liquidity when both have it
  const recent = Object.values(byBase).filter(p => Date.now() - new Date(p.created).getTime() < 74 * 3600e3);
  const sources = { gecko: g.length, jupiter: j.length };
  if (!recent.length) return { coins: [], btcUsd: null, sources };
  const toks = [];
  for (let i = 0; i < recent.length; i += 90) toks.push(...await getJSON(`${JUP}/tokens/v2/search?query=${recent.slice(i, i + 90).map(p => p.base).join(",")}`));
  const by = Object.fromEntries(toks.map(t => [t.id, t]));
  const w = await getJSON(`${JUP}/tokens/v2/search?query=${WBTC.toBase58()}`).catch(() => null);
  const coins = recent.map(p => {
    const t = by[p.base];
    if (!t || t.launchpad !== "pump.fun" || t.graduatedPool !== p.pool || !t.graduatedAt) return null; // only canonical pump.fun graduations
    const hAgo = (Date.now() - new Date(t.graduatedAt).getTime()) / 3600e3;
    return { sym: t.symbol, ca: t.id, pool: p.pool, decimals: t.decimals ?? 6, gradAt: t.graduatedAt, hAgo: +hAgo.toFixed(2), org: +(t.organicScore ?? 0).toFixed(1), liq: Math.round(p.liq || t.liquidity || 0), mcap: Math.round(t.mcap || 0) };
  }).filter(c => c && c.hAgo <= 72);
  return { coins, btcUsd: w?.[0]?.usdPrice || null, sources };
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
  if (hops.length !== 1 || hops[0].swapInfo.ammKey !== coin.pool || !/pump/i.test(hops[0].swapInfo.label || "")) throw new Error(`no direct PumpSwap route through ${coin.pool}`);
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
