// 菜品的几个弹窗（编辑、水吧饮品、包房套餐、改价、平板图文）共用的保存：带操作编号，先存本机再发（dishPendingStore）。
//   · 没收到结果：记录留在本机，弹窗里出现「结果待确认」那一条（查回、按原内容重新提交、确认作废），不写报错；
//   · 被明确拒绝：写明原因，onRejected 让外面把菜品表刷新一下。

import { useState } from 'react';
import type { DishBody, DishRow, DishSaveResult } from '@shared/dishes';
import { ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { sendDishOp, type DishPendingOp } from './dishPendingStore';

export function useDishSave(onRejected: () => void) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (op: Pick<DishPendingOp, 'type' | 'itemId' | 'method' | 'url' | 'summary'> & { body: object }, onDone: (r: DishSaveResult) => void) => {
    const key = uuid();
    setBusy(true);
    setError(null);
    try {
      onDone(await sendDishOp<DishSaveResult>({ ...op, key, body: { clientKey: key, ...op.body }, staffName: session.staff.displayName }));
    } catch (e) {
      if (!(e instanceof UncertainError)) setError(errorMessage(e));
      if (e instanceof ApiError) onRejected();
    } finally {
      setBusy(false);
    }
  };
  /** 新建一道菜（dish 为空），或整份改一道菜；extra 是 rev，或新建时的售价与上架 */
  const saveDish = (dish: DishRow | null, body: DishBody, extra: Record<string, unknown>, summary: string, onSaved: (dish: DishRow, created: boolean) => void) =>
    send(
      {
        type: dish ? 'update' : 'create',
        itemId: dish?.id ?? null,
        method: dish ? 'put' : 'post',
        url: dish ? `/api/dining/dishes/${dish.id}` : '/api/dining/dishes',
        body: { ...body, ...extra },
        summary,
      },
      (r) => onSaved(r.dish, !dish),
    );
  /** 弹窗重新打开 */
  const reset = () => {
    setBusy(false);
    setError(null);
  };
  return { busy, error, setError, reset, send, saveDish };
}
