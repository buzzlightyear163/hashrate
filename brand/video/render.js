// vrender.js <html> <outdir> : one encoded file per scene, then concat
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
(async () => {
  const [,, file, out] = process.argv; const FPS = 30;
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await p.goto('file://' + file); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
  const scenes = await p.evaluate(() => window.SCENES);
  const list = [];
  for (const [name, [a, bnd]] of Object.entries(scenes)) {
    const n = Math.round((bnd - a) * FPS), tmp = `${out}/scene-${name}.tmp.mp4`, fin = `${out}/scene-${name}.mp4`;
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', String(FPS), tmp]);
    for (let i = 0; i < n; i++) {
      await p.evaluate(t => seek(t), a + i / FPS);
      const buf = await p.screenshot({ type: 'jpeg', quality: 92 });
      if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
    }
    ff.stdin.end();
    const code = await new Promise(r => ff.on('close', r));
    if (code !== 0) throw new Error('ffmpeg failed on ' + name);
    fs.renameSync(tmp, fin); list.push(`file '${fin}'`); console.log('scene', name, n, 'frames');
  }
  await b.close();
  fs.writeFileSync(`${out}/list.txt`, list.join('\n'));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', `${out}/list.txt`, '-c', 'copy', '-movflags', '+faststart', `${out}/hashrate-launch.tmp.mp4`]);
  fs.renameSync(`${out}/hashrate-launch.tmp.mp4`, `${out}/hashrate-launch.mp4`);
  console.log('done');
})().catch(e => { console.error(e); process.exit(1) });
