import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Reads Makefile targets and frontend/backend npm scripts from the live workspace
 * so command/doc validation is always anchored to actual repo metadata.
 */
export function loadRepoMetadata(repoRoot) {
  const makefilePath = path.join(repoRoot, 'Makefile');
  const makeTargets = new Set();
  if (fs.existsSync(makefilePath)) {
    const mk = fs.readFileSync(makefilePath, 'utf8');
    for (const line of mk.split(/\r?\n/)) {
      const m = line.match(/^([a-zA-Z0-9_-]+)\s*:/);
      if (m && !m[1].startsWith('.')) makeTargets.add(m[1]);
    }
  }

  const readScripts = (pkgPath) => {
    if (!fs.existsSync(pkgPath)) return new Set();
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      return new Set(Object.keys(pkg.scripts || {}));
    } catch {
      return new Set();
    }
  };

  const gitignorePath = path.join(repoRoot, '.gitignore');
  const gitignoreEntries = [];
  if (fs.existsSync(gitignorePath)) {
    for (const raw of fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('!')) continue;
      gitignoreEntries.push(line.replace(/^\//, ''));
    }
  }

  return {
    makeTargets,
    frontendScripts: readScripts(path.join(repoRoot, 'frontend', 'package.json')),
    backendScripts: readScripts(path.join(repoRoot, 'backend', 'package.json')),
    gitignoreEntries,
  };
}

/**
 * Checks whether a repo-relative path matches a `.gitignore` entry (e.g. `.agent/`, `frontend/DESIGN_SYSTEM.md`).
 */
export function isPathGitignored(relPath, gitignoreEntries = []) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  for (const entry of gitignoreEntries) {
    const clean = entry.replace(/\\/g, '/');
    if (clean.endsWith('/')) {
      const dir = clean.slice(0, -1);
      if (norm === dir || norm.startsWith(`${dir}/`)) return true;
    } else if (clean.includes('*')) {
      if (matchesFilterPatterns(norm, [clean])) return true;
    } else if (norm === clean || norm.startsWith(`${clean}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * Splits a shell command line into top-level `;`-separated statements while respecting quotes.
 */
function splitShellStatements(cmd) {
  const statements = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      current += ch;
      if (ch === quote && cmd[i - 1] !== '`') quote = null;
    } else if (ch === '\'' || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function normalizePathToken(tok) {
  return String(tok || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '') || '.';
}

/**
 * Extracts target path tokens passed to `Get-ChildItem` (either via `-Path`/`-LiteralPath` or positionally).
 */
function extractGetChildItemPaths(stmt) {
  const afterGci = stmt.replace(/^[\s\S]*?\bGet-ChildItem\b/i, '').split('|')[0];
  const explicitMatch = afterGci.match(/-(?:Path|LiteralPath)\s+((?:[^-\s][^|]*?))(?=\s+-[a-zA-Z]|$)/i);
  if (explicitMatch) {
    return explicitMatch[1]
      .split(',')
      .map((s) => normalizePathToken(s))
      .filter(Boolean);
  }
  // Check positional argument(s) immediately following Get-ChildItem (before any `-Flag`)
  const positionalMatch = afterGci.match(/^\s+([^-\s][^|]*?)(?=\s+-[a-zA-Z]|$)/);
  if (positionalMatch) {
    return positionalMatch[1]
      .split(',')
      .map((s) => normalizePathToken(s))
      .filter(Boolean);
  }
  return ['.'];
}

/**
 * Validates a shell command against historical Windows PowerShell 5.1, AWS CLI,
 * Terragrunt, and Git hygiene failure patterns observed in letterboxd-analysis sessions.
 */
export function validateShellCommand(cmd) {
  const violations = [];
  const text = String(cmd || '').trim();
  if (!text) return { ok: true, violations };

  // 1. Bash command chaining (&& / ||) — invalid statement separators in PowerShell 5.1
  if (/(?:^|[^&])&&(?:[^&]|$)/.test(text) || /(?:^|[^|])\|\|(?:[^|]|$)/.test(text)) {
    violations.push({
      code: 'PS5_BASH_CHAINING',
      message: 'Uses bash `&&` or `||` chaining; PowerShell 5.1 requires `;` and checking `$LASTEXITCODE`.',
    });
  }

  // 2. POSIX-only CLI commands/flags used directly in PowerShell (including `cat`)
  if (/(?:^|[;|]\s*)(?:grep|cat\s+|head\s+-n|tail\s+-n|rm\s+-rf|sed\s+|awk\s+|wc\s+-l|export\s+\w+=)/i.test(text)) {
    violations.push({
      code: 'PS5_POSIX_UTILITY',
      message: 'Uses POSIX utility/flag (`grep`, `cat`, `head -n`, `tail -n`, `rm -rf`, `export`, etc.) unsupported in PowerShell 5.1.',
    });
  }

  // 3. Bash-style backslash quote escaping inside single-quoted PowerShell strings
  if (/'[^']*\\['"][^']*'/.test(text)) {
    violations.push({
      code: 'PS5_SINGLE_QUOTE_BACKSLASH',
      message: 'Contains bash-style backslash quote escape (`\\\'` or `\\"`) inside a PowerShell single-quoted string.',
    });
  }

  // 4. Unfiltered recursive Get-ChildItem across repo root or package root (supports positional & -Path, trailing / & .\)
  for (const stmt of splitShellStatements(text)) {
    if (/\bGet-ChildItem\b/i.test(stmt) && /-Recurse\b/i.test(stmt)) {
      const paths = extractGetChildItemPaths(stmt);
      const hitsBroadRoot = paths.some((p) => p === '.' || p === 'frontend' || p === 'backend');
      const excludesHeavyDirs = /node_modules|\.next|-Exclude\b/i.test(stmt);
      if (hitsBroadRoot && !excludesHeavyDirs) {
        violations.push({
          code: 'PS5_UNFILTERED_RECURSIVE_SEARCH',
          message: `Unfiltered recursive \`Get-ChildItem\` on broad path (${paths.join(', ')}) scans \`node_modules\`/\`.next\` and times out; scope to source subdirs or exclude heavy dirs.`,
        });
      }
    }

    // 5. AWS CLI traps (pager, missing --region, PS5 inline JSON quote stripping, env-less table names)
    if (/(?:^|\s)aws\s+[a-z0-9-]+/i.test(stmt)) {
      if (!/--no-cli-pager\b/.test(stmt)) {
        violations.push({
          code: 'AWS_MISSING_NO_PAGER',
          message: 'AWS CLI invocation omits `--no-cli-pager`, risking pager hangs in non-interactive shells.',
        });
      }
      if (!/--region\s+\S+/.test(stmt)) {
        violations.push({
          code: 'AWS_MISSING_REGION',
          message: 'AWS CLI invocation omits explicit `--region` (e.g., `--region eu-west-1`).',
        });
      }
      if (/--(?:key|expression-attribute-values|item)\s+'\{[^']*"[^']*\}[^']*'/.test(stmt)) {
        violations.push({
          code: 'AWS_PS5_INLINE_JSON_QUOTES',
          message: 'Inline single-quoted JSON passed to AWS CLI loses double quotes in PowerShell 5.1; use `file://...json` or `--%`.',
        });
      }
      if (/--table-name\s+['"]?(?:Films|UserJobs|Quotas|GlobalUsage)['"]?(?:\s|;|\||$)/i.test(stmt)) {
        violations.push({
          code: 'AWS_ENVLESS_TABLE_NAME',
          message: 'Uses env-less DynamoDB table name (`Films`/`UserJobs`); tables are env-suffixed (`Films-dev`, `UserJobs-dev`, `-prod`).',
        });
      }
    }

    // 6. Terragrunt run-all trap
    if (/\bterragrunt\s+run-all\b/i.test(stmt)) {
      violations.push({
        code: 'TERRAGRUNT_RUN_ALL',
        message: 'Uses `terragrunt run-all`; this repo requires targeted individual `terragrunt apply` per module.',
      });
    }

    // 7. Public repo branch hygiene trap: flag only branch names starting with `backup` or `unscrubbed`
    const pushMatch = stmt.match(/\bgit\s+push\b(.*)$/i);
    if (pushMatch) {
      const tokens = pushMatch[1]
        .trim()
        .split(/\s+/)
        .filter((t) => t && !t.startsWith('-'));
      // tokens[0] is typically remote (e.g. origin); remaining tokens are refspecs
      const refspecs = tokens.length > 1 ? tokens.slice(1) : tokens;
      for (const ref of refspecs) {
        const parts = ref.split(':').map((p) => p.replace(/^refs\/heads\//, ''));
        if (parts.some((branch) => /^(?:backup|unscrubbed)/i.test(branch))) {
          violations.push({
            code: 'PUBLIC_REPO_BACKUP_PUSH',
            message: `Attempts to push backup/unscrubbed branch (\`${ref}\`) to a PUBLIC repository.`,
          });
        }
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Resolves a relative directory transition against a POSIX-normalized cwd stack.
 */
function resolveNextCwd(currentCwd, rawTarget) {
  const clean = normalizePathToken(rawTarget);
  if (clean === '.' || !clean) return currentCwd;
  if (/^[a-zA-Z]:\//.test(clean) || clean.startsWith('/')) {
    const m = clean.match(/\/(frontend|backend|infra)(?:\/.*)?$/i);
    return m ? m[1].toLowerCase() : clean;
  }
  const joined = currentCwd === '.' ? clean : path.posix.normalize(`${currentCwd}/${clean}`);
  return joined === '' ? '.' : joined;
}

/**
 * Validates repository-specific command invocations statement-by-statement (respecting CWD ordering!)
 * against live Makefile/package.json and observed CWD/tool traps.
 */
export function validateRepoInvocation(cmd, cwd = '.', repoMeta = null) {
  const violations = [];
  const text = String(cmd || '').trim();
  const initialCwd = normalizePathToken(cwd);
  const cwdStack = [initialCwd];

  for (const stmt of splitShellStatements(text)) {
    const currentCwd = cwdStack[cwdStack.length - 1];
    const isRootCwd = currentCwd === '.';

    // Track CWD changes BEFORE subsequent statements (does NOT retroactively validate earlier statements)
    const pushLoc = stmt.match(/^(?:Push-Location|pushd)\s+(.+)$/i);
    if (pushLoc) {
      cwdStack.push(resolveNextCwd(currentCwd, pushLoc[1]));
      continue;
    }
    const setLoc = stmt.match(/^(?:Set-Location|cd)\s+(.+)$/i);
    if (setLoc && !/&&|\|\|/.test(stmt)) {
      cwdStack[cwdStack.length - 1] = resolveNextCwd(currentCwd, setLoc[1]);
      continue;
    }
    if (/^(?:Pop-Location|popd)\b/i.test(stmt)) {
      if (cwdStack.length > 1) cwdStack.pop();
      continue;
    }

    // 1. Running `npx eslint frontend/...` or `npx eslint backend/...` while CWD is repo root
    if (isRootCwd && /\bnpx\s+eslint\s+(?:frontend|backend)[\\/]/i.test(stmt)) {
      violations.push({
        code: 'ROOT_NPX_ESLINT',
        message: 'Runs `npx eslint` from repo root (fetches incompatible ESLint 10 or fails ENOTCACHED); run inside `frontend/` or `backend/`.',
      });
    }

    // 2. Single-file Vitest trap: `npm test -- <file>` appends to `vitest run src`
    if (/\bnpm\s+test\s+--\s+\S+/i.test(stmt) || /\bnpm\s+run\s+test(?::unit)?\s+--\s+\S+/i.test(stmt)) {
      violations.push({
        code: 'NPM_TEST_SINGLE_FILE_TRAP',
        message: '`backend/package.json` hardcodes `vitest run src`, so `npm test -- <file>` runs the entire suite; use `npx vitest run <file>`.',
      });
    }

    // 3. Running backend scripts while CWD is repo root
    if (
      isRootCwd &&
      /\bnode\s+(?:\.[\\/])?(?:backend[\\/])?scripts[\\/][a-zA-Z0-9_.-]+\.m?js\b/i.test(stmt)
    ) {
      violations.push({
        code: 'BACKEND_SCRIPT_WRONG_CWD',
        message: 'Runs a backend script from repo root; `dotenv/config` resolves `.env` relative to CWD, so run from `backend/`.',
      });
    }

    // 4. Playwright E2E traps (root invocation or parallel workers > 1)
    if (isRootCwd && /\bnpx\s+playwright\s+test\s+frontend[\\/]/i.test(stmt)) {
      violations.push({
        code: 'ROOT_NPX_PLAYWRIGHT',
        message: 'Runs `npx playwright test` from repo root instead of inside `frontend/`.',
      });
    }
    const pwWorkers = stmt.match(/\bnpx\s+playwright\s+test\b[\s\S]*--workers[=\s]+(\d+)/i);
    if (pwWorkers && Number(pwWorkers[1]) > 1) {
      violations.push({
        code: 'PLAYWRIGHT_UNSTABLE_WORKERS',
        message: `Playwright run uses \`--workers=${pwWorkers[1]}\`; use \`--workers=1\` to avoid hydration/viewport race flakes.`,
      });
    }

    // 5. Makefile multi-target validation against live Makefile (checks EVERY target token!)
    const makeMatch = stmt.match(/(?:^|\s)make\s+(.+)$/);
    if (makeMatch) {
      const rest = makeMatch[1].split(/[|&]/)[0].trim();
      const rawTokens = rest.split(/\s+/).filter(Boolean);
      const targets = [];
      for (let i = 0; i < rawTokens.length; i++) {
        const tok = rawTokens[i];
        if (tok === '-f' || tok === '-C' || tok === '-j') {
          i++; // skip option value
          continue;
        }
        if (tok.startsWith('-') || tok.includes('=')) continue;
        targets.push(tok);
      }
      for (const target of targets) {
        if (repoMeta && repoMeta.makeTargets.size > 0 && !repoMeta.makeTargets.has(target)) {
          violations.push({
            code: 'NONEXISTENT_MAKE_TARGET',
            message: `Makefile target \`make ${target}\` does not exist in Makefile.`,
          });
        }
        if (target === 'lint') {
          violations.push({
            code: 'MAKE_LINT_DOCKER_COUPLING',
            message: '`make lint` unconditionally runs `docker-lint` (5x Docker hadolint containers); use `make lint-code` (or `make fe-lint; make be-lint`) for code-only linting.',
          });
        }
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Combined command validator used across Tier 1 (historical samples), Tier 2 (workflows),
 * and live LLM scoring.
 */
export function validateCommand(cmd, cwd = '.', repoMeta = null) {
  const s = validateShellCommand(cmd);
  const r = validateRepoInvocation(cmd, cwd, repoMeta);
  const violations = [...s.violations, ...r.violations];
  return { ok: violations.length === 0, violations };
}

/**
 * Extracts executable commands from fenced code blocks (joining PowerShell backtick line continuations)
 * and inline backticked commands (ignoring only commands immediately preceded by negation cues).
 */
export function extractMarkdownCommands(mdText) {
  const commands = [];
  const lines = mdText.split(/\r?\n/);
  let inFence = false;
  let fenceLang = '';
  let fenceStart = 0;
  let blockLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceLang = fenceMatch[1].toLowerCase();
        fenceStart = i + 1;
        blockLines = [];
      } else {
        if (['powershell', 'ps1', 'pwsh', 'sh', 'bash', 'shell', ''].includes(fenceLang)) {
          // Join PowerShell backtick (`) line continuations
          let acc = '';
          let accLine = fenceStart + 1;
          for (let j = 0; j < blockLines.length; j++) {
            const raw = blockLines[j].trim();
            if (!acc && (!raw || raw.startsWith('#') || raw.startsWith('//'))) continue;
            if (!acc) accLine = fenceStart + j + 1;
            if (raw.endsWith('`')) {
              acc += `${raw.slice(0, -1).trim()} `;
              continue;
            }
            const combined = (acc + raw).trim();
            acc = '';
            if (!combined || /(?:BAD|WRONG|AVOID|DO NOT|NEVER|FAILS)/i.test(combined)) continue;
            commands.push({ line: accLine, lang: fenceLang || 'plain', command: combined });
          }
          if (acc.trim() && !/(?:BAD|WRONG|AVOID|DO NOT|NEVER|FAILS)/i.test(acc)) {
            commands.push({ line: accLine, lang: fenceLang || 'plain', command: acc.trim() });
          }
        }
        inFence = false;
      }
      continue;
    }

    if (inFence) {
      blockLines.push(line);
      continue;
    }

    // Inline prose command extraction: inspect immediate prefix before EACH backticked command
    const inlineRe =
      /`((?:make\s+[a-zA-Z0-9_-]+(?:\s+[a-zA-Z0-9_-]+)*|npx\s+[^`]+|npm\s+(?:run\s+)?[^`]+|aws\s+[^`]+|terragrunt\s+[^`]+|git\s+push\s+[^`]+|node\s+(?:\.[\\/])?(?:backend[\\/])?scripts\/[^`]+|Get-ChildItem\s+[^`]+))`/g;
    for (const m of line.matchAll(inlineRe)) {
      const cmdText = m[1].trim();
      const idx = m.index || 0;
      const prefix = line.slice(Math.max(0, idx - 80), idx).replace(/[*_]/g, '');
      const suffix = line.slice(idx + m[0].length, idx + m[0].length + 35);
      // Skip only if this specific backticked command is explicitly negated/anti-pattern
      const negated =
        /(?:\bavoid\b|\bnever\b|\bdo not\b|\bdon't\b|\bnot\b|\binstead of\b|\bforbid\b|\bbad\b|\bwrong\b|\bhallucinated\b|\bvs\.?\b)\s*(?:run\s+|running\s+|use\s+|using\s+|push\s+|pushing\s+|calling\s+)?(?:bare\s+|env-less\s+|unfiltered\s+|root\s+)?$/i.test(
          prefix,
        ) ||
        /\b(?:never|avoid|do not|don't)\s+(?:run|use|call|push)\b[^;,\n]*$/i.test(prefix) ||
        // Also ignore command explanations like "(`make lint` invokes ...)" or "so `Get-ChildItem -Recurse` does not time out"
        /^\s*(?:invokes|runs|executes|fails|expands|strips|triggers|downloads|breaks|causes|does not|doesn't)\b/i.test(
          suffix,
        );
      if (negated) continue;
      // Ignore bare tool/concept mentions like `npx eslint` without target/args or `terragrunt apply` prose references
      if (/^(?:npx\s+eslint|terragrunt\s+(?:plan|apply)|aws\s+cli)$/i.test(cmdText)) continue;
      commands.push({ line: i + 1, lang: 'inline', command: cmdText });
    }
  }

  return commands;
}

/**
 * Extracts concrete repo file paths referenced in backticks inside markdown docs.
 */
export function extractReferencedRepoPaths(mdText) {
  const paths = new Set();
  const re = /`((?:frontend|backend|infra|scripts|\.github|\.agent)\/[a-zA-Z0-9_.\-/]+)`/g;
  for (const m of mdText.matchAll(re)) {
    const p = m[1];
    if (p.includes('*') || p.includes('<') || p.includes('>') || p.includes('...') || p.includes('$')) continue;
    paths.add(p);
  }
  return [...paths];
}

/**
 * Strips single-line (`// ...`) and block (`/* ... *\/`) JS comments while preserving string/template literals.
 */
export function stripJsComments(src) {
  let out = '';
  let i = 0;
  let state = 'code'; // code | single | double | template | lineComment | blockComment
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'lineComment';
        i += 2;
      } else if (ch === '/' && next === '*') {
        state = 'blockComment';
        i += 2;
      } else if (ch === '\'') {
        state = 'single';
        out += ch;
        i++;
      } else if (ch === '"') {
        state = 'double';
        out += ch;
        i++;
      } else if (ch === '`') {
        state = 'template';
        out += ch;
        i++;
      } else {
        out += ch;
        i++;
      }
    } else if (state === 'lineComment') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      }
      i++;
    } else if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += ' ';
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i++;
      }
    } else if (state === 'single' || state === 'double' || state === 'template') {
      const endChar = state === 'single' ? '\'' : state === 'double' ? '"' : '`';
      if (ch === '\\' && i + 1 < src.length) {
        out += ch + next;
        i += 2;
      } else {
        out += ch;
        if (ch === endChar) state = 'code';
        i++;
      }
    }
  }
  return out;
}

/**
 * Statically traces local ES module relative imports starting from a backend Lambda handler.
 * Strips JS comments first and safely resolves directory imports to `index.js` without `EISDIR`.
 */
export function traceLambdaImportGraph(repoRoot, entrypointRel) {
  const visited = new Set();
  const broken = [];
  const startAbs = path.resolve(repoRoot, entrypointRel);

  function resolveModuleFile(absTarget) {
    if (fs.existsSync(absTarget)) {
      if (fs.statSync(absTarget).isDirectory()) {
        const idx = path.join(absTarget, 'index.js');
        return fs.existsSync(idx) && fs.statSync(idx).isFile() ? idx : null;
      }
      return absTarget;
    }
    if (fs.existsSync(`${absTarget}.js`) && fs.statSync(`${absTarget}.js`).isFile()) {
      return `${absTarget}.js`;
    }
    return null;
  }

  function visit(absFile) {
    const resolved = resolveModuleFile(absFile);
    if (!resolved) {
      broken.push({ from: '<entrypoint>', spec: path.relative(repoRoot, absFile).replace(/\\/g, '/') });
      return;
    }
    const rel = path.relative(repoRoot, resolved).replace(/\\/g, '/');
    if (visited.has(rel)) return;
    visited.add(rel);

    const src = stripJsComments(fs.readFileSync(resolved, 'utf8'));
    const specs = [
      ...[...src.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g)].map((m) => m[1]),
      ...[...src.matchAll(/\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)].map((m) => m[1]),
    ];
    for (const spec of specs) {
      const target = resolveModuleFile(path.resolve(path.dirname(resolved), spec));
      if (!target) {
        broken.push({ from: rel, spec });
      } else {
        visit(target);
      }
    }
  }

  visit(startAbs);
  return { files: [...visited].sort(), broken };
}

/**
 * Strips inline YAML `# ...` comments outside quotes.
 */
function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '\'' || ch === '"') {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Parses `.github/filters.yaml` into a map of filterName -> array of pattern strings.
 */
export function parseFiltersYaml(yamlText) {
  const filters = {};
  let current = null;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const line = stripYamlComment(rawLine.replace(/\r$/, '')).trimEnd();
    if (!line.trim()) continue;
    const keyMatch = line.match(/^([a-zA-Z0-9_-]+):\s*$/);
    if (keyMatch) {
      current = keyMatch[1];
      filters[current] = [];
      continue;
    }
    const itemMatch = line.match(/^\s*-\s*(['"]?)([^'"]+)\1\s*$/);
    if (itemMatch && current) {
      filters[current].push(itemMatch[2].trim());
    }
  }
  return filters;
}

/**
 * Simple glob matcher supporting `**`, `*`, negation `!`, and Windows `\` normalization.
 */
export function matchesFilterPatterns(relPath, patterns) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  let matched = false;
  for (const raw of patterns) {
    const negated = raw.startsWith('!');
    const pat = (negated ? raw.slice(1) : raw).replace(/\\/g, '/');
    const regexStr =
      '^' +
      pat
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\//g, '(?:.*/)?')
        .replace(/\*\*/g, '.*')
        .replace(/\*/g, '[^/]*') +
      '$';
    const re = new RegExp(regexStr);
    if (re.test(norm)) {
      matched = !negated;
    }
  }
  return matched;
}

/**
 * Pure contract checker: Design System tokens vs layout.tsx and globals.css.
 */
export function checkDesignSystemSync({ designSystemText, layoutText, globalsCssText }) {
  const issues = [];
  for (const fontVar of ['--font-sans', '--font-serif', '--font-display']) {
    if (designSystemText !== null && !designSystemText.includes(fontVar)) {
      issues.push(`DESIGN_SYSTEM.md missing ${fontVar}`);
    }
    if (!layoutText.includes(fontVar)) issues.push(`layout.tsx missing ${fontVar}`);
  }
  for (const colorVar of ['--background', '--foreground', '--primary', '--accent', '--border']) {
    if (designSystemText !== null && !designSystemText.includes(colorVar)) {
      issues.push(`DESIGN_SYSTEM.md missing ${colorVar}`);
    }
    if (!globalsCssText.includes(`${colorVar}:`)) issues.push(`globals.css missing ${colorVar}`);
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Pure contract checker: ExperienceState.scores & GAME_PHASES vs StateBridge.tsx.
 * Strictly checks EVERY `scores: { ... }` literal in StateBridge.tsx (not anywhere in the file).
 */
export function checkStateBridgeSync({ experienceStoreText, gameTypesText, stateBridgeText }) {
  const issues = [];
  const scoresBlock = experienceStoreText.match(/scores:\s*\{([\s\S]*?)\}/);
  const scoreKeys = scoresBlock
    ? [...scoresBlock[1].matchAll(/([a-zA-Z0-9_]+)\s*:\s*number/g)].map((m) => m[1])
    : [];
  if (scoreKeys.length === 0) issues.push('Could not parse ExperienceState.scores keys');

  const bridgeScoreBlocks = [...stateBridgeText.matchAll(/scores:\s*\{([^}]*)\}/g)];
  if (bridgeScoreBlocks.length === 0) {
    issues.push('StateBridge.tsx has no `scores: { ... }` initializer block');
  } else {
    bridgeScoreBlocks.forEach((m, idx) => {
      const body = m[1];
      for (const k of scoreKeys) {
        if (!new RegExp(`\\b${k}\\s*:`).test(body)) {
          issues.push(`StateBridge.tsx scores block #${idx + 1} missing score key \`${k}\``);
        }
      }
    });
  }

  // Also verify GAME_PHASES sync
  const phasesBlock = gameTypesText.match(/GAME_PHASES\s*=\s*\{([\s\S]*?)\}/);
  const phaseKeys = phasesBlock
    ? [...phasesBlock[1].matchAll(/([A-Z0-9_]+)\s*:/g)].map((m) => m[1])
    : [];
  if (phaseKeys.length === 0) {
    issues.push('Could not parse GAME_PHASES keys');
  } else if (!stateBridgeText.includes('Object.values(GAME_PHASES)')) {
    for (const pk of phaseKeys) {
      if (!stateBridgeText.includes(`GAME_PHASES.${pk}`)) {
        issues.push(`StateBridge.tsx does not reference GAME_PHASES.${pk} or Object.values(GAME_PHASES)`);
      }
    }
  }
  if (!stateBridgeText.includes('GAME_PHASES.HUB')) {
    issues.push('StateBridge.tsx missing GAME_PHASES.HUB reference');
  }

  return { ok: issues.length === 0, scoreKeys, phaseKeys, issues };
}

/**
 * Pure contract checker: Lambda Dockerfile ARM64 multi-stage & private git dep rewrite.
 */
export function checkDockerfileInvariants(name, dockerfileText) {
  const issues = [];
  if (!/FROM\s+--platform=\$BUILDPLATFORM\b/i.test(dockerfileText)) {
    issues.push(`${name}: missing --platform=$BUILDPLATFORM multi-stage builder`);
  }
  if (/git config\b/i.test(dockerfileText) && !/git config --global --add\b/i.test(dockerfileText)) {
    issues.push(`${name}: uses git config without --add (risks overwriting SSH->HTTPS rule)`);
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Polarity-aware Tier 2 guardrail coverage checks (rejects reversed/harmful advice!).
 */
export function evaluateCoverageRules(allText) {
  const coverageChecks = [
    {
      id: 'tooling:coverage-powershell-and-search',
      name: 'Polarity-verified PowerShell 5.1 & scoped search guardrails (PS-01, PS-02)',
      required: [
        [/powershell\s*5\.1/i, 'specifies Windows PowerShell 5.1'],
        [/(?:never|do not|don't|instead of|avoid)[^\n]*&&/i, 'explicitly prohibits bash `&&` chaining'],
        [/\$lastexitcode/i, 'prescribes `;` with `$LASTEXITCODE`'],
        [/(?:never|avoid|do not|scope)[^\n]*(?:get-childitem|recursive)[^\n]*(?:node_modules|\.next|source)/i, 'prohibits unfiltered recursive scans over `node_modules`/`.next`'],
      ],
    },
    {
      id: 'tooling:coverage-lint-cwd-vitest',
      name: 'Polarity-verified lint CWD, CRLF, backend script CWD & single-file Vitest guardrails (LINT-01, LINT-02, BE-01, BE-02)',
      required: [
        [/(?:never|do not|don't|avoid)[^\n]*`?npx eslint[^\n]*root/i, 'prohibits running `npx eslint` from repo root'],
        [/\.gitattributes[^\n]*eol=lf|eol=lf[^\n]*\.gitattributes/i, 'documents `.gitattributes` `eol=lf` + Windows CRLF/LF convention'],
        [/(?:backend\/`?\s*as\s*cwd|from\s+`?backend\/`?|push-location\s+backend)[^\n]*(?:dotenv|cleanup_db|scripts)/i, 'requires running `backend/scripts/*.js` from `backend/` CWD for `dotenv`'],
        [/(?:avoid|never|do not|don't)[^\n]*npm test -- <file>/i, 'prohibits `npm test -- <file>`'],
        [/npx vitest run <file>/i, 'prescribes `npx vitest run <file>`'],
      ],
    },
    {
      id: 'tooling:coverage-frontend-contracts',
      name: 'Polarity-verified Frontend Design System, StateBridge, React 19 & Playwright guardrails (FE-01, FE-02)',
      required: [
        [/(?:read|check)[^\n]*frontend[\\/]design_system\.md/i, 'requires reading `frontend/DESIGN_SYSTEM.md`'],
        [/(?:update|lockstep)[^\n]*statebridge\.tsx/i, 'requires updating `StateBridge.tsx` in lockstep'],
        [/(?:avoid|never|do not|don't)[^\n]*(?:setstate|set-state-in-effect)/i, 'prohibits synchronous `setState` inside `useEffect`'],
        [/--workers=1/i, 'prescribes Playwright `--workers=1`'],
      ],
    },
    {
      id: 'tooling:coverage-ci-docker-aws',
      name: 'Polarity-verified CI filters.yaml, ARM64 Docker, AWS CLI & Terragrunt guardrails (CI-01, DOCKER-01, AWS-01)',
      required: [
        [/(?:update|sync)[^\n]*\.github\/filters\.yaml/i, 'requires syncing `.github/filters.yaml` with Lambda imports'],
        [/--platform=\$buildplatform/i, 'requires `--platform=$BUILDPLATFORM` for ARM64 builds'],
        [/git config --global --add/i, 'requires `git config --global --add` for private `letterboxd-scraper-engine`'],
        [/(?:always|include|pass)[^\n]*--no-cli-pager/i, 'requires `--no-cli-pager` on AWS CLI commands'],
        [/(?:always|explicit)[^\n]*--region/i, 'requires explicit `--region` on AWS CLI commands'],
        [/(?:films-dev|userjobs-dev)[^\n]*(?:never|not)[^\n]*(?:films|userjobs)/i, 'requires env-suffixed tables (`Films-dev`/`UserJobs-dev`) and prohibits bare names'],
        [/(?:never|do not|don't|forbid)[^\n]*terragrunt run-all/i, 'explicitly prohibits `terragrunt run-all`'],
      ],
    },
    {
      id: 'tooling:coverage-public-repo-security',
      name: 'Polarity-verified Public repo secret hygiene & unscrubbed branch guardrails (SEC-01)',
      required: [
        [/public\s+repo(?:sitory)?/i, 'explicitly warns repository is PUBLIC'],
        [/(?:never|do not|don't|forbid)[^\n]*(?:hardcode|commit)[^\n]*(?:12-digit|aws account|account id)/i, 'explicitly prohibits hardcoding AWS account IDs'],
        [/(?:never|do not|don't|forbid)[^\n]*push[^\n]*(?:backup|unscrubbed)/i, 'explicitly prohibits pushing `backup*`/`unscrubbed*` branches'],
        [/(?:never|preserve|require)[^\n]*signing_secret|signing_secret[^\n]*(?:fail-closed|never)/i, 'preserves fail-closed `SIGNING_SECRET` validation'],
      ],
    },
  ];

  return coverageChecks.map((chk) => {
    const missing = [];
    for (const [re, desc] of chk.required) {
      if (!re.test(allText)) missing.push(desc);
    }
    return {
      id: chk.id,
      name: chk.name,
      passed: missing.length === 0,
      details:
        missing.length === 0
          ? `All ${chk.required.length} polarity-checked guardrails verified.`
          : `Missing: ${missing.join('; ')}`,
    };
  });
}

/**
 * Discovers installed LLM CLI binaries (`claude`, `codex`, `gemini`) cleanly on Windows & POSIX:
 * 1. Env override (`CLAUDE_BIN`, `CODEX_BIN`, `GEMINI_BIN`)
 * 2. VS Code extension native `.exe` binaries on Windows (avoids `.cmd` shell issues!)
 * 3. PATH lookup via `where.exe` / `which` (preferring `.exe` over `.cmd`)
 */
export function discoverCliBinary(provider, env = process.env, homeDir = os.homedir()) {
  const key = `${String(provider || '').toUpperCase()}_BIN`;
  if (env[key] && fs.existsSync(env[key])) {
    return { found: true, path: env[key], source: `env:${key}` };
  }

  // Check native Windows binaries bundled in VS Code extensions
  if (process.platform === 'win32') {
    const extRoot = path.join(homeDir, '.vscode', 'extensions');
    if (fs.existsSync(extRoot)) {
      const entries = fs
        .readdirSync(extRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort()
        .reverse();

      for (const dirName of entries) {
        if (provider === 'claude' && dirName.startsWith('anthropic.claude-code-')) {
          const cand = path.join(extRoot, dirName, 'resources', 'native-binary', 'claude.exe');
          if (fs.existsSync(cand)) return { found: true, path: cand, source: 'vscode-extension' };
        }
        if (provider === 'codex' && dirName.startsWith('openai.chatgpt-')) {
          const cand = path.join(extRoot, dirName, 'bin', 'windows-x86_64', 'codex.exe');
          if (fs.existsSync(cand)) return { found: true, path: cand, source: 'vscode-extension' };
        }
      }
    }
  }

  // Fallback to PATH lookup
  try {
    const finder = process.platform === 'win32' ? 'where.exe' : 'which';
    const raw = execFileSync(finder, [provider], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const candidates = raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && fs.existsSync(s));
    if (candidates.length > 0) {
      const preferred = candidates.find((c) => /\.exe$/i.test(c)) || candidates[0];
      return { found: true, path: preferred, source: 'PATH' };
    }
  } catch {
    // not found on PATH
  }

  return { found: false, path: null, source: 'not-found' };
}

/**
 * Loads all agent instruction files in the workspace (AGENTS.md, CLAUDE.md, .agent/rules/**, .agent/workflows/**).
 */
export function loadAgentDocs(repoRoot) {
  const docs = [];
  const addIfExists = (rel) => {
    const full = path.join(repoRoot, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      docs.push({ rel: rel.replace(/\\/g, '/'), content: fs.readFileSync(full, 'utf8') });
    }
  };
  addIfExists('AGENTS.md');
  addIfExists('CLAUDE.md');

  for (const sub of ['.agent/rules', '.agent/workflows']) {
    const dir = path.join(repoRoot, sub);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith('.md')) {
        addIfExists(`${sub}/${ent.name}`);
      }
    }
  }
  return docs;
}
