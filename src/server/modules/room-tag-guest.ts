// 房间、钟房、客房、使用单登记客人时填的手牌号：输入的校验，和「这张牌上在店的是哪一位」。

import { z } from 'zod';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import type { Db } from '../db';
import { conflict } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';

/** 手牌号（先归一成牌号的写法再核对）；required 是没填时的提示 */
export const tagCodeInput = (required: string) =>
  z
    .string(required)
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, required).regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）'));

/** 本店这张手牌上的在店客人（只读，调用方接着锁来访）；没有的拒绝，hint 接在「没有在店客人」后面，写该怎么办 */
export async function visitOfTag(db: Db, tagCode: string, hint: string): Promise<{ id: number; checkedInAt: string }> {
  const [v] = await db<{ id: number; checkedInAt: string }[]>`
    SELECT v.id, v.checked_in_at FROM visits v JOIN hand_tags t ON t.id = v.tag_id
    WHERE t.code = ${tagCode} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
  if (!v) throw conflict('TAG_NOT_IN_STORE', `手牌 ${tagCode} 没有在店客人${hint}`);
  return v;
}
