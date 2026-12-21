import { spawnSync } from 'node:child_process';
import { it, expect } from 'vitest';

function runSimulator(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'simulator/server.ts', ...args], {
    encoding: 'utf8',
    timeout: 10000,
  });
}

it('reports actionable command-line errors before opening a simulator listener', () => {
  const result = runSimulator('--samples', '1.5');
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('--samples must be an integer');
  expect(result.stderr).toContain('--help');
  expect(result.stdout).not.toContain('listening');
  const help = runSimulator('--help');
  expect(help.status).toBe(0);
  expect(help.stdout).toContain('--samples');
  expect(help.stdout).not.toContain('listening');
}, 25000);
