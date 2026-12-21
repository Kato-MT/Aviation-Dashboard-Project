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

it('TC-STR-009 keeps a missing heartbeat visible even while telemetry arrives', () => {
  const monitor = new StreamHealthMonitor({ staleAfterMs: 1000, disconnectedAfterMs: 3000 });
  monitor.observe(heartbeat('alpha', 0), 0);
  monitor.observe(
    {
      protocolVersion: STREAM_PROTOCOL_VERSION,
      type: 'telemetry',
      sourceId: 'alpha',
      sequence: 1,
      timestamp: new Date(950).toISOString(),
      measurements: { airspeed: 120 },
      qualityFlags: [],
    },
    950,
  );

  expect(monitor.snapshot(999)[0]?.status).toBe('healthy');
  expect(monitor.snapshot(1000)[0]).toMatchObject({ status: 'stale', heartbeatAgeMs: 1000 });
  expect(monitor.observe(heartbeat('alpha', 2), 1100)).toMatchObject({
    status: 'healthy',
    heartbeatAgeMs: 0,
  });
  expect(monitor.snapshot(4100)[0]?.status).toBe('disconnected');
});

it('preserves an explicit stream ending and its last health evidence through silence', () => {
  const monitor = new StreamHealthMonitor();
  monitor.observe(
    { ...heartbeat('alpha', 4), status: 'degraded', queueDepth: 7, droppedMessages: 2 },
    0,
  );
  monitor.observe(
    {
      protocolVersion: STREAM_PROTOCOL_VERSION,
      type: 'end',
      sourceId: 'alpha',
      sequence: 5,
      timestamp: new Date(500).toISOString(),
      reason: 'source_error',
      finalSequence: 5,
    },
    500,
  );
  monitor.observe(heartbeat('bravo', 0), 500);

  const states = monitor.snapshot(60000);
  expect(states.find((source) => source.sourceId === 'alpha')).toMatchObject({
    status: 'ended',
    receivedMessages: 2,
    lastSequence: 5,
    remoteQueueDepth: 7,
    remoteDroppedMessages: 2,
  });
  expect(states.find((source) => source.sourceId === 'bravo')?.status).toBe('disconnected');
});
