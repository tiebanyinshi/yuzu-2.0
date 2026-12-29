// 前台的操作标签和占用记录各自按门店保管，报到时按同一时限过期。
import { PRESENCE_EXPIRE_MS } from '@shared/desk-presence';

export interface PresenceWho {
  login: string;
  staffId: number;
  by: string;
}

export interface DeskPage extends PresenceWho {
  seq: number;
  at: number;
  device: string;
}

/** 一处登录最多记几个页面：多出来的丢最早的（开着很多页签也不会越积越多） */
export const MAX_PAGES_PER_LOGIN = 8;

/** 每种报到独立保存，关掉其中一项时不清另一项。 */
export function createDeskPages<Page extends DeskPage>() {
  const stores = new Map<number, Map<string, Page>>();

  function pagesOf(storeId: number, now: number) {
    const pages = stores.get(storeId) ?? new Map<string, Page>();
    for (const [key, p] of pages) if (now - p.at >= PRESENCE_EXPIRE_MS) pages.delete(key);
    stores.set(storeId, pages);
    return pages;
  }

  function dropLogin(login: string) {
    for (const pages of stores.values()) for (const [k, p] of pages) if (p.login === login) pages.delete(k);
  }

  return { pagesOf, dropLogin, clearStore: (storeId: number) => void stores.delete(storeId) };
}
