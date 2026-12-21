import { expect, it } from 'vitest';
import { buildFaultPlan, parseSimulatorArgs } from '../../simulator/config';
import { CommunicationFaultInjector } from '../../src/streaming/faultInjection';
import { STREAM_PROTOCOL_VERSION, type TelemetryMessage } from '../../src/streaming/protocol';

function sample(sourceId: string, sequence: number): TelemetryMessage {
  return {
    protocolVersion: STREAM_PROTOCOL_VERSION,
    type: 'telemetry',
    sourceId,
    sequence,
    timestamp: new Date(sequence * 1000).toISOString(),
    measurements: { airspeed: 120 },
    qualityFlags: [],
  };
}

it('composes latency with seeded jitter only inside the simulator fault window', () => {
  function delays(seed: string) {
    const config = parseSimulatorArgs(['--seed', seed, '--faults', 'latency,jitter']);
    const injector = new CommunicationFaultInjector(buildFaultPlan(config));
    return Array.from(
      { length: 30 },
      (_, index) => injector.transform(sample('alpha', index)).deliveries[0]!.delayMs,
    );
  }
  const schedule = delays('42');
  expect(schedule.slice(0, 8)).toEqual(Array(8).fill(0));
  const active = schedule.slice(8, 29);
  expect(Math.min(...active)).toBeGreaterThanOrEqual(600);
  expect(Math.max(...active)).toBeLessThanOrEqual(950);
  expect(new Set(active).size).toBeGreaterThan(1);
  expect(schedule[29]).toBe(0);
  expect(delays('42')).toEqual(schedule);
  expect(delays('43')).not.toEqual(schedule);
});

it('TC-STR-008 reorders independent source pairs and flushes an unmatched sample exactly once', () => {
  const injector = new CommunicationFaultInjector({
    seed: 37,
    scenarios: [{ id: 'reorder', enabled: true, startAtMessage: 0 }],
  });
  const first = sample('alpha', 0);
  const pending = sample('bravo', 0);
  const second = sample('alpha', 1);
  expect(injector.transform(first).deliveries).toEqual([]);
  expect(injector.transform(pending).deliveries).toEqual([]);
  const pair = injector.transform(second).deliveries;
  expect(pair.map((entry) => entry.message)).toEqual([second, first]);
  expect(pair[0]!.delayMs).toBeLessThan(pair[1]!.delayMs);
  expect(injector.flush().map((entry) => entry.message)).toEqual([pending]);
  expect(injector.flush()).toEqual([]);
});
