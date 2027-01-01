import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

interface VerifyCheck {
  id: string;
  domain: string;
  name: string;
  status: string;
  command: string;
  detail: string;
}

interface VerifyReport {
  base: string | null;
  files: string[];
  domains: string[];
  checks: VerifyCheck[];
  ciRequired: Array<{ domain: string; check: string; reason: string }>;
  notes: string[];
  verdict: string;
}

function runVerify(args: string[]): VerifyReport {
  const stdout = execFileSync(process.execPath, ['scripts/verify.mjs', ...args], {
    encoding: 'utf8',
  });
  return JSON.parse(stdout) as VerifyReport;
}

describe('scripts/verify.mjs harness', () => {
  it('plans web-unit and web-e2e only for UI files', () => {
    const report = runVerify(['--plan', '--json', '--files', 'src/view/Row.tsx']);
    expect(report.verdict).toBe('PLAN');
    expect(report.domains).toEqual(['web-unit', 'web-e2e']);
    expect(report.domains).not.toContain('ios');
    expect(report.domains).not.toContain('desktop');
    expect(report.domains).not.toContain('server');
  });

  it('plans ios bridge check and swift test or CI-REQUIRED for iOS files', () => {
    const report = runVerify([
      '--plan',
      '--json',
      '--files',
      'ios/ListikPencil.swiftpm/Sources/BridgeProtocol.swift',
    ]);
    expect(report.domains).toContain('ios');
    expect(report.checks.some((c) => c.command.includes('pencilkit-bridge'))).toBe(true);
    const swiftCheck = report.checks.find((c) => c.id === 'ios:swift-test');
    expect(swiftCheck).toBeDefined();
    expect(['PLANNED', 'CI-REQUIRED']).toContain(swiftCheck?.status);
  });

  it('plans server domain for server files', () => {
    const report = runVerify(['--plan', '--json', '--files', 'server/index.js']);
    expect(report.domains).toContain('server');
    expect(report.checks.some((c) => c.command.includes('tests/server.test.ts'))).toBe(true);
    expect(report.ciRequired.some((c) => c.check.includes('server.yml'))).toBe(true);
  });

  it('plans desktop policy tests for desktop files', () => {
    const report = runVerify(['--plan', '--json', '--files', 'desktop/main.cjs']);
    expect(report.domains).toContain('desktop');
    expect(report.checks.some((c) => c.command.includes('desktop/tests/policy.test.cjs'))).toBe(true);
  });

  it('includes mcp domain when shared model files change', () => {
    const report = runVerify(['--plan', '--json', '--files', 'src/model/doc.ts']);
    expect(report.domains).toContain('web-unit');
    expect(report.domains).toContain('web-e2e');
    expect(report.domains).toContain('mcp');
  });

  it('plans docs only without web-e2e for AGENTS.md', () => {
    const report = runVerify(['--plan', '--json', '--files', 'AGENTS.md']);
    expect(report.domains).toEqual(['docs']);
    expect(report.domains).not.toContain('web-e2e');
    expect(report.checks.filter((c) => c.domain !== 'structural')).toEqual([]);
  });

  it('marks web-e2e checks as SKIPPED (--fast) in fast mode', () => {
    const report = runVerify(['--fast', '--plan', '--json', '--files', 'src/view/Row.tsx']);
    const e2eChecks = report.checks.filter((c) => c.domain === 'web-e2e');
    expect(e2eChecks.length).toBeGreaterThan(0);
    for (const check of e2eChecks) {
      expect(check.status).toBe('SKIPPED (--fast)');
    }
  });

  it('passes structural-only check on the current repository', () => {
    const report = runVerify(['--structural-only', '--no-version-check', '--json']);
    expect(report.verdict).toBe('PASS');
    const failed = report.checks.filter((c) => c.status === 'FAIL');
    expect(failed).toEqual([]);
  });
});
