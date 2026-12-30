/**
 * Compute Wins Verification & Benchmark Script
 * ============================================
 * Verifies all low-risk compute optimizations introduced in:
 * - backend/docker/base/Dockerfile
 * - backend/docker/lambdas/{start,status,list-scraper,worker}/Dockerfile
 * - backend/.dockerignore
 * - backend/vitest.config.js
 *
 * Usage:
 *   cd backend; node tests/manual/verify_compute_wins.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendDir = path.resolve(__dirname, '../..');

let failures = 0;

function check(label, condition, detail = '') {
  if (condition) {
    console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures++;
    console.error(`[FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

/**
 * Recursively traces all static, dynamic, and side-effect bare package imports
 * reachable from a Lambda handler entry point.
 */
function traceRuntimeImports(entryRel) {
  const visited = new Set();
  const pkgs = new Set();

  function walk(filePath) {
    if (visited.has(filePath) || !fs.existsSync(filePath)) return;
    visited.add(filePath);
    const src = fs.readFileSync(filePath, 'utf8');
    // Match: from 'x', import('x'), bare side-effect import 'x', require('x')
    const re =
      /(?:from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\))/gm;
    let m;
    while ((m = re.exec(src))) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (!spec) continue;
      if (spec.startsWith('.')) {
        let target = path.resolve(path.dirname(filePath), spec);
        if (!target.endsWith('.js') && fs.existsSync(`${target}.js`)) target += '.js';
        walk(target);
      } else if (!spec.startsWith('node:')) {
        const pkg = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0];
        pkgs.add(pkg);
      }
    }
  }

  walk(path.resolve(backendDir, entryRel));
  return { fileCount: visited.size, pkgs: [...pkgs].sort() };
}

function extractPruneList(dockerfileContent) {
  const m = dockerfileContent.match(/for \(const k of (\[[^\]]+\])\)/);
  if (!m) return [];
  return JSON.parse(m[1].replace(/'/g, '"'));
}

console.log('=== 1. Dockerfile & .dockerignore Invariant Checks ===');

const dockerFiles = [
  'docker/base/Dockerfile',
  'docker/lambdas/start/Dockerfile',
  'docker/lambdas/status/Dockerfile',
  'docker/lambdas/list-scraper/Dockerfile',
  'docker/lambdas/worker/Dockerfile',
  '.dockerignore',
];

for (const rel of dockerFiles) {
  const raw = fs.readFileSync(path.join(backendDir, rel), 'utf8');
  check(`${rel} uses LF line endings`, !raw.includes('\r\n'));
  if (rel.endsWith('Dockerfile')) {
    check(
      `${rel} declares BuildKit syntax directive`,
      raw.startsWith('# syntax=docker/dockerfile:1\n')
    );
  }
}

const baseDf = fs.readFileSync(path.join(backendDir, 'docker/base/Dockerfile'), 'utf8');
check('base/Dockerfile uses chromium --no-shell', baseDf.includes('install chromium --no-shell'));
check('base/Dockerfile removes unused ffmpeg', baseDf.includes('rm -rf /opt/browsers/ffmpeg-*'));
check(
  'base/Dockerfile avoids global playwright-core install',
  !baseDf.includes('npm install -g playwright-core')
);
check(
  'base/Dockerfile uses dnf --setopt=install_weak_deps=False',
  baseDf.includes('--setopt=install_weak_deps=False')
);
check(
  'base/Dockerfile removes unused --enable-source-maps',
  !baseDf.includes('--enable-source-maps')
);
check(
  'base/Dockerfile verifies chromium-* dir without SC2012 ls parsing',
  baseDf.includes('set -- /opt/browsers/chromium-*') &&
    baseDf.includes('test -d "$1"') &&
    !baseDf.includes('$(ls -d')
);
check(
  'base/Dockerfile avoids unused /tmp/.npm BuildKit mountpoint',
  !baseDf.includes('--mount=type=cache,target=/tmp/.npm') &&
    baseDf.includes('NPM_CONFIG_CACHE=/tmp/.npm-cache')
);
check(
  'base/Dockerfile consolidates /tmp/.cache setup into Playwright RUN (no DL3059)',
  !baseDf.includes('\nRUN mkdir -p /tmp/.cache')
);

const lambdaConfigs = [
  { name: 'start', entry: 'src/handlers/apiRouterHandler.js' },
  { name: 'status', entry: 'src/handlers/getAnalysisStatusHandler.js' },
  { name: 'list-scraper', entry: 'src/handlers/listScraperHandler.js' },
  { name: 'worker', entry: 'src/handlers/filmScraperWorker.js' },
];

for (const { name, entry } of lambdaConfigs) {
  const dfPath = path.join(backendDir, `docker/lambdas/${name}/Dockerfile`);
  const df = fs.readFileSync(dfPath, 'utf8');

  const aptIdx = df.indexOf('apt-get install');
  const copyPkgIdx = df.indexOf('COPY package*.json ./');
  check(
    `${name}/Dockerfile installs git before COPY package*.json`,
    aptIdx > 0 && aptIdx < copyPkgIdx
  );
  check(`${name}/Dockerfile has hadolint ignore=DL3008`, df.includes('# hadolint ignore=DL3008'));
  check(`${name}/Dockerfile uses --no-install-recommends`, df.includes('--no-install-recommends'));
  check(
    `${name}/Dockerfile uses BuildKit npm cache mount`,
    df.includes('--mount=type=cache,target=/root/.npm')
  );
  check(
    `${name}/Dockerfile uses BuildKit secret mount for gh_pat (no ARG GH_PAT)`,
    df.includes('--mount=type=secret,id=gh_pat') && !/\bARG\s+GH_PAT\b/.test(df)
  );
  check(
    `${name}/Dockerfile configures extraheader + --add insteadOf and scrubs credentials via trap`,
    df.includes('http.https://github.com/.extraheader') &&
      df.includes('git config --global --add') &&
      df.includes("trap 'rm -rf /root/.gitconfig /root/.npm/_logs' EXIT")
  );
  check(`${name}/Dockerfile does not wipe BuildKit cache mount`, !df.includes('npm cache clean'));
  check(
    `${name}/Dockerfile removes node_modules/.package-lock.json`,
    df.includes('rm -f /build/node_modules/.package-lock.json')
  );
  check(
    `${name}/Dockerfile copies package.json (not package-lock.json) to runtime`,
    df.includes('COPY package.json ${LAMBDA_TASK_ROOT}/') &&
      !df.includes('COPY package*.json ${LAMBDA_TASK_ROOT}/')
  );

  const traced = traceRuntimeImports(entry);
  const pruned = extractPruneList(df);
  const overlap = traced.pkgs.filter((p) => pruned.includes(p));
  check(
    `${name}/Dockerfile prune list has ZERO overlap with runtime imports`,
    overlap.length === 0 && !pruned.includes('pino-pretty') && !pruned.includes('dotenv'),
    `imports=${traced.pkgs.length}, pruned=${pruned.length}, overlap=${JSON.stringify(overlap)}`
  );
}

const vitestCfg = fs.readFileSync(path.join(backendDir, 'vitest.config.js'), 'utf8');
check(
  'vitest.config.js caps maxThreads between 2 and 4 (Math.min(4, Math.max(2, os.availableParallelism())))',
  vitestCfg.includes('Math.min(4, Math.max(2, os.availableParallelism()))')
);

const dockerignore = fs.readFileSync(path.join(backendDir, '.dockerignore'), 'utf8');
for (const pat of ['src/**/__tests__', '**/*.test.js', 'data', 'scripts', 'scratch']) {
  check(
    `.dockerignore excludes ${pat}`,
    dockerignore.split('\n').some((l) => l.trim() === pat)
  );
}

console.log('\n=== 2. Vitest Compute Benchmark (forks baseline vs threads config) ===');

function runVitest(extraArgs, runs = 3) {
  const walls = [];
  const vitestDurations = [];
  const workerCpuTotals = [];

  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'cmd.exe' : 'npx';
    const args = isWin
      ? ['/c', 'npx', 'vitest', 'run', 'src', ...extraArgs]
      : ['vitest', 'run', 'src', ...extraArgs];
    const res = spawnSync(cmd, args, {
      cwd: backendDir,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    const elapsed = Math.round(performance.now() - start);
    if (res.status !== 0) {
      throw new Error(`Vitest failed: ${res.stdout}\n${res.stderr}`);
    }
    walls.push(elapsed);
    const out = stripVTControlCharacters(`${res.stdout}\n${res.stderr}`);
    const dm = out.match(
      /Duration\s+([\d.]+)s\s+\(transform\s+([\d.]+)(m?s),\s+setup\s+[\d.]+m?s,\s+collect\s+([\d.]+)(m?s),\s+tests\s+([\d.]+)(m?s),\s+environment\s+[\d.]+m?s,\s+prepare\s+([\d.]+)(m?s)\)/
    );
    if (dm) {
      const toMs = (val, unit) => (unit === 's' ? parseFloat(val) * 1000 : parseFloat(val));
      vitestDurations.push(Math.round(parseFloat(dm[1]) * 1000));
      const cpuMs = toMs(dm[2], dm[3]) + toMs(dm[4], dm[5]) + toMs(dm[8], dm[9]);
      workerCpuTotals.push(Math.round(cpuMs));
    }
  }

  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
  return {
    avgWallMs: avg(walls),
    avgVitestMs: avg(vitestDurations),
    avgWorkerCpuMs: avg(workerCpuTotals),
    walls,
  };
}

const baseline = runVitest(['--pool=forks'], 3);
const optimized = runVitest([], 3);

const wallDeltaPct = (
  ((baseline.avgWallMs - optimized.avgWallMs) / baseline.avgWallMs) *
  100
).toFixed(1);
const cpuDeltaPct = (
  ((baseline.avgWorkerCpuMs - optimized.avgWorkerCpuMs) / baseline.avgWorkerCpuMs) *
  100
).toFixed(1);

console.log(
  `Baseline (--pool=forks):  avgWall=${baseline.avgWallMs}ms, avgVitest=${baseline.avgVitestMs}ms, avgWorkerOverhead=${baseline.avgWorkerCpuMs}ms (runs=${baseline.walls.join(',')})`
);
console.log(
  `Optimized (vitest.config): avgWall=${optimized.avgWallMs}ms, avgVitest=${optimized.avgVitestMs}ms, avgWorkerOverhead=${optimized.avgWorkerCpuMs}ms (runs=${optimized.walls.join(',')})`
);
console.log(`Improvement: wall ${wallDeltaPct}% faster, worker overhead ${cpuDeltaPct}% lower`);

check(
  'Optimized Vitest reduces worker startup/collect CPU overhead',
  optimized.avgWorkerCpuMs < baseline.avgWorkerCpuMs
);

if (failures > 0) {
  console.error(`\nFAILED with ${failures} error(s).`);
  process.exit(1);
}
console.log('\nALL COMPUTE WINS VERIFICATIONS PASSED.');
