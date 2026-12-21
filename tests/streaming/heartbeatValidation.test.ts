import { expect, it } from 'vitest';
import {
  parseStreamMessage,
  serializeStreamMessage,
  STREAM_PROTOCOL_VERSION,
  type HeartbeatMessage,
} from '../../src/streaming/protocol';

const baseline: HeartbeatMessage = {
  protocolVersion: STREAM_PROTOCOL_VERSION,
  type: 'heartbeat',
  sourceId: 'synthetic-alpha',
  sequence: 1,
  timestamp: '2026-01-01T00:00:00.000Z',
  status: 'nominal',
  uptimeMs: 1000,
  queueDepth: 0,
  droppedMessages: 0,
};

it.each([
  { field: 'queueDepth', value: -1 },
  { field: 'queueDepth', value: 0.5 },
  { field: 'droppedMessages', value: Number.MAX_SAFE_INTEGER + 1 },
  { field: 'droppedMessages', value: -1 },
  { field: 'uptimeMs', value: -0.5 },
])('rejects invalid heartbeat $field=$value on both sides of the wire', ({ field, value }) => {
  const message = { ...baseline, [field]: value };
  const result = parseStreamMessage(JSON.stringify(message));
  expect(result.ok).toBe(false);
  expect(result.message).toBeUndefined();
  expect(result.errors).toEqual([expect.stringContaining(field)]);
  expect(() => serializeStreamMessage(message)).toThrow(field);
});
