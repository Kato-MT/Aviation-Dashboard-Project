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

it('charges local overflow to the rejected source and preserves upstream drop counts', async () => {
  const onQueuePressure = vi.fn();
  const { socket, client, onMessage, onHealth } = receiver({
    queueCapacity: 1,
    queueOverflowStrategy: 'drop-newest',
    onQueuePressure,
  });
  client.start();
  const upstream = { ...heartbeat('alpha', 0), droppedMessages: 3, queueDepth: 5 };
  socket.receive(JSON.stringify(upstream));
  socket.receive(JSON.stringify(heartbeat('bravo', 0)));
  socket.receive(JSON.stringify(heartbeat('bravo', 1)));
  await vi.advanceTimersByTimeAsync(0);
  const next = heartbeat('bravo', 2);
  socket.receive(JSON.stringify(next));
  await vi.advanceTimersByTimeAsync(0);

  expect(onQueuePressure.mock.calls).toEqual([[1], [2]]);
  expect(onMessage.mock.calls).toEqual([[upstream], [next]]);
  const health = onHealth.mock.lastCall?.[0];
  expect(health?.find((source) => source.sourceId === 'alpha')).toMatchObject({
    localDroppedMessages: 0,
    remoteDroppedMessages: 3,
    remoteQueueDepth: 5,
    status: 'degraded',
  });
  expect(health?.find((source) => source.sourceId === 'bravo')).toMatchObject({
    localDroppedMessages: 2,
    remoteDroppedMessages: 0,
    receivedMessages: 1,
    status: 'degraded',
  });
  client.stop();
});

it('discards queued and late frames when an operator stops during reconnect', async () => {
  const first = new Socket();
  const second = new Socket();
  const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second);
  const { client, onMessage } = receiver({ webSocketFactory: factory });
  client.start();
  first.receive(JSON.stringify(heartbeat('old', 0)));
  first.emit('close');
  client.stop();
  expect(first.close).toHaveBeenCalledWith(1000, 'operator stop');
  expect(client.getQueueSnapshot().depth).toBe(0);
  expect(vi.getTimerCount()).toBe(0);

  client.start();
  first.receive(JSON.stringify(heartbeat('old', 1)));
  const fresh = heartbeat('fresh', 0);
  second.receive(JSON.stringify(fresh));
  await vi.advanceTimersByTimeAsync(100);
  expect(factory).toHaveBeenCalledTimes(2);
  expect(onMessage.mock.calls).toEqual([[fresh]]);
  client.stop();
});

it('recovers from a failed socket constructor and signals exhaustion on the next failed retry', () => {
  const recovered = new Socket();
  const exhausted = vi.fn();
  const fail = () => {
    throw new Error('Transport unavailable');
  };
  const factory = vi
    .fn<() => Socket>(fail)
    .mockImplementationOnce(fail)
    .mockImplementationOnce(() => recovered);
  const { client } = receiver({ webSocketFactory: factory, onReconnectExhausted: exhausted });
  client.start();
  vi.advanceTimersByTime(20);
  expect(factory).toHaveBeenCalledTimes(2);
  recovered.emit('open');
  recovered.emit('close');
  expect(exhausted).not.toHaveBeenCalled();
  vi.advanceTimersByTime(20);
  expect(factory).toHaveBeenCalledTimes(3);
  expect(exhausted).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(5000);
  expect(factory).toHaveBeenCalledTimes(3);
  expect(exhausted).toHaveBeenCalledOnce();
  client.stop();
});

it('reconnects for the unfinished source and stops retrying after both have ended', async () => {
  const first = new Socket();
  const second = new Socket();
  const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second);
  const exhausted = vi.fn();
  const { client, onHealth } = receiver({
    webSocketFactory: factory,
    onReconnectExhausted: exhausted,
  });
  client.start();
  const hello = (sourceId: string) => ({
    protocolVersion: STREAM_PROTOCOL_VERSION,
    type: 'hello',
    sourceId,
    timestamp: new Date(0).toISOString(),
    sequence: 0,
    profileId: 'synthetic',
    schemaVersion: 'telemetry.synthetic.v1',
    units: {},
    capabilities: [],
  });
  const end = (sourceId: string) =>
    JSON.stringify({
      protocolVersion: STREAM_PROTOCOL_VERSION,
      type: 'end',
      sourceId,
      timestamp: new Date(1000).toISOString(),
      sequence: 1,
      finalSequence: 1,
      reason: 'complete',
    });
  first.receive(JSON.stringify(hello('alpha')));
  first.receive(JSON.stringify(hello('bravo')));
  first.receive(end('alpha'));
  await vi.advanceTimersByTimeAsync(0);
  first.emit('close');
  expect(onHealth).toHaveBeenLastCalledWith(
    expect.arrayContaining([
      expect.objectContaining({ sourceId: 'alpha', status: 'ended' }),
      expect.objectContaining({ sourceId: 'bravo', status: 'disconnected' }),
    ]),
  );

  vi.advanceTimersByTime(20);
  expect(factory).toHaveBeenCalledTimes(2);
  second.emit('open');
  second.receive(end('bravo'));
  await vi.advanceTimersByTimeAsync(0);
  second.emit('close');
  vi.advanceTimersByTime(1000);
  expect(factory).toHaveBeenCalledTimes(2);
  expect(exhausted).not.toHaveBeenCalled();
  expect(onHealth.mock.lastCall?.[0].map((source) => source.status)).toEqual(['ended', 'ended']);
  client.stop();
});

it('publishes stale and disconnected states, then keeps the missed sequence visible on recovery', async () => {
  const { client, socket, onHealth } = receiver();
  client.start();
  socket.receive(JSON.stringify(heartbeat('alpha', 1)));
  await vi.advanceTimersByTimeAsync(1000);
  expect(onHealth).toHaveBeenLastCalledWith([
    expect.objectContaining({ status: 'stale', heartbeatAgeMs: 1000 }),
  ]);
  vi.advanceTimersByTime(1000);
  expect(onHealth).toHaveBeenLastCalledWith([
    expect.objectContaining({ status: 'disconnected', heartbeatAgeMs: 2000 }),
  ]);
  socket.receive(JSON.stringify(heartbeat('alpha', 3)));
  await vi.advanceTimersByTimeAsync(0);
  expect(onHealth).toHaveBeenLastCalledWith([
    expect.objectContaining({
      status: 'degraded',
      heartbeatAgeMs: 0,
      missingMessages: 1,
      receivedMessages: 2,
      lastSequence: 3,
    }),
  ]);
  client.stop();
});
