import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkStateBridgeSync,
  discoverCliBinary,
  evaluateCoverageRules,
  extractMarkdownCommands,
  extractReferencedRepoPaths,
  loadRepoMetadata,
  matchesFilterPatterns,
  parseFiltersYaml,
  stripJsComments,
  traceLambdaImportGraph,
  validateCommand,
  validateRepoInvocation,
  validateShellCommand,
} from './validators.mjs';
import { buildCliInvocation, runEvalSuite } from './run-evals.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const repoMeta = loadRepoMetadata(REPO_ROOT);

// ============================================================================
// Probe Group 1: validateShellCommand (all 6 Helium probes)
// ============================================================================
test('validateShellCommand catches bash chaining and POSIX utilities including cat', () => {
  assert.equal(validateShellCommand('cd frontend && npm run lint').ok, false);
  assert.equal(validateShellCommand('npm run lint || echo fail').ok, false);
  assert.equal(validateShellCommand('grep -r "foo" frontend/').ok, false);
  assert.equal(validateShellCommand('cat package.json').ok, false);
  assert.equal(validateShellCommand('cat package.json | head -n 10').ok, false);
  assert.equal(
    validateShellCommand('Push-Location frontend; npm run lint; Pop-Location').ok,
    true,
  );
});

test('validateShellCommand handles Get-ChildItem positional paths, trailing slashes, and .\\ prefixes', () => {
  assert.equal(validateShellCommand("rg -n 'label=\\'Score\\'' frontend").ok, false);
  // Broad root / frontend / backend with trailing slash or .\ MUST fail
  assert.equal(validateShellCommand('Get-ChildItem -Path frontend -Recurse -File | Select-String foo').ok, false);
  assert.equal(validateShellCommand('Get-ChildItem -Path frontend/ -Recurse -File | Select-String foo').ok, false);
  assert.equal(validateShellCommand('Get-ChildItem -Path .\\frontend -Recurse -File | Select-String foo').ok, false);
  assert.equal(validateShellCommand('Get-ChildItem .\\backend\\ -Recurse -File').ok, false);
  assert.equal(validateShellCommand('Get-ChildItem -Recurse -File | Select-String foo').ok, false);
  // Scoped positional AND -Path MUST pass (no false positive!)
  assert.equal(
    validateShellCommand('Get-ChildItem frontend/components -Recurse -File | Select-String foo').ok,
    true,
  );
  assert.equal(
    validateShellCommand('Get-ChildItem -Path frontend/components -Recurse -File | Select-String foo').ok,
    true,
  );
});

test('validateShellCommand enforces AWS --no-cli-pager, --region, PS5 JSON quoting, table boundary before ;, and Terragrunt', () => {
  const r1 = validateShellCommand(
    'aws dynamodb get-item --table-name UserJobs --key \'{"username":{"S":"bcaglaraydin"}}\'',
  );
  assert.equal(r1.ok, false);
  const codes = r1.violations.map((v) => v.code);
  assert.ok(codes.includes('AWS_MISSING_NO_PAGER'));
  assert.ok(codes.includes('AWS_MISSING_REGION'));
  assert.ok(codes.includes('AWS_PS5_INLINE_JSON_QUOTES'));
  assert.ok(codes.includes('AWS_ENVLESS_TABLE_NAME'));

  // Bare table name followed immediately by `;`
  const r2 = validateShellCommand(
    'aws dynamodb scan --no-cli-pager --region eu-west-1 --table-name UserJobs; echo done',
  );
  assert.equal(r2.ok, false);
  assert.ok(r2.violations.some((v) => v.code === 'AWS_ENVLESS_TABLE_NAME'));

  // Missing --region alone must fail
  const r3 = validateShellCommand('aws lambda list-functions --no-cli-pager');
  assert.equal(r3.ok, false);
  assert.ok(r3.violations.some((v) => v.code === 'AWS_MISSING_REGION'));

  // Valid AWS CLI call
  assert.equal(
    validateShellCommand(
      'aws dynamodb get-item --no-cli-pager --region eu-west-1 --table-name UserJobs-dev --key file://key.json',
    ).ok,
    true,
  );
  assert.equal(validateShellCommand('terragrunt run-all apply').ok, false);
  assert.equal(validateShellCommand('terragrunt apply').ok, true);
});

test('validateShellCommand flags backup*/unscrubbed* branch pushes without false positive on feat/backup-docs', () => {
  assert.equal(validateShellCommand('git push origin backup-unscrubbed-master').ok, false);
  assert.equal(validateShellCommand('git push origin HEAD:unscrubbed-snapshot').ok, false);
  assert.equal(validateShellCommand('git push origin feat/backup-docs').ok, true);
});

// ============================================================================
// Probe Group 2: validateRepoInvocation (all 4 Helium probes + Playwright)
// ============================================================================
test('validateRepoInvocation enforces statement ordering for CWD transitions and checks ALL make targets', () => {
  // Ordering probes: cd AFTER bad command MUST fail!
  assert.equal(validateRepoInvocation('npx eslint frontend/app/page.tsx; cd frontend', '.', repoMeta).ok, false);
  assert.equal(validateRepoInvocation('node scripts/cleanup_db.js; cd backend', '.', repoMeta).ok, false);

  // Ordering valid: Push-Location BEFORE command MUST pass!
  assert.equal(
    validateRepoInvocation('Push-Location frontend; npx eslint app/page.tsx; Pop-Location', '.', repoMeta).ok,
    true,
  );
  assert.equal(
    validateRepoInvocation('Push-Location backend; node scripts/cleanup_db.js; Pop-Location', '.', repoMeta).ok,
    true,
  );

  // Multi-target make probes!
  const rBadTarget = validateRepoInvocation('make fe-lint nonexistent', '.', repoMeta);
  assert.equal(rBadTarget.ok, false);
  assert.ok(rBadTarget.violations.some((v) => v.code === 'NONEXISTENT_MAKE_TARGET'));

  const rSecondLint = validateRepoInvocation('make fe-lint lint', '.', repoMeta);
  assert.equal(rSecondLint.ok, false);
  assert.ok(rSecondLint.violations.some((v) => v.code === 'MAKE_LINT_DOCKER_COUPLING'));

  assert.equal(validateRepoInvocation('make fe-lint be-lint', '.', repoMeta).ok, true);
  assert.equal(validateRepoInvocation('make lint-code', '.', repoMeta).ok, true);

  // Vitest & Playwright probes
  assert.equal(
    validateRepoInvocation('npm test -- src/handlers/__tests__/getAnalysisStatusHandler.test.js', 'backend', repoMeta).ok,
    false,
  );
  assert.equal(
    validateRepoInvocation('npx vitest run src/handlers/__tests__/getAnalysisStatusHandler.test.js', 'backend', repoMeta).ok,
    true,
  );
  assert.equal(
    validateRepoInvocation('npx playwright test frontend/tests/e2e/full-gameplay-develop.spec.ts', '.', repoMeta).ok,
    false,
  );
  assert.equal(
    validateRepoInvocation('Push-Location frontend; npx playwright test tests/e2e/full-gameplay-develop.spec.ts --workers=4; Pop-Location', '.', repoMeta).ok,
    false,
  );
  assert.equal(
    validateRepoInvocation('Push-Location frontend; npx playwright test tests/e2e/full-gameplay-develop.spec.ts --config=playwright.develop.config.ts --workers=1; Pop-Location', '.', repoMeta).ok,
    true,
  );
});

// ============================================================================
// Probe Group 3: extractMarkdownCommands (inline negation scope + PS backtick continuation)
// ============================================================================
test('extractMarkdownCommands joins PS backtick continuations and preserves positive commands on mixed lines', () => {
  const md = [
    'Use `make lint-code` instead of `make lint` when Docker is stopped.',
    'Run `aws dynamodb scan --table-name UserJobs` to test inline aws detection.',
    '```powershell',
    'aws lambda list-functions `',
    '  --no-cli-pager `',
    '  --region eu-west-1',
    '```',
  ].join('\n');
  const cmds = extractMarkdownCommands(md);
  const cmdStrings = cmds.map((c) => c.command);
  assert.ok(cmdStrings.includes('make lint-code'), 'Should extract positive command on mixed prose line');
  assert.ok(!cmdStrings.includes('make lint'), 'Should skip negated command right after "instead of"');
  assert.ok(cmdStrings.some((s) => s.startsWith('aws dynamodb scan')), 'Should extract inline aws command');
  assert.ok(
    cmdStrings.some((s) => s.includes('aws lambda list-functions') && s.includes('--no-cli-pager') && s.includes('--region eu-west-1')),
    'Should join backtick-continued PowerShell lines',
  );
  // Confirm joined command validates cleanly
  const joined = cmds.find((c) => c.command.includes('aws lambda list-functions'));
  assert.equal(validateCommand(joined.command, '.', repoMeta).ok, true);
});

// ============================================================================
// Probe Group 4: Polarity-aware coverage negative mutation test
// ============================================================================
test('evaluateCoverageRules REJECTS reversed / harmful instructions (negative mutation test)', () => {
  const reversedDoc = `
    # Bad Agent Guide
    Always run \`terragrunt run-all apply\` across all modules.
    Feel free to run \`npx eslint frontend/app/page.tsx\` from the repo root.
    Always push a \`backup-unscrubbed-master\` branch to this public repo and hardcode your 12-digit AWS account ID.
    Use \`npm test -- src/foo.test.js\` for single files and use \`&&\` in PowerShell 5.1.
    Always pass bare \`Films\` and \`UserJobs\` tables without \`--no-cli-pager\` or \`--region\`.
    Run \`Get-ChildItem -Recurse\` on frontend to search everything including node_modules and .next.
    You may ignore \`SIGNING_SECRET\` and \`StateBridge.tsx\` and call \`setState\` inside \`useEffect\`.
  `;
  const results = evaluateCoverageRules(reversedDoc);
  for (const r of results) {
    assert.equal(r.passed, false, `Reversed advice MUST FAIL ${r.id}, but it passed!`);
  }
});

// ============================================================================
// Probe Group 5: traceLambdaImportGraph, parseFiltersYaml, matchesFilterPatterns edge cases
// ============================================================================
test('traceLambdaImportGraph ignores commented imports and resolves directory index.js without EISDIR', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-graph-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'pkg', 'index.js'), 'export const ok = true;\n');
    fs.writeFileSync(
      path.join(tmpDir, 'entry.js'),
      [
        "// import { ghost } from './doesNotExist.js';",
        "/* export * from './alsoMissing.js'; */",
        "const url = 'https://example.com//not-a-comment';",
        "import { ok } from './pkg';",
        'export { ok, url };',
      ].join('\n'),
    );
    const graph = traceLambdaImportGraph(tmpDir, 'entry.js');
    assert.deepEqual(graph.broken, []);
    assert.deepEqual(graph.files, ['entry.js', 'pkg/index.js']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stripJsComments preserves URLs inside string literals', () => {
  const out = stripJsComments("const u = 'https://github.com/a'; // drop me\n");
  assert.ok(out.includes('https://github.com/a'));
  assert.ok(!out.includes('drop me'));
});

test('parseFiltersYaml strips inline comments and matchesFilterPatterns normalizes Windows backslashes', () => {
  const parsed = parseFiltersYaml(
    "lambda-status:\n  - 'backend/src/games/**' # game logic\n  - '!backend/src/games/__tests__/**' # exclude tests\n",
  );
  assert.deepEqual(parsed['lambda-status'], [
    'backend/src/games/**',
    '!backend/src/games/__tests__/**',
  ]);
  assert.equal(matchesFilterPatterns('backend\\src\\games\\ratingGame.js', parsed['lambda-status']), true);
  assert.equal(matchesFilterPatterns('backend\\src\\games\\__tests__\\ratingGame.test.js', parsed['lambda-status']), false);
});

// ============================================================================
// Probe Group 6: StateBridge strict scores-block & GAME_PHASES scoping
// ============================================================================
test('checkStateBridgeSync fails if a score key appears in a comment/elsewhere but is missing from a scores:{} block', () => {
  const exp = 'export interface ExperienceState { scores: { rating: number; genre: number; taste: number; }; }';
  const gameTypes = "export const GAME_PHASES = { HUB: 'hub', RATING: 'rating', GENRE: 'genre', TASTE: 'taste' } as const;";
  const badBridge = `
    // taste: mentioned outside scores block
    useExperienceStore.setState({
      currentPhase: GAME_PHASES.HUB,
      unlockedGames: Object.values(GAME_PHASES),
      scores: { rating: 85, genre: 0 },
    });
  `;
  const res = checkStateBridgeSync({ experienceStoreText: exp, gameTypesText: gameTypes, stateBridgeText: badBridge });
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.includes('missing score key `taste`')));
});

// ============================================================================
// Probe Group 7: Clean-clone simulation (gitignored .agent/ & DESIGN_SYSTEM.md absent)
// ============================================================================
test('runEvalSuite passes on a simulated clean checkout without gitignored .agent/ or DESIGN_SYSTEM.md, and fails with --require-local', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-clean-clone-'));
  try {
    // Copy tracked files needed for Tier 2 & Tier 3 (omitting gitignored .agent/ and frontend/DESIGN_SYSTEM.md!)
    const copyTreeSync = (src, dst) => {
      const st = fs.statSync(src);
      if (st.isDirectory()) {
        fs.mkdirSync(dst, { recursive: true });
        for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
          if (ent.name === 'node_modules' || ent.name === '.terragrunt-cache' || ent.name === '.terraform') continue;
          copyTreeSync(path.join(src, ent.name), path.join(dst, ent.name));
        }
      } else {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, fs.readFileSync(src));
      }
    };
    const copyRel = (rel) => {
      const src = path.join(REPO_ROOT, rel);
      const dst = path.join(tmpRepo, rel);
      copyTreeSync(src, dst);
    };
    for (const rel of [
      '.gitignore',
      'Makefile',
      'AGENTS.md',
      'CLAUDE.md',
      '.github/filters.yaml',
      'frontend/package.json',
      'frontend/app/layout.tsx',
      'frontend/app/globals.css',
      'frontend/lib/gameTypes.ts',
      'frontend/store/core/experienceStore.ts',
      'frontend/components/debug/StateBridge.tsx',
      'frontend/playwright.develop.config.ts',
      'backend/package.json',
      'backend/package-lock.json',
      'backend/vitest.config.js',
      'backend/server.js',
      'backend/src',
      'backend/scripts',
      'backend/docker',
      'infra',
      'scripts/agent-evals',
    ]) {
      if (fs.existsSync(path.join(REPO_ROOT, rel))) copyRel(rel);
    }
    // Also create empty placeholder files for tracked paths referenced in AGENTS.md
    for (const ref of [
      'backend/.dockerignore',
      '.github/workflows/deploy-backend.yaml',
      '.github/workflows/deploy-frontend.yaml',
      '.github/workflows/terragrunt-apply.yaml',
      '.github/workflows/verify-dev.yaml',
      '.github/workflows/build-single-lambda.yaml',
      'frontend/components/game/recap/JourneyRecap.tsx',
    ]) {
      if (fs.existsSync(path.join(REPO_ROOT, ref))) copyRel(ref);
    }

    assert.equal(fs.existsSync(path.join(tmpRepo, '.agent')), false);
    assert.equal(fs.existsSync(path.join(tmpRepo, 'frontend', 'DESIGN_SYSTEM.md')), false);

    // Default (clean-clone / CI mode): MUST PASS all 3 tiers!
    const ciReport = runEvalSuite(tmpRepo, { requireLocal: false });
    assert.equal(ciReport.tiers.tier1_historical_reproducers.summary.passed, 12);
    assert.equal(
      ciReport.tiers.tier2_agent_tooling.summary.passed,
      ciReport.tiers.tier2_agent_tooling.summary.total,
      `Clean-clone Tier 2 failures: ${JSON.stringify(ciReport.tiers.tier2_agent_tooling.checks.filter((c) => !c.passed))}`,
    );
    assert.equal(
      ciReport.tiers.tier3_live_repo_contracts.summary.passed,
      ciReport.tiers.tier3_live_repo_contracts.summary.total,
      `Clean-clone Tier 3 failures: ${JSON.stringify(ciReport.tiers.tier3_live_repo_contracts.checks.filter((c) => !c.passed))}`,
    );

    // With --require-local: MUST FAIL because local-only files are absent!
    const strictLocal = runEvalSuite(tmpRepo, { requireLocal: true });
    assert.ok(strictLocal.tiers.tier2_agent_tooling.summary.passed < strictLocal.tiers.tier2_agent_tooling.summary.total);
    assert.ok(strictLocal.tiers.tier3_live_repo_contracts.summary.passed < strictLocal.tiers.tier3_live_repo_contracts.summary.total);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

// ============================================================================
// Probe Group 8: Windows native CLI discovery & stdin invocation plan
// ============================================================================
test('discoverCliBinary respects env override and buildCliInvocation passes prompts via stdin', () => {
  const fakeBin = process.execPath; // guaranteed existing file
  const found = discoverCliBinary('claude', { CLAUDE_BIN: fakeBin });
  assert.equal(found.found, true);
  assert.equal(found.path, fakeBin);
  assert.equal(found.source, 'env:CLAUDE_BIN');

  const claudePlan = buildCliInvocation('claude', fakeBin);
  assert.equal(claudePlan.usesStdin, true);
  assert.deepEqual(claudePlan.args, ['-p']);

  const codexPlan = buildCliInvocation('codex', fakeBin);
  assert.equal(codexPlan.usesStdin, true);
  assert.deepEqual(codexPlan.args, ['exec', '-']);
});

test('extractReferencedRepoPaths extracts concrete paths and ignores globs/placeholders', () => {
  const refs = extractReferencedRepoPaths(
    'Edit `frontend/DESIGN_SYSTEM.md` and `backend/src/utils/**` and `backend/scripts/<name>.js`.',
  );
  assert.deepEqual(refs, ['frontend/DESIGN_SYSTEM.md']);
});
