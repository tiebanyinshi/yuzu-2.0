/** 发卡台接待单上，这一分区的柜要当面说一声的：锁报离线（按应急发）、还没打扫。只提示，不拦发牌（试营业前排查，2026-12-31） */
import type { BoardTag } from '@shared/frontdesk';
import { dirtyTagsText, offlineTagsText } from './issueDeskLockers';

export function IssueDeskLockerNotes({ sex, codes, tagByCode }: { sex: string; codes: readonly string[]; tagByCode: ReadonlyMap<string, BoardTag> }) {
  const tags = codes.flatMap((c) => tagByCode.get(c) ?? []);
  const offline = offlineTagsText(tags);
  const dirty = dirtyTagsText(tags);
  if (!offline && !dirty) return null;
  return (
    <div role="status" className="mt-1 space-y-0.5 text-[12.5px] font-semibold text-ember-deep">
      {offline && <p data-testid={`order-offline-${sex}`}>{offline}</p>}
      {dirty && <p data-testid={`order-dirty-${sex}`}>{dirty}</p>}
    </div>
  );
}
