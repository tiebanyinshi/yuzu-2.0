import { EventEmitter } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { expect, it, vi } from 'vitest';
import { longPoll } from '../src/server/lib/long-poll';
import { waiterSet } from '../src/server/lib/waiters';

it('长轮询在读取、等待或唤醒时断开都不再读取，也不为已断开的客屏准备回复', async () => {
  const group = waiterSet();
  const read = vi.fn(async () => 1);
  const start = () => {
    const raw = new EventEmitter();
    const poll = longPoll({} as FastifyRequest, { raw } as FastifyReply, {
      read,
      changed: (n) => n === 2,
      sleep: group.wait,
      waitMs: 20_000,
      recheckMs: 2_000,
    });
    return { raw, poll };
  };

  const active = start();
  const waiting = start();
  const waking = start();
  const reading = start();
  reading.raw.emit('close');
  expect(await reading.poll).toBeUndefined();
  expect(group.size).toBe(3);
  waiting.raw.emit('close');
  expect(group.size).toBe(2);
  read.mockResolvedValue(2);
  group.wake();
  waking.raw.emit('close');
  expect(await Promise.all([waiting.poll, waking.poll, active.poll])).toEqual([undefined, undefined, 2]);
  expect(read).toHaveBeenCalledTimes(5);
  expect(group.size).toBe(0);
  expect(active.raw.listenerCount('close')).toBe(0);
});
