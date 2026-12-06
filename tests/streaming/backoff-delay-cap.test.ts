import { expect, it } from 'vitest';

import { BoundedExponentialBackoff } from '../../src/streaming/backoff';

it.each([250, 250.5])('TC-STR-017 caps jittered reconnect delays at %s ms', (maximumDelayMs) => {
  const backoff = new BoundedExponentialBackoff({
    initialDelayMs: 100,
    maximumDelayMs,
    maximumAttempts: 4,
    jitterRatio: 0.2,
    random: () => 0.999,
  });

  expect(Array.from({ length: 5 }, () => backoff.nextDelay())).toEqual([120, 240, 250, 250, null]);
});
