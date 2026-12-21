import { describe, expect, it } from 'vitest';

import ci from '../../.github/workflows/ci.yml?raw';
import pages from '../../.github/workflows/pages.yml?raw';
import release from '../../.github/workflows/release.yml?raw';
import { scripts } from '../../package.json';

// Follow the project's chained pnpm scripts so nested checks count too.
function commands(script: string): string[] {
  return script.split(' && ').flatMap((step) => {
    const name = step.match(/^pnpm ([\w:-]+)$/)?.[1];
    return name && Object.hasOwn(scripts, name)
      ? commands(scripts[name as keyof typeof scripts])
      : [step];
  });
}

describe('TC-CM-005 validation work per job', () => {
  it('checks traceability early and keeps one type check, coverage run and both builds', () => {
    const steps = commands(scripts.validate);
    expect(steps[0]).toBe(scripts['requirements:check']);
    for (const step of [
      scripts.typecheck,
      scripts['test:coverage'],
      'vite build',
      'vite build --config vite.offline.config.ts',
    ]) {
      expect(steps.filter((value) => value === step)).toHaveLength(1);
    }
    expect(steps.indexOf(scripts.typecheck)).toBeLessThan(steps.indexOf('vite build'));
  });

  it.each(['build', 'build:offline'] as const)('keeps %s safe on its own', (name) => {
    expect(commands(scripts[name])[0]).toBe(scripts.typecheck);
  });

  it.each([
    ['CI', ci, 2],
    ['Pages', pages, 1],
    ['Release', release, 1],
  ] as const)('avoids repeating completed validation work in %s jobs', (_, workflow, count) => {
    const jobs = workflow.split(/^ {2}[\w-]+:\s*$/m).filter((job) => job.includes('pnpm validate'));
    expect(jobs).toHaveLength(count);
    for (const job of jobs) {
      expect(job).not.toMatch(/pnpm (?:build|typecheck|test:coverage)\b/);
    }
  });
});
