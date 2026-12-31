// 前台几页共用的问句与提示（试营业前排查，2026-12-31）：原因只敲了一个字的留在这一问；上钟、下钟没收到回话的写不确定；同房先做完的客人能不能去别的房。
import { describe, expect, it } from 'vitest';
import type { RoomCard, RoomGuestLookup, RoomGuestView } from '@shared/room-center';
import { stuckInRoom } from '@shared/room-center';
import { ApiError, OfflineError, UncertainError } from '../src/client/lib/api';
import { askTooShort } from '../src/client/features/frontline/deskKit';
import { canGoElsewhere } from '../src/client/features/frontline/roomDeskLeave';
import { failText } from '../src/client/features/frontline/roomDeskModel';

describe('原因敲得不够长', () => {
  it('只敲了 1 个字的留在这一问；没敲字、够 2 个字、这一问没要求的照旧往下走', () => {
    const a = { tooShort: '原因至少写 2 个字' };
    expect(askTooShort(a, '病')).toBe('原因至少写 2 个字');
    expect(askTooShort(a, ' 病 ')).toBe('原因至少写 2 个字');
    expect(askTooShort(a, '发烧')).toBe('');
    expect(askTooShort(a, '')).toBe('');
    expect(askTooShort(a, '  ')).toBe('');
    expect(askTooShort({}, '1')).toBe('');
  });
});

describe('上钟、下钟没收到回话', () => {
  it('网断了没收到回话的写不确定、叫先看现在的样子；没发出去的、服务端拒绝的照实写没做成', () => {
    const lost = failText('没上钟', new UncertainError('timeout'), '上钟');
    expect(lost.title).toBe('没收到回话，不确定上钟了没有');
    expect(lost.body).toContain('已经是要的就不用再按');
    expect(failText('没上钟', new OfflineError(), '上钟').title).toBe('没上钟');
    expect(failText('没下钟', new ApiError(409, 'NOT_SERVING', '这一钟已经下了'), '下钟')).toEqual({ title: '没下钟', body: '这一钟已经下了' });
    // 不是上钟、下钟这样的（没给 act）：照原来的写
    expect(failText('没取到', new UncertainError('network')).title).toBe('没取到');
  });
});

describe('同房先做完的客人去别的房', () => {
  const reg = (over: Partial<RoomGuestLookup>) => ({ registeredIn: null, ...over }) as RoomGuestLookup;
  it('在房里、同房还有别人、自己都做完了的不算占着：能直接安排去别的房', () => {
    expect(stuckInRoom(reg({}))).toBe(false);
    expect(stuckInRoom(reg({ registeredIn: 'S302' }))).toBe(true);
    expect(stuckInRoom(reg({ registeredIn: 'S302', canLeave: true }))).toBe(false);
  });

  const session = (status: 'waiting' | 'serving' | 'done') => ({ id: 1, status });
  const guest = (visitId: number, status: 'waiting' | 'serving' | 'done', over: Record<string, unknown> = {}) =>
    ({ visitId, registrationId: visitId + 100, kind: 'service', queued: [], sessions: [session(status)], ...over }) as unknown as RoomGuestView;
  const card = (guests: RoomGuestView[], over: Record<string, unknown> = {}) => ({ kind: 'service', status: 'in_use', guests, wormhole: null, usage: null, ...over }) as unknown as RoomCard;

  it('客人菜单放不放「去别的房做」：自己都做完、房里还有别的客人才放', () => {
    const done = guest(1, 'done');
    const busy = guest(2, 'serving');
    expect(canGoElsewhere(card([done, busy]), done)).toBe(true);
    expect(canGoElsewhere(card([done, busy]), busy)).toBe(false);
    // 只剩他一位：退房就行
    expect(canGoElsewhere(card([done]), done)).toBe(false);
    // 还有排着的钟：先处理排着的
    const queued = guest(1, 'done', { queued: [{ id: 9 }] });
    expect(canGoElsewhere(card([queued, busy]), queued)).toBe(false);
    // 休息大厅的床位一人一床，不放
    expect(canGoElsewhere(card([done, busy], { kind: 'hall' }), done)).toBe(false);
  });
});
