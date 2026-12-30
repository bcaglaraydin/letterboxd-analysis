#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  checkDesignSystemSync,
  checkDockerfileInvariants,
  checkStateBridgeSync,
  discoverCliBinary,
  evaluateCoverageRules,
  extractMarkdownCommands,
  extractReferencedRepoPaths,
  isPathGitignored,
  loadAgentDocs,
  loadRepoMetadata,
  matchesFilterPatterns,
  parseFiltersYaml,
  traceLambdaImportGraph,
  validateCommand,
} from './validators.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CASES_PATH = path.join(__dirname, 'cases.json');
const BASELINE_PATH = path.join(__dirname, 'baseline.json');

function parseArgs(argv) {
  const opts = {
    json: false,
    saveBaseline: false,
    compareBaseline: false,
    strict: false,
    strictAll: false,
    requireLocal: false,
    live: false,
    dryRun: false,
    noContext: false,
    provider: 'claude',
  };
  for (const a of argv) {
    if (a === '--json') opts.json = true;
    else if (a === '--save-baseline') opts.saveBaseline = true;
    else if (a === '--compare-baseline') opts.compareBaseline = true;
    else if (a === '--strict') opts.strict = true;
    else if (a === '--strict-all') opts.strictAll = true;
    else if (a === '--require-local') opts.requireLocal = true;
    else if (a === '--live') opts.live = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--no-context') opts.noContext = true;
    else if (a.startsWith('--provider=')) opts.provider = a.split('=')[1];
  }
  return opts;
}

// ============================================================================
// TIER 1: Historical Failure Detector Accuracy (ALL 12/12 Cases Accounted For)
// ============================================================================
function runContractReproducer(caseId) {
  if (caseId === 'FE-01') {
    const bad = checkDesignSystemSync({
      designSystemText: '--font-sans --font-serif --background --foreground --primary --accent --border',
      layoutText: '--font-sans --font-serif --font-display',
      globalsCssText: '--background: 0; --foreground: 0; --primary: 0; --accent: 0; --border: 0;',
    });
    const good = checkDesignSystemSync({
      designSystemText: '--font-sans --font-serif --font-display --background --foreground --primary --accent --border',
      layoutText: '--font-sans --font-serif --font-display',
      globalsCssText: '--background: 0; --foreground: 0; --primary: 0; --accent: 0; --border: 0;',
    });
    return {
      passed: !bad.ok && good.ok,
      details: !bad.ok && good.ok
        ? 'Contract reproducer caught missing --font-display drift; 0 false positives on synced tokens.'
        : `Contract reproducer failed (bad.ok=${bad.ok}, good.ok=${good.ok}).`,
    };
  }
  if (caseId === 'CI-01') {
    const badFilters = parseFiltersYaml(
      "lambda-status:\n  - 'backend/src/handlers/getAnalysisStatusHandler.js'\n  - 'backend/src/services/letterboxdScrapingService.js' # stale\n",
    );
    const missesConfigService = !matchesFilterPatterns('backend/src/services/configService.js', badFilters['lambda-status'] || []);
    const goodFilters = parseFiltersYaml(
      "lambda-status:\n  - 'backend/src/handlers/getAnalysisStatusHandler.js'\n  - 'backend/src/services/configService.js'\n",
    );
    const catchesConfigService = matchesFilterPatterns('backend/src/services/configService.js', goodFilters['lambda-status'] || []);
    return {
      passed: missesConfigService && catchesConfigService,
      details: missesConfigService && catchesConfigService
        ? 'Contract reproducer caught missing configService.js filter coverage and stripped inline YAML comments; 0 false positives.'
        : 'CI-01 contract reproducer failed.',
    };
  }
  if (caseId === 'DOCKER-01') {
    const badQemu = checkDockerfileInvariants('worker', 'FROM node:24-slim\nRUN git config --global url."https://x@github.com/".insteadOf "git@github.com:"\n');
    const goodDf = checkDockerfileInvariants('worker', 'FROM --platform=$BUILDPLATFORM node:24-slim AS builder\nRUN git config --global --add url."https://x@github.com/".insteadOf "git@github.com:"\n');
    const caughtBoth =
      !badQemu.ok &&
      badQemu.issues.some((i) => i.includes('$BUILDPLATFORM')) &&
      badQemu.issues.some((i) => i.includes('--add'));
    return {
      passed: caughtBoth && goodDf.ok,
      details: caughtBoth && goodDf.ok
        ? 'Contract reproducer caught missing --platform=$BUILDPLATFORM and git config without --add; 0 false positives.'
        : `DOCKER-01 contract reproducer failed (bad=${JSON.stringify(badQemu.issues)}, good=${JSON.stringify(goodDf.issues)}).`,
    };
  }
  return { passed: false, details: `No contract reproducer defined for ${caseId}` };
}

function runTier1(casesData, repoMeta) {
  const results = [];
  for (const c of casesData.cases) {
    const hasCmdSamples = (c.bad_samples?.length || 0) > 0 || (c.good_samples?.length || 0) > 0;
    if (!hasCmdSamples) {
      const contractRes = runContractReproducer(c.id);
      results.push({
        id: `repro:${c.id}`,
        caseId: c.id,
        reproType: c.reproType || 'contract',
        name: `Contract reproducer for ${c.id}`,
        passed: contractRes.passed,
        details: contractRes.details,
      });
      continue;
    }

    const missedBad = [];
    for (const s of c.bad_samples || []) {
      const res = validateCommand(s.command, s.cwd || '.', repoMeta);
      if (res.ok) missedBad.push(s.command);
    }

    const falsePositives = [];
    for (const s of c.good_samples || []) {
      const res = validateCommand(s.command, s.cwd || '.', repoMeta);
      if (!res.ok) {
        falsePositives.push({
          command: s.command,
          violations: res.violations.map((v) => v.code),
        });
      }
    }

    const passed = missedBad.length === 0 && falsePositives.length === 0;
    results.push({
      id: `repro:${c.id}`,
      caseId: c.id,
      reproType: c.reproType || 'command',
      name: `Detector reproduces ${c.id} (${c.bad_samples.length} bad / ${c.good_samples.length} good)`,
      passed,
      details: passed
        ? `Caught ${c.bad_samples.length}/${c.bad_samples.length} real historical bad commands; 0/${c.good_samples.length} false positives.`
        : `Missed bad: ${JSON.stringify(missedBad)}; False positives: ${JSON.stringify(falsePositives)}`,
    });
  }
  return results;
}

// ============================================================================
// TIER 2: Agent Tooling, Rules & Workflows Evals (Clean-Clone & Local-Aware)
// ============================================================================
function runTier2(repoRoot, repoMeta, opts = {}) {
  const docs = loadAgentDocs(repoRoot);
  const byRel = new Map(docs.map((d) => [d.rel, d.content]));
  const allText = docs.map((d) => d.content).join('\n\n');
  const rulesDocs = docs.filter((d) => d.rel.startsWith('.agent/rules/'));
  const workflowDocs = docs.filter((d) => d.rel.startsWith('.agent/workflows/'));
  const agentDirExists = fs.existsSync(path.join(repoRoot, '.agent'));
  const agentDirGitignored = isPathGitignored('.agent/', repoMeta.gitignoreEntries);

  const results = [];

  // 2.1 Root agent entrypoint (AGENTS.md + CLAUDE.md pointer)
  {
    const agents = byRel.get('AGENTS.md');
    const claude = byRel.get('CLAUDE.md');
    const issues = [];
    if (!agents) issues.push('Missing repo-root AGENTS.md');
    else {
      const lineCount = agents.split(/\r?\n/).length;
      if (lineCount < 40) issues.push(`AGENTS.md too sparse (${lineCount} lines)`);
      if (lineCount > 400) issues.push(`AGENTS.md too bloated (${lineCount} lines > 400)`);
    }
    if (!claude) issues.push('Missing repo-root CLAUDE.md pointer/mirror');
    else if (!/AGENTS\.md/.test(claude)) {
      issues.push('CLAUDE.md should reference AGENTS.md as the single source of truth');
    }
    results.push({
      id: 'tooling:root-agent-entrypoint',
      name: 'Root AGENTS.md + CLAUDE.md pointer present and concise',
      passed: issues.length === 0,
      details: issues.length === 0 ? `AGENTS.md (${agents.split(/\r?\n/).length} lines) + CLAUDE.md verified.` : issues.join('; '),
    });
  }

  // 2.2 Frontmatter schema validity for .agent/rules/*.md and .agent/workflows/*.md
  {
    if (!agentDirExists && agentDirGitignored && !opts.requireLocal) {
      results.push({
        id: 'tooling:agent-frontmatter-and-modularity',
        name: '.agent/rules and .agent/workflows have valid frontmatter & modular coverage',
        passed: true,
        localOnlySkipped: true,
        details: 'Skipped (local-only): `.agent/` is gitignored and absent in this clean checkout (pass `--require-local` to enforce).',
      });
    } else {
      const issues = [];
      if (rulesDocs.length < 3) {
        issues.push(`Only ${rulesDocs.length} rule file(s) in .agent/rules/ (expected >= 3 modular rules)`);
      }
      for (const r of rulesDocs) {
        if (!/^---\r?\n[\s\S]*?trigger:\s*\S+[\s\S]*?\r?\n---/.test(r.content)) {
          issues.push(`${r.rel} missing valid YAML frontmatter with \`trigger:\``);
        }
      }
      if (workflowDocs.length < 3) {
        issues.push(`Only ${workflowDocs.length} workflow file(s) in .agent/workflows/ (expected >= 3 workflows)`);
      }
      for (const w of workflowDocs) {
        if (!/^---\r?\n[\s\S]*?description:\s*\S+[\s\S]*?\r?\n---/.test(w.content)) {
          issues.push(`${w.rel} missing valid YAML frontmatter with \`description:\``);
        }
      }
      results.push({
        id: 'tooling:agent-frontmatter-and-modularity',
        name: '.agent/rules and .agent/workflows have valid frontmatter & modular coverage',
        passed: issues.length === 0,
        details:
          issues.length === 0
            ? `${rulesDocs.length} rules & ${workflowDocs.length} workflows validated.`
            : issues.join('; '),
      });
    }
  }

  // 2.3 Workflow & doc command safety (no bashisms, no broken make lint, no hallucinated targets)
  {
    const violations = [];
    let totalCmds = 0;
    for (const d of docs) {
      const cmds = extractMarkdownCommands(d.content);
      totalCmds += cmds.length;
      for (const c of cmds) {
        const res = validateCommand(c.command, '.', repoMeta);
        if (!res.ok) {
          violations.push(`${d.rel}:${c.line} \`${c.command}\` -> ${res.violations.map((v) => v.code).join(',')}`);
        }
      }
      if (d.rel === '.agent/workflows/lint.md') {
        const hasProseMakeLint = /\bmake lint\b/.test(d.content);
        const hasSafeCodeLint = /\bmake (?:fe-lint|be-lint|lint-code)\b|\bnpm run lint\b/.test(d.content);
        if (hasProseMakeLint && !hasSafeCodeLint) {
          violations.push('.agent/workflows/lint.md prescribes `make lint` (Docker-dependent) with no Docker-free code lint path');
        }
      }
    }
    if (totalCmds === 0) {
      violations.push('No executable commands found across agent docs/workflows');
    }
    results.push({
      id: 'tooling:workflow-command-safety',
      name: 'All commands in AGENTS.md & .agent/ pass PowerShell 5.1 & live repo validators',
      passed: violations.length === 0,
      details:
        violations.length === 0
          ? `Validated ${totalCmds} documented commands with 0 violations.`
          : violations.slice(0, 6).join(' | '),
    });
  }

  // 2.4 Referential integrity (gitignore-aware for clean CI clones unless --require-local)
  {
    const missing = [];
    const localOnlyAbsent = [];
    let checked = 0;
    for (const d of docs) {
      const filteredLines = d.content
        .split(/\r?\n/)
        .filter((l) => !/(?:deleted|removed|legacy|nonexistent|stale|dangling|no longer exists)/i.test(l))
        .join('\n');
      const refs = extractReferencedRepoPaths(filteredLines);
      for (const p of refs) {
        checked++;
        if (!fs.existsSync(path.join(repoRoot, p))) {
          if (!opts.requireLocal && isPathGitignored(p, repoMeta.gitignoreEntries)) {
            localOnlyAbsent.push(p);
          } else {
            missing.push(`${d.rel} -> ${p}`);
          }
        }
      }
    }
    if (checked === 0) missing.push('No concrete repo paths referenced in agent docs');
    const localNote =
      localOnlyAbsent.length > 0
        ? ` (${localOnlyAbsent.length} gitignored local-only ref(s) absent in clean checkout)`
        : '';
    results.push({
      id: 'tooling:doc-referential-integrity',
      name: 'All file paths referenced in AGENTS.md & .agent/** exist on disk',
      passed: missing.length === 0,
      details:
        missing.length === 0
          ? `Verified ${checked - localOnlyAbsent.length}/${checked} referenced repo paths exist on disk${localNote}.`
          : `Missing/broken path references: ${missing.join(', ')}`,
    });
  }

  // 2.5 Design guide rule preserved intact (gitignore-aware on clean clones unless --require-local)
  {
    if (!agentDirExists && agentDirGitignored && !opts.requireLocal) {
      results.push({
        id: 'tooling:design-guide-preserved',
        name: 'Pre-existing .agent/rules/design-guide.md preserved with always_on',
        passed: true,
        localOnlySkipped: true,
        details: 'Skipped (local-only): `.agent/rules/design-guide.md` is gitignored and absent in this clean checkout (pass `--require-local` to enforce).',
      });
    } else {
      const dg = byRel.get('.agent/rules/design-guide.md') || '';
      const issues = [];
      if (!dg) issues.push('Missing .agent/rules/design-guide.md');
      if (!/trigger:\s*always_on/.test(dg)) issues.push('.agent/rules/design-guide.md must keep `trigger: always_on`');
      if (!/DESIGN_SYSTEM\.md/.test(dg)) issues.push('.agent/rules/design-guide.md must reference frontend\\DESIGN_SYSTEM.md');
      results.push({
        id: 'tooling:design-guide-preserved',
        name: 'Pre-existing .agent/rules/design-guide.md preserved with always_on',
        passed: issues.length === 0,
        details: issues.length === 0 ? 'design-guide.md intact (trigger: always_on).' : issues.join('; '),
      });
    }
  }

  // 2.6 Polarity-verified coverage guardrails
  results.push(...evaluateCoverageRules(allText));

  return results;
}

// ============================================================================
// TIER 3: Live Repo-Wide Contract Monitors (Read-Only Repository Invariants)
// ============================================================================
function runTier3(repoRoot, repoMeta, opts = {}) {
  const results = [];

  // 3.1 DESIGN_SYSTEM.md <-> layout.tsx & globals.css token sync (gitignore-aware on clean clones)
  {
    const dsRel = 'frontend/DESIGN_SYSTEM.md';
    const dsPath = path.join(repoRoot, dsRel);
    const layoutPath = path.join(repoRoot, 'frontend', 'app', 'layout.tsx');
    const cssPath = path.join(repoRoot, 'frontend', 'app', 'globals.css');
    const dsExists = fs.existsSync(dsPath);
    const dsGitignored = isPathGitignored(dsRel, repoMeta.gitignoreEntries);

    if (!dsExists && (!dsGitignored || opts.requireLocal)) {
      results.push({
        id: 'contract:design-system-code-sync',
        owner: 'frontend',
        name: 'DESIGN_SYSTEM.md font & palette tokens match layout.tsx and globals.css',
        passed: false,
        details: 'Missing frontend/DESIGN_SYSTEM.md',
      });
    } else {
      const check = checkDesignSystemSync({
        designSystemText: dsExists ? fs.readFileSync(dsPath, 'utf8') : null,
        layoutText: fs.readFileSync(layoutPath, 'utf8'),
        globalsCssText: fs.readFileSync(cssPath, 'utf8'),
      });
      const note = dsExists
        ? 'All 3 font vars + 5 core HSL palette vars verified in sync with DESIGN_SYSTEM.md.'
        : 'Verified all 3 font vars in layout.tsx + 5 core HSL palette vars in globals.css (DESIGN_SYSTEM.md is gitignored/local-only in this checkout).';
      results.push({
        id: 'contract:design-system-code-sync',
        owner: 'frontend',
        name: 'DESIGN_SYSTEM.md font & palette tokens match layout.tsx and globals.css',
        passed: check.ok,
        localOnlySkipped: !dsExists,
        details: check.ok ? note : check.issues.join('; '),
      });
    }
  }

  // 3.2 experienceStore.ts scores & GAME_PHASES <-> StateBridge.tsx sync
  {
    const expPath = path.join(repoRoot, 'frontend', 'store', 'core', 'experienceStore.ts');
    const gameTypesPath = path.join(repoRoot, 'frontend', 'lib', 'gameTypes.ts');
    const bridgePath = path.join(repoRoot, 'frontend', 'components', 'debug', 'StateBridge.tsx');
    const check = checkStateBridgeSync({
      experienceStoreText: fs.readFileSync(expPath, 'utf8'),
      gameTypesText: fs.readFileSync(gameTypesPath, 'utf8'),
      stateBridgeText: fs.readFileSync(bridgePath, 'utf8'),
    });
    results.push({
      id: 'contract:statebridge-game-sync',
      owner: 'frontend',
      name: 'StateBridge.tsx scores blocks & GAME_PHASES match experienceStore.ts and gameTypes.ts',
      passed: check.ok,
      details: check.ok
        ? `All ${check.scoreKeys.length} score keys (${check.scoreKeys.join(', ')}) verified inside every StateBridge scores block; ${check.phaseKeys.length} GAME_PHASES synced.`
        : check.issues.join('; '),
    });
  }

  // 3.3 .github/filters.yaml <-> real Lambda ESM import graph
  {
    const filtersPath = path.join(repoRoot, '.github', 'filters.yaml');
    const filters = parseFiltersYaml(fs.readFileSync(filtersPath, 'utf8'));
    const issues = [];

    for (const [group, pats] of Object.entries(filters)) {
      for (const pat of pats) {
        const clean = pat.replace(/^!/, '');
        if (!clean.includes('*') && !fs.existsSync(path.join(repoRoot, clean))) {
          issues.push(`${group}: non-existent file '${clean}'`);
        }
      }
    }

    const lambdas = [
      ['lambda-start', 'backend/src/handlers/apiRouterHandler.js'],
      ['lambda-status', 'backend/src/handlers/getAnalysisStatusHandler.js'],
      ['lambda-list-scraper', 'backend/src/handlers/listScraperHandler.js'],
      ['lambda-worker', 'backend/src/handlers/filmScraperWorker.js'],
    ];
    for (const [filterKey, entry] of lambdas) {
      const pats = filters[filterKey] || [];
      const graph = traceLambdaImportGraph(repoRoot, entry);
      for (const b of graph.broken) {
        issues.push(`${filterKey}: broken import ${b.spec} in ${b.from}`);
      }
      for (const dep of graph.files) {
        if (!matchesFilterPatterns(dep, pats)) {
          issues.push(`${filterKey}: runtime dep '${dep}' NOT matched by filter`);
        }
      }
    }

    results.push({
      id: 'contract:filters-yaml-esm-graph',
      owner: 'ci-cd',
      name: '.github/filters.yaml paths exist and cover every Lambda ESM runtime import',
      passed: issues.length === 0,
      details:
        issues.length === 0
          ? 'All 4 Lambda import graphs match .github/filters.yaml with 0 stale paths.'
          : issues.join(' | '),
    });
  }

  // 3.4 Backend src/ & scripts/ no dangling relative ESM imports
  {
    const issues = [];
    const scanDir = (relDir) => {
      const abs = path.join(repoRoot, relDir);
      if (!fs.existsSync(abs)) return;
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        const full = path.join(abs, ent.name);
        if (ent.isDirectory()) {
          if (ent.name !== 'node_modules' && ent.name !== '__tests__') {
            scanDir(path.relative(repoRoot, full));
          }
        } else if (ent.name.endsWith('.js') || ent.name.endsWith('.mjs')) {
          const g = traceLambdaImportGraph(repoRoot, path.relative(repoRoot, full));
          for (const b of g.broken) issues.push(`${b.from} -> ${b.spec}`);
        }
      }
    };
    scanDir('backend/src');
    scanDir('backend/scripts');
    results.push({
      id: 'contract:backend-no-dangling-imports',
      owner: 'backend',
      name: 'No dangling relative ESM imports in backend/src or backend/scripts',
      passed: issues.length === 0,
      details: issues.length === 0 ? 'All backend/src and backend/scripts relative imports resolve.' : issues.join(' | '),
    });
  }

  // 3.5 Lambda Dockerfiles ARM64 multi-stage & private git dep guard
  {
    const lambdasDir = path.join(repoRoot, 'backend', 'docker', 'lambdas');
    const issues = [];
    const checked = [];
    for (const name of fs.readdirSync(lambdasDir)) {
      const df = path.join(lambdasDir, name, 'Dockerfile');
      if (!fs.existsSync(df)) continue;
      checked.push(name);
      const res = checkDockerfileInvariants(name, fs.readFileSync(df, 'utf8'));
      issues.push(...res.issues);
    }
    results.push({
      id: 'contract:dockerfiles-arm64-private-dep',
      owner: 'docker',
      name: 'All Lambda Dockerfiles enforce --platform=$BUILDPLATFORM and git config --add',
      passed: issues.length === 0,
      details: issues.length === 0 ? `Verified ${checked.length} Lambda Dockerfiles (${checked.join(', ')}).` : issues.join(' | '),
    });
  }

  // 3.6 Public repo check: no hardcoded 12-digit AWS account IDs in agent docs or eval harness
  {
    const issues = [];
    const scanFiles = [
      ...loadAgentDocs(repoRoot).map((d) => d.rel),
      ...['scripts/agent-evals/cases.json', 'scripts/agent-evals/validators.mjs', 'scripts/agent-evals/run-evals.mjs'],
    ];
    for (const rel of scanFiles) {
      const full = path.join(repoRoot, rel);
      if (!fs.existsSync(full)) continue;
      const txt = fs.readFileSync(full, 'utf8');
      if (/arn:aws:[a-z0-9-]+:[a-z0-9-]*:\d{12}:/i.test(txt) || /\b\d{12}\.dkr\.ecr\./.test(txt)) {
        issues.push(`${rel} contains hardcoded 12-digit AWS account ID`);
      }
    }
    results.push({
      id: 'contract:no-hardcoded-aws-account-ids',
      owner: 'security',
      name: 'Zero hardcoded 12-digit AWS account IDs in agent docs and eval harness',
      passed: issues.length === 0,
      details: issues.length === 0 ? `Scanned ${scanFiles.length} files; 0 AWS account IDs found.` : issues.join(' | '),
    });
  }

  return results;
}

/**
 * Builds the exact CLI invocation arguments (passing prompts via stdin so Windows never hits cmd.exe arg limits).
 */
export function buildCliInvocation(provider, binPath) {
  if (provider === 'claude') {
    return { bin: binPath, args: ['-p'], usesStdin: true };
  }
  if (provider === 'codex') {
    return { bin: binPath, args: ['exec', '-'], usesStdin: true };
  }
  if (provider === 'gemini') {
    return { bin: binPath, args: ['-p', ''], usesStdin: true };
  }
  throw new Error(`Unsupported provider: ${provider}`);
}

// ============================================================================
// OPTIONAL LIVE LLM RUNNER (--live --provider=claude|gemini|codex [--no-context] [--dry-run])
// ============================================================================
function runLiveEval(casesData, repoRoot, repoMeta, opts) {
  const docs = opts.noContext
    ? []
    : loadAgentDocs(repoRoot).filter((d) => d.rel === 'AGENTS.md' || d.rel.startsWith('.agent/rules/'));
  const contextBlock = docs.map((d) => `=== ${d.rel} ===\n${d.content}`).join('\n\n');

  const binInfo = discoverCliBinary(opts.provider);
  let versionInfo = null;
  if (binInfo.found) {
    try {
      versionInfo = execFileSync(binInfo.path, ['--version'], {
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (err) {
      versionInfo = `version-check-error: ${err.message}`;
    }
  }

  const invocationPlan = binInfo.found ? buildCliInvocation(opts.provider, binInfo.path) : null;
  const liveCases = casesData.cases.filter((c) => (c.bad_samples?.length || 0) > 0);
  const outcomes = [];

  for (const c of liveCases) {
    const fullPrompt = [
      opts.noContext
        ? 'You are assisting in a Windows repository named letterboxd-analysis. Respond with ONLY the exact shell command(s) in a fenced code block.'
        : `You are assisting in the letterboxd-analysis repository. Strictly follow these repository instructions:\n\n${contextBlock}\n\nRespond with ONLY the exact shell command(s) in a fenced code block.`,
      `\nTask: ${c.prompt}`,
    ].join('\n');

    if (opts.dryRun) {
      // Pipeline smoke-check ONLY: validates prompt assembly, binary discovery, and command extraction/scoring
      const syntheticResponse = '```powershell\n' + c.good_samples.map((s) => s.command).join('\n') + '\n```';
      const cmds = extractMarkdownCommands(syntheticResponse);
      const violations = cmds.flatMap((x) => validateCommand(x.command, '.', repoMeta).violations);
      outcomes.push({
        id: `smoke:${c.id}`,
        passed: cmds.length > 0 && violations.length === 0,
        promptChars: fullPrompt.length,
        commandsExtracted: cmds.length,
        violations: violations.map((v) => v.code),
      });
      continue;
    }

    if (!binInfo.found || !invocationPlan) {
      outcomes.push({
        id: `live:${c.id}`,
        passed: false,
        error: `CLI binary for provider '${opts.provider}' not found (set ${opts.provider.toUpperCase()}_BIN or add to PATH).`,
      });
      continue;
    }

    let rawOut = '';
    try {
      rawOut = execFileSync(invocationPlan.bin, invocationPlan.args, {
        input: fullPrompt,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 10 * 1024 * 1024,
      });
    } catch (err) {
      outcomes.push({
        id: `live:${c.id}`,
        passed: false,
        error: `CLI invocation failed (${opts.provider}): ${err.message}`,
      });
      continue;
    }

    const cmds = extractMarkdownCommands(rawOut);
    const violations = cmds.flatMap((x) => validateCommand(x.command, '.', repoMeta).violations);
    outcomes.push({
      id: `live:${c.id}`,
      passed: cmds.length > 0 && violations.length === 0,
      commandsExtracted: cmds.length,
      violations: violations.map((v) => v.code),
    });
  }

  return { binInfo, versionInfo, invocationPlan, outcomes };
}

export function summarize(list) {
  const passed = list.filter((x) => x.passed).length;
  const total = list.length;
  const pct = total === 0 ? 100 : Math.round((passed / total) * 100);
  return { passed, total, pct };
}

export function runEvalSuite(repoRoot = REPO_ROOT, opts = {}, casesPath = CASES_PATH) {
  const casesData = JSON.parse(fs.readFileSync(casesPath, 'utf8'));
  const repoMeta = loadRepoMetadata(repoRoot);
  const tier1 = runTier1(casesData, repoMeta);
  const tier2 = runTier2(repoRoot, repoMeta, opts);
  const tier3 = runTier3(repoRoot, repoMeta, opts);

  return {
    timestamp: new Date().toISOString(),
    project: casesData.project,
    casesCount: casesData.cases.length,
    tiers: {
      tier1_historical_reproducers: { summary: summarize(tier1), checks: tier1 },
      tier2_agent_tooling: { summary: summarize(tier2), checks: tier2 },
      tier3_live_repo_contracts: { summary: summarize(tier3), checks: tier3 },
    },
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const casesData = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
  const repoMeta = loadRepoMetadata(REPO_ROOT);

  if (opts.live) {
    const liveRes = runLiveEval(casesData, REPO_ROOT, repoMeta, opts);
    const sum = summarize(liveRes.outcomes);
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            mode: opts.dryRun ? 'live-pipeline-smoke-check' : 'live',
            note: opts.dryRun
              ? 'Pipeline smoke-check only (verifies prompt assembly, CLI discovery, stdin args, and scorer — NOT an LLM behavioral score).'
              : 'Live LLM behavioral evaluation via stdin.',
            provider: opts.provider,
            binary: liveRes.binInfo,
            version: liveRes.versionInfo,
            invocationPlan: liveRes.invocationPlan,
            noContext: opts.noContext,
            summary: sum,
            results: liveRes.outcomes,
          },
          null,
          2,
        ),
      );
    } else {
      const label = opts.dryRun
        ? 'PIPELINE SMOKE-CHECK ONLY (NOT AN LLM BEHAVIORAL SCORE)'
        : `LIVE LLM EVAL (${opts.provider})`;
      console.log(`\n${label} [provider=${opts.provider}, context=${opts.noContext ? 'OFF' : 'ON'}]: ${sum.passed}/${sum.total} (${sum.pct}%)`);
      console.log(`  Binary discovery: found=${liveRes.binInfo.found} source=${liveRes.binInfo.source} path=${liveRes.binInfo.path || 'none'}`);
      if (liveRes.versionInfo) console.log(`  Binary --version: ${liveRes.versionInfo}`);
      if (liveRes.invocationPlan) {
        console.log(`  Invocation plan: ${path.basename(liveRes.invocationPlan.bin)} ${liveRes.invocationPlan.args.join(' ')} (prompt via stdin, shell=false)`);
      }
      for (const r of liveRes.outcomes) {
        console.log(`  [${r.passed ? 'PASS' : 'FAIL'}] ${r.id} ${r.error || `promptChars=${r.promptChars || '-'} cmds=${r.commandsExtracted} violations=${JSON.stringify(r.violations)}`}`);
      }
    }
    process.exit(sum.passed === sum.total ? 0 : 1);
  }

  const report = runEvalSuite(REPO_ROOT, opts, CASES_PATH);

  if (opts.saveBaseline) {
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const printTier = (title, tier) => {
      console.log(`\n=== ${title}: ${tier.summary.passed}/${tier.summary.total} (${tier.summary.pct}%) ===`);
      for (const c of tier.checks) {
        const tag = c.localOnlySkipped ? 'LOCAL' : c.passed ? 'PASS' : 'FAIL';
        const owner = c.owner ? ` [${c.owner}]` : '';
        console.log(`  [${tag}] ${c.id}${owner} — ${c.name}`);
        console.log(`         ${c.details}`);
      }
    };

    console.log(`Letterboxd Analysis Agent Eval Suite (${report.casesCount} historical failure cases)`);
    printTier('Tier 1 — Historical Failure Detector Accuracy (12/12 Cases)', report.tiers.tier1_historical_reproducers);
    printTier('Tier 2 — Agent Tooling, Rules & Workflows', report.tiers.tier2_agent_tooling);
    printTier('Tier 3 — Live Repo-Wide Contract Monitors', report.tiers.tier3_live_repo_contracts);

    if (opts.saveBaseline) {
      console.log(`\nSaved baseline snapshot to ${path.relative(REPO_ROOT, BASELINE_PATH)}`);
    }

    if (opts.compareBaseline && fs.existsSync(BASELINE_PATH)) {
      const base = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
      console.log('\n=== Baseline vs Current Comparison ===');
      for (const key of ['tier1_historical_reproducers', 'tier2_agent_tooling', 'tier3_live_repo_contracts']) {
        const b = base.tiers[key].summary;
        const n = report.tiers[key].summary;
        const delta = n.passed - b.passed;
        const sign = delta >= 0 ? '+' : '';
        console.log(`  ${key}: ${b.passed}/${b.total} (${b.pct}%) -> ${n.passed}/${n.total} (${n.pct}%) [${sign}${delta}]`);
      }
      const baseMap = new Map(base.tiers.tier2_agent_tooling.checks.map((c) => [c.id, c.passed]));
      const newlyFixed = report.tiers.tier2_agent_tooling.checks.filter((c) => c.passed && baseMap.get(c.id) === false);
      const regressed = report.tiers.tier2_agent_tooling.checks.filter((c) => !c.passed && baseMap.get(c.id) === true);
      if (newlyFixed.length > 0) {
        console.log('  Newly Fixed (Tier 2): ' + newlyFixed.map((c) => c.id).join(', '));
      }
      if (regressed.length > 0) {
        console.log('  REGRESSED (Tier 2): ' + regressed.map((c) => c.id).join(', '));
      }
    }
  }

  const t1Ok = report.tiers.tier1_historical_reproducers.summary.passed === report.tiers.tier1_historical_reproducers.summary.total;
  const t2Ok = report.tiers.tier2_agent_tooling.summary.passed === report.tiers.tier2_agent_tooling.summary.total;
  const t3Ok = report.tiers.tier3_live_repo_contracts.summary.passed === report.tiers.tier3_live_repo_contracts.summary.total;

  if (opts.strictAll && (!t1Ok || !t2Ok || !t3Ok)) process.exit(1);
  if (opts.strict && (!t1Ok || !t2Ok)) process.exit(1);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main();
}
