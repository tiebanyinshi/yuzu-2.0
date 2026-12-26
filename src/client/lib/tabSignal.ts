// 同一台电脑上别的标签页改了东西，叫这边马上再取一次（店主 2026-12-13《品牌部菜单需求》，docs/EMENU_DISH_POOL_1213.md 第 4 节）：
// 在一个标签页的「菜品管理」里上架、下架，开着「电子菜单 → 分类与版面」的另一个标签页马上跟上，不用刷新。
// 用浏览器自带的 BroadcastChannel；不支持的浏览器什么都不做，靠各页自己的定时取数（useLivePoll）兜底。
// 只传「哪一类变了」，不传数据：收到以后各页照常向服务端取。

import { uuid } from './utils';

const CHANNEL = 'yuzu.tab-signal';

/** studio = 工作台平板电子菜单版面草稿保存、发布或回滚。价格、菜品、房间这些数据变了走下面的 announceDomains */
export type TabTopic = 'studio';

interface Message {
  topic?: unknown;
  domains?: unknown;
  from?: unknown;
}

/** 这一个标签页的记号：自己发的领域变化自己不再收一遍（发之前已经刷过） */
const SELF = uuid();

const channel = (): BroadcastChannel | null => {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
};

function post(message: Message): void {
  const ch = channel();
  if (!ch) return;
  try {
    ch.postMessage(message);
  } finally {
    ch.close();
  }
}

function listen(onMessage: (m: Message) => void): () => void {
  const ch = channel();
  if (!ch) return () => undefined;
  ch.onmessage = (e: MessageEvent<Message | null>) => {
    if (e.data) onMessage(e.data);
  };
  return () => ch.close();
}

/** 告诉别的标签页（同一个标签页里的监听也会收到） */
export const announce = (topic: TabTopic): void => post({ topic });

/** 收到 topic 变了时叫 onSignal；返回收尾函数（useLivePoll 的 subscribe 直接用） */
export const onTabSignal = (topic: TabTopic, onSignal: () => void): (() => void) =>
  listen((m) => {
    if (m.topic === topic) onSignal();
  });

/** 哪几类数据变了（queryDomains.ts 的领域名）：只告诉别的标签页 */
export const announceDomains = (domains: readonly string[], from: string = SELF): void => post({ domains, from });

/** 别的标签页说哪几类数据变了；返回收尾函数 */
export const onDomainsChanged = (onChange: (domains: readonly string[]) => void): (() => void) =>
  listen((m) => {
    if (m.from !== SELF && Array.isArray(m.domains)) onChange(m.domains.filter((d): d is string => typeof d === 'string'));
  });
