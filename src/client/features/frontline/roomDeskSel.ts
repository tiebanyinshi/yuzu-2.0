/**
 * 房态选中哪一间，与动作回话以后的两条（内测复盘，2027-01-01）：
 * 员工已经走到别的房就不拉回来；同一间刚做完一步，连按的下一下不往下推。秒级用例见 tests/room-desk-sel-unit.test.ts
 */
import { useRef, useState } from 'react';

/** 动作做成以后要不要跳到那一间：发起时选中的没变过（或者已经就在那一间）才跳。走到别处还拉回来，接着的回车就做到原来那间上了 */
export const followsTo = (now: string | null, from: string | null, to: string): boolean => now === from || now === to;

/** 选中的那一间；stays(from, to) 是「从 from 发起的动作做成了，现在还能跳到 to」 */
export function useRoomSel() {
  const [selKey, setSelKey] = useState<string | null>(null);
  const now = useRef(selKey);
  now.current = selKey;
  return { selKey, setSelKey, stays: (from: string | null, to: string) => followsTo(now.current, from, to) };
}

/**
 * 这一间刚做完上一步（退房、派清房员、清洁完成…）还不到一秒：多按的那一下回车不能当成「清洁完成」「查房完成」，没收拾的房就放出去了。
 * 只管回车，点按钮的马上能做（同吧台推单，PENDING_DECISIONS SO24、NC9）
 */
export const justDone = (recent: { roomKey: string | null; at: number } | null, key: string, now = Date.now()): boolean => recent?.roomKey === key && now - recent.at < 1000;
