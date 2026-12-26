// 出品单的样子（页面逻辑的用例用）：刚下单、还没做的一道，用例只写自己关心的几格。不连数据库。

import type { KitchenItem } from '../src/shared/dining';

export const queuedItem = (p: Partial<KitchenItem> & Pick<KitchenItem, 'id' | 'orderNo' | 'createdAt'>): KitchenItem => ({
  billLineId: p.id,
  visitId: 7,
  tagCode: 'A8061',
  zone: 'male',
  tableSessionId: null,
  tableName: null,
  guest: '散客',
  itemId: 11,
  name: '宫保鸡丁',
  quantity: 1,
  note: '',
  deliverTo: '',
  parts: [],
  status: 'queued',
  stationId: 1,
  stationName: '中厨',
  rushCount: 0,
  startedAt: null,
  doneAt: null,
  servedAt: null,
  postedByName: '店员',
  visitClosed: false,
  outlet: 'restaurant',
  orderNote: '',
  deliverRoom: '',
  ...p,
});
