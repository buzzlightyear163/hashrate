# HASHRATE ($HASHRATE)

**Mines every Bitcoin coin that bonds.**

$HASHRATE är parad mot WBTC på pump.fun, så alla creator fees kommer i WBTC. Riggen claimar dem och köper varje WBTC-parad coin som bondar och klarar regeln, direkt i coinets egen WBTC-pool på PumpSwap. Ett köp = ett block.

- Sajt: `site/` (statisk, deployas av Vercel). Källa: `src/index.src.html`, bygg med `python3 build.py`.
- Motor: `engine/` (körs av GitHub Actions var 5:e minut, `.github/workflows/rig.yml`).
- Data: grenen `data` innehåller `rig.json` (block, fees, kandidater) och `selftest.json`.

CA: `4ac5LwFSdnhQQ1aU7VPB1vNp3UjZhWnPPbZTRxQHpump`  
Rigg-plånbok: `GeCEtpJFQ97pkHtCAkjZQTNxDZvqxQjxmTxSez6H6GKd`

## Regeln
Parad mot WBTC · bondad senaste 24 h · organic score ≥ 55 · likviditet > $10k · mcap > $50k · aldrig köpt förut.
WBTC delas lika mellan alla coins som klarar regeln när riggen kör. Ett block är max 2 % av poolens likviditet och max 3 % price impact.

## Launch, steg för steg
1. Skapa en **ny plånbok** som bara är riggen. Lägg ~0,05 SOL i den (för avgifter).
2. Launcha på pump.fun **från den plånboken**: Custom Pair = **WBTC**, creator fee **1 %** (max), **Holder Rewards av**.
3. Skicka CA och riggens publika adress till Claude. De läggs in i `engine/config.json` och i `CONFIG` i `src/index.src.html`.
4. Lägg riggens privata nyckel som GitHub-secret **RIG_KEY**: repo → Settings → Secrets and variables → Actions → New repository secret. Klistra aldrig in nyckeln i en chatt.
5. Valfritt: en Helius-RPC som secret **RPC_URL** (stabilare än gratis-RPC).

Utan RIG_KEY skannar motorn bara (sajten visar kandidaterna live), den köper ingenting.
