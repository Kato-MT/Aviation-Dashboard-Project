import { expect, it, vi } from 'vitest';
import { BrowserDemoAdapter } from '../../src/streaming/browserDemoAdapter';
import {
  parseStreamMessage,
  serializeStreamMessage,
  type StreamMessage,
} from '../../src/streaming/protocol';
import { buildFaultPlan, parseSimulatorArgs } from '../../simulator/config';

function collectFrames(args: string[]) {
  const config = parseSimulatorArgs(['--interval-ms', '25', '--samples', '10', ...args]);
  const frames: StreamMessage[] = [];
  vi.useFakeTimers();
  try {
    const adapter = new BrowserDemoAdapter({ ...config, faultPlan: buildFaultPlan(config) });
    adapter.subscribe((event) => {
      if (event.type !== 'message') return;
      const parsed = parseStreamMessage(serializeStreamMessage(event.message));
      if (!parsed.message) throw new Error(parsed.errors.join(' '));
      frames.push(parsed.message);
    });
    adapter.start();
    vi.advanceTimersByTime(250);
    return frames;
  } finally {
    vi.useRealTimers();
  }
}

it('TC-STR-001 keeps per-source sample time independent of heartbeat sequence numbers', () => {
  const frames = collectFrames([]);
  for (const sourceId of ['demo-alpha', 'demo-bravo']) {
    const source = frames.filter((frame) => frame.sourceId === sourceId);
    expect(source.map((frame) => frame.sequence)).toEqual(
      Array.from({ length: 13 }, (_, index) => index),
    );
    const lastSample = '2026-01-01T00:00:00.250Z';
    expect(source.slice(-3)).toMatchObject([
      { type: 'telemetry', timestamp: lastSample },
      { type: 'heartbeat', timestamp: lastSample, uptimeMs: 250 },
      { type: 'end', timestamp: lastSample, finalSequence: 12, reason: 'complete' },
    ]);
  }
});

it('TC-STR-003 confines the schema fault to the hello frames of both sources', () => {
  const clean = collectFrames([]);
  const faulted = collectFrames(['--faults', 'schema-mismatch']);
  const handshakes = faulted.filter((frame) => frame.type === 'hello');
  expect(handshakes.map((frame) => frame.sourceId)).toEqual(['demo-alpha', 'demo-bravo']);
  expect(faulted).toEqual(
    clean.map((frame) =>
      frame.type === 'hello' ? { ...frame, schemaVersion: 'unsupported.synthetic.v999' } : frame,
    ),
  );
});
