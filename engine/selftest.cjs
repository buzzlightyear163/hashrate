// Self-test: simulates the rig's two moves against mainnet without signing or
// sending anything. (1) the creator-fee claim, built for a real WBTC coin's
// creator (Blip), and (2) a direct WBTC buy through a real coin's WBTC pool.
// Writes the result to the path given as argv[2].

const fs = require("node:fs");
const { Connection, PublicKey, VersionedTransaction, TransactionMessage, ComputeBudgetProgram } = require("@solana/web3.js");
const { TOKEN_PROGRAM_ID } = require("@solana/spl-token");
const { OnlinePumpSdk } = require("@pump-fun/pump-sdk");
const { WBTC, JUP, RPC, getJSON, claimIxs, directQuote, scanBonds, passes } = require("./lib.cjs");

const OUT = process.argv[2] || "selftest.json";
const BLIP = { mint: "2V1VcRwbu9qpdfApnZ8iMwX8dTjZJK8eRy55jR5Upump", creator: "431SsmebtbeM7ProVpNxBZotY2rvkppCin2sNZ13vEkM" };

async function simulate(conn, payer, ixs) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }), ...ixs] }).compileToV0Message();
  const r = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true });
  return r.value;
}

(async () => {
  const conn = new Connection(RPC, "confirmed");
  const online = new OnlinePumpSdk(conn);
  const out = { at: new Date().toISOString(), rpc: RPC.replace(/api-key=.*/, "api-key=…") };

  // 1. claim, exactly as the rig builds it, for Blip's creator
  try {
    const creator = new PublicKey(BLIP.creator);
    const ixs = await claimIxs(conn, online, creator, new PublicKey(BLIP.mint));
    const sim = await simulate(conn, creator, ixs);
    out.claim = { ok: !sim.err, err: sim.err, ixCount: ixs.length, units: sim.unitsConsumed, logs: (sim.logs || []).filter(l => /Instruction:|failed|error/i.test(l)).slice(0, 20) };
  } catch (e) { out.claim = { ok: false, error: e.message } }

  // 2. a direct WBTC buy through a real WBTC pool, for a wallet that holds WBTC
  try {
    const { coins } = await scanBonds();
    const target = coins.filter(passes).sort((a, b) => b.liq - a.liq)[0] || coins.sort((a, b) => b.liq - a.liq)[0];
    const amount = 10000;
    const largest = await conn.getTokenLargestAccounts(WBTC, "confirmed");
    let user = null;
    for (const a of largest.value.slice(0, 20)) {
      const info = await conn.getParsedAccountInfo(a.address);
      const owner = info.value?.data?.parsed?.info?.owner; if (!owner) continue;
      const pk = new PublicKey(owner);
      if (!PublicKey.isOnCurve(pk.toBytes())) continue; // a real wallet, not a pool PDA
      const lamports = await conn.getBalance(pk);
      if (lamports > 5e7 && +a.amount > amount) { user = pk; break }
    }
    if (!user) throw new Error("no WBTC wallet found to simulate with");
    const q = await directQuote(target, amount);
    const s = await getJSON(`${JUP}/swap/v1/swap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: user.toBase58(), wrapAndUnwrapSol: false, dynamicComputeUnitLimit: true }) });
    const tx = VersionedTransaction.deserialize(Buffer.from(s.swapTransaction, "base64"));
    const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
    out.buy = { ok: !sim.value.err, err: sim.value.err, coin: target.sym, pool: target.pool, route: q.routePlan.map(h => h.swapInfo.label + " " + h.swapInfo.ammKey), inSats: q.inAmount, out: q.outAmount, impact: q.priceImpactPct, units: sim.value.unitsConsumed, logs: (sim.value.logs || []).filter(l => /Instruction:|failed|error/i.test(l)).slice(0, 20) };
  } catch (e) { out.buy = { ok: false, error: e.message } }

  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
})();
