// MourningStar Command API supervisor: redis shim + sidecar + seed loop.
// Secrets live in km-secrets.json next to this file (generated on host, never in repo).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const secretsPath = path.join(root, 'km-secrets.json');
let secrets;
try { secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8')); }
catch {
  const { randomBytes } = await import('node:crypto');
  secrets = {
    REDIS_TOKEN: randomBytes(32).toString('hex'),
    LOCAL_API_TOKEN: randomBytes(32).toString('hex'),
    WM_SESSION_SECRET: randomBytes(32).toString('hex'),
    RELAY_SHARED_SECRET: randomBytes(32).toString('hex'),
    INCIDENTS_CURSOR_SECRET: randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2));
  console.log('[km] generated km-secrets.json');
}
const env = {
  ...process.env,
  ...secrets,
  UPSTASH_REDIS_REST_URL: 'http://127.0.0.1:8079',
  UPSTASH_REDIS_REST_TOKEN: secrets.REDIS_TOKEN,
  LOCAL_API_MODE: 'docker',
  LOCAL_API_PORT: '8781',
  LOCAL_API_CLOUD_FALLBACK: 'false',
  LOCAL_API_RESOURCE_DIR: root,
  WORLDMONITOR_SELFHOST_RELAY: 'off',
  RELAY_NOTIFICATIONS_ENABLED: 'false',
  KM_REDIS_SNAPSHOT: path.join(root, 'redis-snapshot.json'),
};
const log = (name, stream) => stream.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
function run(name, args, restart = true) {
  const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true });
  log(name, child.stdout); log(name, child.stderr);
  child.on('exit', (code) => {
    console.log(`[km] ${name} exited ${code}`);
    if (restart) setTimeout(() => run(name, args, restart), 3000);
  });
  return child;
}
run('redis', ['redis-shim.mjs']);
await new Promise((r) => setTimeout(r, 1500));
run('api', ['local-api-server.mjs']);

// Seed loop: core keyless seeders, sequential, every 30 minutes.
const SEEDERS = [
  'earthquakes', 'natural-events', 'weather-alerts', 'crypto-quotes',
  'stablecoin-markets', 'prediction-markets', 'cyber-threats',
  'submarine-cables', 'fear-greed', 'fx-rates', 'market-quotes',
  'commodity-quotes', 'climate-anomalies', 'climate-disasters',
  'unrest-events', 'military-flights', 'gdelt-intel', 'bis-data',
  'spending', 'energy-prices', 'satellites', 'news-insights',
].filter((s) => fs.existsSync(path.join(root, 'scripts', `seed-${s}.mjs`)));
async function seedPass() {
  for (const s of SEEDERS) {
    const started = Date.now();
    await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join('scripts', `seed-${s}.mjs`)], { cwd: root, env, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      const timer = setTimeout(() => { child.kill(); }, 240_000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        const last = out.trim().split('\n').filter((l) => !l.includes('redis-bytes')).slice(-1)[0] || '';
        console.log(`[seed] ${s} rc=${code} ${Math.round((Date.now() - started) / 1000)}s ${last.slice(0, 140)}`);
        resolve();
      });
    });
  }
  console.log('[seed] pass complete');
}
await new Promise((r) => setTimeout(r, 5000));
seedPass().catch((e) => console.error('[seed]', e));
setInterval(() => seedPass().catch((e) => console.error('[seed]', e)), 30 * 60 * 1000);
