const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });
  await p.route(/raw\.githubusercontent|geckoterminal|jup\.ag|dexscreener/, r => r.abort());
  await p.goto('http://localhost:8811/'); await p.waitForTimeout(1500);
  await p.addStyleTag({ content: `
    nav,.plate .ca,.ca-m,.meters{display:none!important}
    .plate .end .btn{background:none!important;box-shadow:none!important;border:1px solid #3a3c41;color:#f1eee8!important;font-family:"Martian",monospace;font-stretch:87.5%;font-weight:400;font-size:15px;pointer-events:none}
    .ctas .btn.line{display:none}
    .ctas .btn.go{font-family:"Martian",monospace;font-stretch:87.5%;font-weight:500;font-size:20px;padding:0 30px;height:58px}
    .hero{padding-top:46px;padding-bottom:26px}
    .status{margin-bottom:30px}
    .sub{margin-top:30px}
    .ctas{margin-top:34px}
  ` });
  await p.evaluate(() => {
    document.querySelector('.plate .end .btn').textContent = '$HASHRATE';
    document.querySelector('.ctas .btn.go').textContent = 'hashraterig.com';
    document.querySelector('.status').lastChild.textContent = 'Live on pump.fun, paired with WBTC';
  });
  await p.waitForTimeout(300);
  await p.screenshot({ path: '/home/claude/hashrate/brand/launch.png', clip: { x: 0, y: 0, width: 1600, height: 900 } });
  console.log('ok'); await b.close();
})();
