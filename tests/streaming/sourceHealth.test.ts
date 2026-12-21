import { expect, it } from 'vitest';
import { StreamHealthMonitor } from '../../src/streaming/health';
import { STREAM_PROTOCOL_VERSION, type HeartbeatMessage } from '../../src/streaming/protocol';

function heartbeat(sourceId: string, sequence: number): HeartbeatMessage {
  return {
    protocolVersion: STREAM_PROTOCOL_VERSION,
    type: 'heartbeat',
    sourceId,
    sequence,
    timestamp: new Date(sequence * 1000).toISOString(),
    uptimeMs: sequence * 1000,
    status: 'nominal',
    queueDepth: 0,
    droppedMessages: 0,
  };
}

it('TC-STR-004 isolates sequence gaps and heartbeat ages across interleaved sources', () => {
  const monitor = new StreamHealthMonitor({ staleAfterMs: 1000, disconnectedAfterMs: 3000 });
  monitor.observe(heartbeat('alpha', 10), 0);
  monitor.observe(heartbeat('bravo', 10), 100);
  monitor.observe(heartbeat('alpha', 13), 200);
  monitor.observe(heartbeat('bravo', 11), 900);

  expect(monitor.snapshot(1200)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sourceId: 'alpha',
        lastSequence: 13,
        missingMessages: 2,
        duplicateMessages: 0,
        heartbeatAgeMs: 1000,
        status: 'stale',
      }),
      expect.objectContaining({
        sourceId: 'bravo',
        lastSequence: 11,
        missingMessages: 0,
        outOfOrderMessages: 0,
        heartbeatAgeMs: 300,
        status: 'healthy',
      }),
    ]),
  );
});
