import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { STREAM_PROTOCOL_VERSION } from '../../src/streaming/protocol';
import {
  ReconnectingStreamClient,
  type StreamClientOptions,
  type WebSocketLike,
} from '../../src/streaming/streamClient';

class Socket extends EventEmitter implements WebSocketLike {
  readonly readyState = 1;
  readonly close = vi.fn();
  readonly addEventListener = this.on;
  readonly removeEventListener = this.off;

  receive(data: unknown) {
    this.emit('message', { data });
  }
}

function receiver(options: Partial<StreamClientOptions> = {}) {
  vi.useFakeTimers();
  const socket = new Socket();
  const onMessage = vi.fn<StreamClientOptions['onMessage']>();
  const onHealth = vi.fn<NonNullable<StreamClientOptions['onHealth']>>();
  const client = new ReconnectingStreamClient({
    url: 'ws://synthetic.test',
    queueCapacity: 8,
    queueOverflowStrategy: 'drop-oldest',
    drainBatchSize: 4,
    backoff: { initialDelayMs: 20, jitterRatio: 0, maximumAttempts: 1 },
    heartbeatStaleAfterMs: 1000,
    heartbeatDisconnectedAfterMs: 2000,
    webSocketFactory: () => socket,
    onMessage,
    onHealth,
    ...options,
  });
  return { socket, client, onMessage, onHealth };
}

afterEach(() => {
  vi.useRealTimers();
});

function heartbeat(sourceId: string, sequence: number) {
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

it('reports bad frames and delivers the next valid heartbeat without phantom sources', async () => {
  const onProtocolError = vi.fn();
  const { socket, client, onMessage, onHealth } = receiver({ onProtocolError });
  client.start();
  const valid = heartbeat('alpha', 1);
  const binary = new Uint8Array([1, 2]);
  const incompatible = JSON.stringify({ ...heartbeat('bravo', 0), protocolVersion: '0' });
  for (const raw of [binary, '{', incompatible, JSON.stringify(valid)]) socket.receive(raw);
  await vi.advanceTimersByTimeAsync(0);

  expect(onProtocolError.mock.calls).toEqual([
    [[expect.stringContaining('text JSON')], binary],
    [[expect.stringContaining('valid JSON')], '{'],
    [[expect.stringContaining('protocolVersion')], incompatible],
  ]);
  expect(onMessage.mock.calls).toEqual([[valid]]);
  expect(onHealth).toHaveBeenLastCalledWith([
    expect.objectContaining({ sourceId: 'alpha', status: 'healthy', receivedMessages: 1 }),
  ]);
  client.stop();
});
