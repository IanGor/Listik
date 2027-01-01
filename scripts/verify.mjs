#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const AGENTS_MAX_BYTES = 8000;
const LINK_CHECK_DOCS = [
  'AGENTS.md',
  'docs/USER-SCENARIOS.md',
  'docs/INVARIANTS.md',
  'PRODUCT.md',
];
const FORBIDDEN_GIT_PATTERNS = [
  /^dist\//,
  /^dist-e2e\//,
  /^test-results\//,
  /^Listik\.ipa$/,
  /^ListikPencil\.swiftpm\.zip$/,
];

function parseArgs(argv) {
  const opts = {
    base: null,
    files: null,
    plan: false,
    json: false,
    fast: false,
    full: false,
    structuralOnly: false,
    noVersionCheck: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') {
      opts.base = argv[++i] ?? null;
    } else if (arg.startsWith('--base=')) {
      opts.base = arg.slice('--base='.length);
    } else if (arg === '--files') {
      opts.files = splitFiles(argv[++i] ?? '');
    } else if (arg.startsWith('--files=')) {
      opts.files = splitFiles(arg.slice('--files='.length));
    } else if (arg === '--plan') {
      opts.plan = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--fast') {
      opts.fast = true;
    } else if (arg === '--full') {
      opts.full = true;
    } else if (arg === '--structural-only') {
      opts.structuralOnly = true;
    } else if (arg === '--no-version-check') {
      opts.noVersionCheck = true;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return opts;
}

function splitFiles(raw) {
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean);
}

function printUsage() {
  console.log(`Usage: node scripts/verify.mjs [options]

Options:
  --base <ref>         Base git ref for diff (default: origin/master if present, else HEAD)
  --files <a,b,c>      Explicit comma-separated changed file list
  --plan               Print verification plan without running commands
  --json               Output machine-readable JSON
  --fast               Skip Playwright E2E and production build (marks PARTIAL)
  --full               Force web-unit, web-e2e (minimal + minimal-pwa), build, and desktop checks
  --structural-only    Run structural checks only (CI-safe without full git history)
  --no-version-check   Skip version bump check against base (parity check still runs)`);
}

function runGit(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function refExists(ref) {
  return runGit(['rev-parse', '--verify', '--quiet', ref]).status === 0;
}

function resolveBase(requested) {
  if (requested) return requested;
  if (refExists('origin/master')) return 'origin/master';
  if (refExists('HEAD')) return 'HEAD';
  return null;
}

function detectChangedFiles(opts, base) {
  if (opts.files !== null) {
    return [...new Set(opts.files)].sort();
  }
  const files = new Set();
  if (base && refExists(base)) {
    const diffRange = runGit(['diff', '--name-only', '--diff-filter=ACMRTUD', `${base}...HEAD`]);
    if (diffRange.status === 0) {
      for (const line of diffRange.stdout.split('\n')) {
        if (line.trim()) files.add(line.trim());
      }
    }
  }
  const working = runGit(['diff', '--name-only', '--diff-filter=ACMRTUD', 'HEAD']);
  if (working.status === 0) {
    for (const line of working.stdout.split('\n')) {
      if (line.trim()) files.add(line.trim());
    }
  }
  const untracked = runGit(['ls-files', '--others', '--exclude-standard']);
  if (untracked.status === 0) {
    for (const line of untracked.stdout.split('\n')) {
      if (line.trim()) files.add(line.trim());
    }
  }
  return [...files].sort();
}

function readJson(relPath) {
  const full = path.join(ROOT, relPath);
  if (!existsSync(full)) return null;
  return JSON.parse(readFileSync(full, 'utf8'));
}

function readJsonFromGit(ref, relPath) {
  if (!ref) return null;
  const res = runGit(['show', `${ref}:${relPath}`]);
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout);
  } catch {
    return null;
  }
}

function hasBinary(name) {
  const pathEnv = process.env.PATH ?? '';
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        // Ignore missing or non-executable entries.
      }
    }
  }
  return false;
}

function stripMarkdownCode(markdown) {
  // Remove fenced code blocks first, then inline code spans.
  const withoutFences = markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '');
  return withoutFences.replace(/`[^`\n]*`/g, '');
}

function extractMarkdownLinks(markdown) {
  const cleaned = stripMarkdownCode(markdown);
  const links = [];
  const regex = /\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const raw = match[1].trim();
    const withoutTitle = raw.split(/\s+/)[0].replace(/^<|>$/g, '');
    if (withoutTitle) links.push(withoutTitle);
  }
  return links;
}

function getStepBlock(yaml, stepName) {
  const lines = yaml.split('\n');
  const needle = `- name: ${stepName}`;
  const start = lines.findIndex((line) => line.trim() === needle);
  if (start === -1) return null;
  const indent = lines[start].search(/\S/);
  const block = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      block.push(line);
      continue;
    }
    const curIndent = line.search(/\S/);
    if (curIndent <= indent && line.trim().startsWith('- ')) break;
    if (curIndent < indent) break;
    block.push(line);
  }
  return block.join('\n');
}

function getJobBlock(yaml, jobName) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^  ${jobName}:\\s*$`).test(line));
  if (start === -1) return null;
  const block = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      block.push(line);
      continue;
    }
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(line) || /^\S/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function hasPrGuard(block) {
  return Boolean(block && /if:.*github\.event_name\s*!=\s*['"]pull_request['"]/.test(block));
}

function checkManifestParity(pkgPath, lockPath) {
  const pkg = readJson(pkgPath);
  const lock = readJson(lockPath);
  if (!pkg || !lock) {
    return {
      ok: false,
      detail: `Missing ${!pkg ? pkgPath : lockPath}`,
    };
  }
  const rootLockVersion = lock.packages?.['']?.version;
  if (pkg.version !== lock.version || pkg.version !== rootLockVersion) {
    return {
      ok: false,
      detail: `${pkgPath}=${pkg.version}, ${lockPath}.version=${lock.version}, packages[""]=${rootLockVersion}`,
    };
  }
  return { ok: true, detail: `v${pkg.version}` };
}

function runStructuralChecks(files, base, opts) {
  const results = [];
  const add = (id, name, ok, detail) => {
    results.push({
      id,
      domain: 'structural',
      name,
      status: ok ? 'PASS' : 'FAIL',
      durationMs: 0,
      command: 'internal',
      detail,
    });
  };

  // 1. Root manifest version parity.
  const rootParity = checkManifestParity('package.json', 'package-lock.json');
  add('struct:root-version-parity', 'Root package.json/package-lock.json version parity', rootParity.ok, rootParity.detail);

  // 2. Subpackage manifest parity if touched.
  if (files.some((f) => f === 'desktop/package.json' || f === 'desktop/package-lock.json')) {
    const p = checkManifestParity('desktop/package.json', 'desktop/package-lock.json');
    add('struct:desktop-version-parity', 'Desktop manifest version parity', p.ok, p.detail);
  }
  if (files.some((f) => f === 'mcp/package.json' || f === 'mcp/package-lock.json')) {
    const p = checkManifestParity('mcp/package.json', 'mcp/package-lock.json');
    add('struct:mcp-version-parity', 'MCP manifest version parity', p.ok, p.detail);
  }

  // 3. Version bump vs base.
  const relevantForVersion = files.some((f) => !f.startsWith('docs/tasks/'));
  if (!opts.noVersionCheck && !opts.structuralOnly && relevantForVersion && base) {
    const basePkg = readJsonFromGit(base, 'package.json');
    const curPkg = readJson('package.json');
    if (basePkg && curPkg) {
      const bumped = curPkg.version !== basePkg.version;
      add(
        'struct:version-bumped',
        `Version bumped vs ${base}`,
        bumped,
        bumped
          ? `${basePkg.version} -> ${curPkg.version}`
          : `Still ${curPkg.version}. Run: npm version patch --no-git-tag-version`,
      );
    }
  }

  // 4. CLAUDE.md removed.
  const claudeExists = existsSync(path.join(ROOT, 'CLAUDE.md'));
  add('struct:no-claude-md', 'CLAUDE.md is absent', !claudeExists, claudeExists ? 'CLAUDE.md must be removed' : 'absent');

  // 5. AGENTS.md byte budget.
  const agentsPath = path.join(ROOT, 'AGENTS.md');
  if (!existsSync(agentsPath)) {
    add('struct:agents-budget', `AGENTS.md <= ${AGENTS_MAX_BYTES} bytes`, false, 'AGENTS.md is missing');
  } else {
    const bytes = Buffer.byteLength(readFileSync(agentsPath, 'utf8'), 'utf8');
    add(
      'struct:agents-budget',
      `AGENTS.md <= ${AGENTS_MAX_BYTES} bytes`,
      bytes <= AGENTS_MAX_BYTES,
      `${bytes} bytes`,
    );
  }

  // 6. Local markdown links integrity.
  const brokenLinks = [];
  for (const docRel of LINK_CHECK_DOCS) {
    const docAbs = path.join(ROOT, docRel);
    if (!existsSync(docAbs)) {
      brokenLinks.push(`${docRel}: file missing`);
      continue;
    }
    const content = readFileSync(docAbs, 'utf8');
    for (const target of extractMarkdownLinks(content)) {
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const withoutAnchor = target.split('#')[0];
      if (!withoutAnchor) continue;
      let decoded = withoutAnchor;
      try {
        decoded = decodeURIComponent(withoutAnchor);
      } catch {
        // Keep raw target if not valid percent-encoding.
      }
      const resolved = path.resolve(path.dirname(docAbs), decoded);
      if (!existsSync(resolved)) {
        brokenLinks.push(`${docRel} -> ${target}`);
      }
    }
  }
  add(
    'struct:markdown-links',
    'Local markdown links in core docs',
    brokenLinks.length === 0,
    brokenLinks.length === 0 ? `${LINK_CHECK_DOCS.length} docs checked` : brokenLinks.join('; '),
  );

  // 7. CI workflow PR deploy guards.
  const workflowIssues = [];
  const checkWorkflow = (relPath, checks) => {
    const full = path.join(ROOT, relPath);
    if (!existsSync(full)) {
      workflowIssues.push(`${relPath} missing`);
      return;
    }
    const yaml = readFileSync(full, 'utf8');
    if (!/^\s*pull_request:/m.test(yaml)) {
      workflowIssues.push(`${relPath} missing pull_request trigger`);
    }
    for (const check of checks) {
      if (!check(yaml)) {
        workflowIssues.push(`${relPath}: missing PR guard on ${check.label}`);
      }
    }
  };

  const guardStep = (stepName, label) => {
    const fn = (yaml) => hasPrGuard(getStepBlock(yaml, stepName));
    fn.label = `step "${label}"`;
    return fn;
  };
  const guardJob = (jobName) => {
    const fn = (yaml) => hasPrGuard(getJobBlock(yaml, jobName));
    fn.label = `job "${jobName}"`;
    return fn;
  };

  checkWorkflow('.github/workflows/pages.yml', [
    guardStep('Upload artifact', 'upload-pages-artifact'),
    guardJob('deploy'),
  ]);
  // Accept upload-pages-artifact step whether named or matched by uses:.
  const pagesPath = path.join(ROOT, '.github/workflows/pages.yml');
  if (existsSync(pagesPath)) {
    const pagesYaml = readFileSync(pagesPath, 'utf8');
    const idx = workflowIssues.indexOf('.github/workflows/pages.yml: missing PR guard on step "upload-pages-artifact"');
    if (idx !== -1) {
      const uploadBlockMatch = pagesYaml.match(/-[^\n]*\n(?:[ \t]+[^\n]*\n)*?[ \t]+uses:\s*actions\/upload-pages-artifact@[^\n]*(?:\n[ \t]+[^\n]*)*?/);
      const lines = pagesYaml.split('\n');
      const usesLine = lines.findIndex((l) => l.includes('uses: actions/upload-pages-artifact@'));
      let hasGuard = false;
      if (usesLine !== -1) {
        for (let i = Math.max(0, usesLine - 3); i <= Math.min(lines.length - 1, usesLine + 4); i += 1) {
          if (/if:.*github\.event_name\s*!=\s*['"]pull_request['"]/.test(lines[i])) {
            hasGuard = true;
            break;
          }
          if (i > usesLine && /^\s*-\s+/.test(lines[i])) break;
        }
      }
      if (hasGuard || (uploadBlockMatch && hasPrGuard(uploadBlockMatch[0]))) {
        workflowIssues.splice(idx, 1);
      }
    }
  }
  checkWorkflow('.github/workflows/ios.yml', [
    guardStep('Publish rolling ipad-latest release', 'Publish rolling ipad-latest release'),
  ]);
  checkWorkflow('.github/workflows/server.yml', [
    guardJob('deploy'),
  ]);
  add(
    'struct:ci-pr-guards',
    'CI workflows guarded against deploy on pull_request',
    workflowIssues.length === 0,
    workflowIssues.length === 0 ? 'pages.yml, ios.yml, server.yml' : workflowIssues.join('; '),
  );

  // 8. ios/App/Info.plist sanity.
  const plistPath = path.join(ROOT, 'ios/App/Info.plist');
  let plistOk = false;
  let plistDetail = 'ios/App/Info.plist missing';
  if (existsSync(plistPath)) {
    const plist = readFileSync(plistPath, 'utf8');
    const missing = [];
    if (!plist.includes('<plist') || !plist.includes('</plist>')) missing.push('plist wrapper');
    if (!plist.includes('UILaunchScreen')) missing.push('UILaunchScreen');
    if (!plist.includes('NSAllowsLocalNetworking')) missing.push('NSAllowsLocalNetworking');
    plistOk = missing.length === 0;
    plistDetail = plistOk ? 'UILaunchScreen, NSAllowsLocalNetworking present' : `Missing: ${missing.join(', ')}`;
  }
  add('struct:ios-info-plist', 'ios/App/Info.plist valid and complete', plistOk, plistDetail);

  // 9. Forbidden artifacts not tracked in git.
  const tracked = runGit(['ls-files']);
  if (tracked.status !== 0) {
    add('struct:no-tracked-artifacts', 'No forbidden build artifacts in git index', false, 'git ls-files failed');
  } else {
    const bad = tracked.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && FORBIDDEN_GIT_PATTERNS.some((re) => re.test(l)));
    add(
      'struct:no-tracked-artifacts',
      'No forbidden build artifacts in git index',
      bad.length === 0,
      bad.length === 0 ? 'clean' : bad.join(', '),
    );
  }

  return results;
}

function packageDepsChanged(base) {
  if (!base || !refExists(base)) return false;
  const basePkg = readJsonFromGit(base, 'package.json');
  const curPkg = readJson('package.json');
  if (!basePkg || !curPkg) return false;
  return (
    JSON.stringify(basePkg.dependencies ?? {}) !== JSON.stringify(curPkg.dependencies ?? {}) ||
    JSON.stringify(basePkg.devDependencies ?? {}) !== JSON.stringify(curPkg.devDependencies ?? {})
  );
}

function matchesAny(files, predicate) {
  return files.some(predicate);
}

function buildPlan(files, base, opts) {
  const domains = new Set();
  const checks = [];
  const ciRequired = [];
  const notes = [];

  if (opts.structuralOnly) {
    return { domains: ['structural'], checks: [], ciRequired: [], notes };
  }

  const isWebUnit = matchesAny(
    files,
    (f) =>
      f.startsWith('src/') ||
      f.startsWith('tests/') ||
      f.startsWith('scripts/') ||
      f === 'package.json' ||
      f === 'package-lock.json' ||
      /^tsconfig.*\.json$/.test(f) ||
      f === 'vite.config.ts' ||
      f === 'playwright.config.ts' ||
      f.startsWith('e2e/') ||
      f === 'index.html' ||
      f.startsWith('public/'),
  );
  const depsChanged = files.includes('package.json') && packageDepsChanged(base);
  const isWebE2e =
    opts.full ||
    depsChanged ||
    matchesAny(
      files,
      (f) =>
        f.startsWith('src/') ||
        f === 'index.html' ||
        f.startsWith('public/') ||
        f === 'vite.config.ts' ||
        f === 'playwright.config.ts' ||
        f.startsWith('e2e/'),
    );
  const isServer = matchesAny(files, (f) => f.startsWith('server/'));
  const isIos = matchesAny(
    files,
    (f) =>
      f.startsWith('ios/') ||
      f === 'src/model/notebook.ts' ||
      f === 'src/view/WeeklyNotebook.tsx' ||
      f === 'tests/pencilkit-bridge.test.ts' ||
      f === 'e2e/pencilkit-bridge.spec.ts',
  );
  const isDesktop = opts.full || matchesAny(files, (f) => f.startsWith('desktop/'));
  const isMcpDirect = matchesAny(files, (f) => f.startsWith('mcp/'));
  const isMcpIndirect = matchesAny(
    files,
    (f) => f.startsWith('src/model/') || f.startsWith('src/sync/') || f === 'src/persist/serialize.ts',
  );
  const isWorkflows = matchesAny(files, (f) => f.startsWith('.github/workflows/'));
  const isDocs = matchesAny(
    files,
    (f) => f === 'AGENTS.md' || f.startsWith('docs/') || f === 'README.md' || f === 'PRODUCT.md' || f === 'DESIGN.md',
  );

  if (opts.full || isWebUnit) {
    domains.add('web-unit');
    checks.push({
      id: 'web-unit:typecheck',
      domain: 'web-unit',
      name: 'TypeScript check',
      command: 'npm run typecheck',
      cmd: 'npm',
      args: ['run', 'typecheck'],
    });
    checks.push({
      id: 'web-unit:vitest',
      domain: 'web-unit',
      name: 'Unit tests (Vitest)',
      command: 'npm test',
      cmd: 'npm',
      args: ['test'],
    });
  }

  if (isWebE2e) {
    domains.add('web-e2e');
    if (opts.fast) {
      checks.push({
        id: 'web-e2e:playwright',
        domain: 'web-e2e',
        name: 'Playwright (minimal + minimal-pwa)',
        command: 'npx playwright test --project=minimal --project=minimal-pwa',
        status: 'SKIPPED (--fast)',
        detail: 'Skipped by --fast',
      });
      checks.push({
        id: 'web-e2e:build',
        domain: 'web-e2e',
        name: 'Production build',
        command: 'npm run build',
        status: 'SKIPPED (--fast)',
        detail: 'Skipped by --fast',
      });
    } else {
      checks.push({
        id: 'web-e2e:playwright',
        domain: 'web-e2e',
        name: 'Playwright (minimal + minimal-pwa)',
        command: 'npx playwright test --project=minimal --project=minimal-pwa',
        cmd: 'npx',
        args: ['playwright', 'test', '--project=minimal', '--project=minimal-pwa'],
      });
      checks.push({
        id: 'web-e2e:build',
        domain: 'web-e2e',
        name: 'Production build',
        command: 'npm run build',
        cmd: 'npm',
        args: ['run', 'build'],
      });
    }
  }

  if (isServer) {
    domains.add('server');
    checks.push({
      id: 'server:tests',
      domain: 'server',
      name: 'Server and sync tests',
      command: 'npx vitest run tests/server.test.ts tests/sync.test.ts',
      cmd: 'npx',
      args: ['vitest', 'run', 'tests/server.test.ts', 'tests/sync.test.ts'],
    });
    const detail = 'Verify .github/workflows/server.yml on PR (tests without SSH deploy)';
    checks.push({
      id: 'server:ci',
      domain: 'server',
      name: 'Server workflow on PR',
      command: '.github/workflows/server.yml',
      status: 'CI-REQUIRED',
      detail,
    });
    ciRequired.push({ domain: 'server', check: '.github/workflows/server.yml', reason: detail });
  }

  if (isIos) {
    domains.add('ios');
    checks.push({
      id: 'ios:pencilkit-bridge-unit',
      domain: 'ios',
      name: 'PencilKit bridge unit test',
      command: 'npx vitest run tests/pencilkit-bridge.test.ts',
      cmd: 'npx',
      args: ['vitest', 'run', 'tests/pencilkit-bridge.test.ts'],
    });
    if (!isWebE2e) {
      if (opts.fast) {
        checks.push({
          id: 'ios:pencilkit-bridge-e2e',
          domain: 'ios',
          name: 'PencilKit bridge E2E',
          command: 'npx playwright test --project=minimal e2e/pencilkit-bridge.spec.ts',
          status: 'SKIPPED (--fast)',
          detail: 'Skipped by --fast',
        });
      } else {
        checks.push({
          id: 'ios:pencilkit-bridge-e2e',
          domain: 'ios',
          name: 'PencilKit bridge E2E',
          command: 'npx playwright test --project=minimal e2e/pencilkit-bridge.spec.ts',
          cmd: 'npx',
          args: ['playwright', 'test', '--project=minimal', 'e2e/pencilkit-bridge.spec.ts'],
        });
      }
    }
    if (hasBinary('swift')) {
      checks.push({
        id: 'ios:swift-test',
        domain: 'ios',
        name: 'Swift BridgeCore unit tests',
        command: 'swift test (cwd: ios/TestsPackage)',
        cmd: 'swift',
        args: ['test'],
        cwd: path.join(ROOT, 'ios/TestsPackage'),
      });
    } else {
      const detail = 'swift is not installed locally; verify .github/workflows/ios.yml on PR';
      checks.push({
        id: 'ios:swift-test',
        domain: 'ios',
        name: 'Swift BridgeCore unit tests',
        command: 'swift test (cwd: ios/TestsPackage)',
        status: 'CI-REQUIRED',
        detail,
      });
      ciRequired.push({ domain: 'ios', check: '.github/workflows/ios.yml', reason: detail });
    }
  }

  if (isDesktop) {
    domains.add('desktop');
    checks.push({
      id: 'desktop:policy',
      domain: 'desktop',
      name: 'Desktop URL policy tests',
      command: 'node --test desktop/tests/policy.test.cjs',
      cmd: 'node',
      args: ['--test', 'desktop/tests/policy.test.cjs'],
    });
    notes.push('Desktop GUI smoke requires a graphical session: node desktop/tests/run-smoke.cjs');
  }

  if (isMcpDirect || isMcpIndirect) {
    domains.add('mcp');
    const hasMcpModules = existsSync(path.join(ROOT, 'mcp/node_modules'));
    if (hasMcpModules) {
      checks.push({
        id: 'mcp:typecheck',
        domain: 'mcp',
        name: 'MCP typecheck',
        command: 'npm --prefix mcp run typecheck',
        cmd: 'npm',
        args: ['--prefix', 'mcp', 'run', 'typecheck'],
      });
      checks.push({
        id: 'mcp:test',
        domain: 'mcp',
        name: 'MCP unit tests',
        command: 'npm --prefix mcp test',
        cmd: 'npm',
        args: ['--prefix', 'mcp', 'test'],
      });
    } else if (isMcpDirect) {
      checks.push({
        id: 'mcp:deps',
        domain: 'mcp',
        name: 'MCP dependencies installed',
        command: 'npm --prefix mcp ci',
        status: 'FAIL',
        detail: 'mcp/node_modules is missing; run "npm --prefix mcp ci"',
      });
    } else {
      const detail = 'mcp/node_modules not installed locally; .github/workflows/mcp.yml verifies on PR';
      checks.push({
        id: 'mcp:ci',
        domain: 'mcp',
        name: 'MCP compatibility on PR',
        command: '.github/workflows/mcp.yml',
        status: 'CI-REQUIRED',
        detail,
      });
      ciRequired.push({ domain: 'mcp', check: '.github/workflows/mcp.yml', reason: detail });
    }
  }

  if (isWorkflows) {
    domains.add('workflows');
    checks.push({
      id: 'workflows:yaml-sanity',
      domain: 'workflows',
      name: 'GitHub Actions YAML sanity',
      command: 'internal (no tabs, has on:/jobs:)',
      internal: 'workflow-yaml',
    });
  }

  if (isDocs) {
    domains.add('docs');
  }

  return { domains: [...domains], checks, ciRequired, notes };
}

function runWorkflowYamlCheck() {
  const dir = path.join(ROOT, '.github/workflows');
  const issues = [];
  if (!existsSync(dir)) {
    return { ok: false, detail: '.github/workflows missing' };
  }
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
  for (const file of files) {
    const content = readFileSync(path.join(dir, file), 'utf8');
    if (content.includes('\t')) issues.push(`${file}: contains tab character`);
    if (!/^on:/m.test(content)) issues.push(`${file}: missing "on:"`);
    if (!/^jobs:/m.test(content)) issues.push(`${file}: missing "jobs:"`);
  }
  return {
    ok: issues.length === 0,
    detail: issues.length === 0 ? `${files.length} workflow files checked` : issues.join('; '),
  };
}

function computeVerdict(results, opts) {
  if (opts.plan) return 'PLAN';
  if (results.some((r) => r.status === 'FAIL')) return 'FAIL';
  if (opts.fast && results.some((r) => r.status === 'SKIPPED (--fast)')) return 'PARTIAL (--fast)';
  if (results.some((r) => r.status === 'CI-REQUIRED')) return 'PASS (CI-REQUIRED pending on PR)';
  return 'PASS';
}

function executeCheck(check, opts) {
  if (check.status) {
    return {
      id: check.id,
      domain: check.domain,
      name: check.name,
      status: check.status,
      durationMs: 0,
      command: check.command,
      detail: check.detail ?? '',
    };
  }
  if (opts.plan) {
    return {
      id: check.id,
      domain: check.domain,
      name: check.name,
      status: 'PLANNED',
      durationMs: 0,
      command: check.command,
      detail: '',
    };
  }
  const started = Date.now();
  if (check.internal === 'workflow-yaml') {
    const res = runWorkflowYamlCheck();
    return {
      id: check.id,
      domain: check.domain,
      name: check.name,
      status: res.ok ? 'PASS' : 'FAIL',
      durationMs: Date.now() - started,
      command: check.command,
      detail: res.detail,
    };
  }
  if (!opts.json) {
    console.log(`\n==> [${check.domain}] ${check.name}: ${check.command}`);
  }
  const res = spawnSync(check.cmd, check.args, {
    cwd: check.cwd ?? ROOT,
    stdio: opts.json ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  const ok = res.status === 0 && !res.error;
  let detail = '';
  if (!ok) {
    if (res.error) detail = res.error.message;
    else detail = `exit code ${res.status}`;
  }
  return {
    id: check.id,
    domain: check.domain,
    name: check.name,
    status: ok ? 'PASS' : 'FAIL',
    durationMs: Date.now() - started,
    command: check.command,
    detail,
  };
}

function formatReport(report) {
  const lines = [];
  lines.push(`Base: ${report.base ?? '(none)'}`);
  lines.push(`Changed files: ${report.files.length}`);
  lines.push(`Domains: ${report.domains.length ? report.domains.join(', ') : '(none)'}`);
  lines.push('');
  lines.push('STATUS              | DOMAIN     | TIME    | CHECK | DETAIL');
  lines.push('--------------------|------------|---------|-------|-------');
  for (const r of report.checks) {
    const status = r.status.padEnd(19);
    const domain = r.domain.padEnd(10);
    const time = `${r.durationMs}ms`.padEnd(7);
    lines.push(`${status} | ${domain} | ${time} | ${r.name}${r.detail ? ` | ${r.detail}` : ''}`);
  }
  if (report.ciRequired.length) {
    lines.push('');
    lines.push('CI-REQUIRED:');
    for (const item of report.ciRequired) {
      lines.push(`  - [${item.domain}] ${item.check}: ${item.reason}`);
    }
  }
  if (report.notes.length) {
    lines.push('');
    lines.push('Notes:');
    for (const note of report.notes) {
      lines.push(`  - ${note}`);
    }
  }
  lines.push('');
  lines.push(`VERDICT: ${report.verdict}`);
  return lines.join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const base = resolveBase(opts.base);
  const files = opts.structuralOnly ? [] : detectChangedFiles(opts, base);
  const plan = buildPlan(files, base, opts);
  const structuralResults = opts.plan
    ? [
        {
          id: 'struct:bundle',
          domain: 'structural',
          name: 'Structural checks (manifest parity, version bump, no CLAUDE.md, AGENTS.md budget, links, CI guards, Info.plist, git artifacts)',
          status: 'PLANNED',
          durationMs: 0,
          command: 'internal',
          detail: opts.noVersionCheck ? 'version bump skipped' : '',
        },
      ]
    : runStructuralChecks(files, base, opts);

  const checkResults = plan.checks.map((c) => executeCheck(c, opts));
  const allResults = [...structuralResults, ...checkResults];
  const verdict = computeVerdict(allResults, opts);
  const report = {
    base,
    files,
    domains: plan.domains,
    checks: allResults,
    ciRequired: plan.ciRequired,
    notes: plan.notes,
    verdict,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('\n' + formatReport(report));
  }

  process.exit(verdict === 'FAIL' ? 1 : 0);
}

main();
