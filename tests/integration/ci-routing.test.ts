import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';

import ci from '../../.github/workflows/ci.yml?raw';

const families = ['agent', 'bugfix', 'codex', 'feat', 'feature', 'features', 'fix', 'topic'];
const workflow = ci.replaceAll('\r\n', '\n');
const push = workflow.match(/^ {2}push:\n {4}branches:\n((?: {6}- .+\n)+)/m)?.[1] ?? '';
const filters = push
  .trimEnd()
  .split('\n')
  .map((line) => line.trim().slice(2).replaceAll("'", ''));

describe('TC-CM-004 CI event routing', () => {
  it.each(['main', ...families.map((family) => `${family}/work/check`)])(
    'matches %s exactly once on push',
    (branch) => {
      expect(filters.filter((pattern) => posix.matchesGlob(branch, pattern))).toHaveLength(1);
    },
  );

  it('excludes tag pushes and unrelated branches', () => {
    expect(workflow).not.toMatch(/^ {4}tags(?:-ignore)?:/m);
    expect(filters.toSorted()).toEqual(['main', ...families.map((name) => `${name}/**`)].sort());
    for (const branch of ['other/work', 'feature-old/work', 'work/fix/task']) {
      expect(filters.some((pattern) => posix.matchesGlob(branch, pattern))).toBe(false);
    }
  });

  it('retains pull requests targeting main and manual dispatch', () => {
    expect(workflow).toContain(
      '  pull_request:\n    branches:\n      - main\n  workflow_dispatch:\n',
    );
  });
});
