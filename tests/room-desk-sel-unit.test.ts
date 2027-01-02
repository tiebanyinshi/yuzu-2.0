// 内测复盘（2027-01-01）：房态动作的回话到了以后选中哪一间、连按的那一下算不算，秒级、不连数据库；
// 页面上的走法（连着清两间、清洁完成以后手快又按一下）在 e2e/frontline-rooms.spec.ts
import { expect } from 'vitest';
import { test } from './steps';
import { followsTo, justDone } from '../src/client/features/frontline/roomDeskSel';

test('动作做成以后跳到哪一间、连按算不算', async ({ step }) => {
  await step('发起以后没动过：跳到做成的那一间（派钟派到了别的房）；已经就在那一间的也算', () => {
    expect(followsTo('s1', 's1', 's1')).toBe(true);
    expect(followsTo('s1', 's1', 's2')).toBe(true);
    expect(followsTo(null, null, 's2')).toBe(true);
    expect(followsTo('s2', 's1', 's2')).toBe(true);
  });
  await step('员工已经走到第三间：不拉回来', () => {
    expect(followsTo('s2', 's1', 's1')).toBe(false);
    expect(followsTo('s3', 's1', 's2')).toBe(false);
    expect(followsTo('s2', null, 's1')).toBe(false);
  });
  await step('同一间刚做完不到一秒的那一下不算；满一秒、别的房、还没做过的照常', () => {
    const recent = { roomKey: 's1', at: 5000 };
    expect(justDone(recent, 's1', 5000)).toBe(true);
    expect(justDone(recent, 's1', 5999)).toBe(true);
    expect(justDone(recent, 's1', 6000)).toBe(false);
    expect(justDone(recent, 's2', 5100)).toBe(false);
    expect(justDone({ roomKey: null, at: 5000 }, 's1', 5100)).toBe(false);
    expect(justDone(null, 's1', 5100)).toBe(false);
  });
});
