// 「项目安排」与选房（页面逻辑）用例用的样子：一个要技师的项目、一间空着的康美部房间、一位在班空闲的技师。
// 用例只写自己关心的几格，别的照这里的默认。不连数据库。

import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard } from '../src/shared/room-center';
import type { ServiceItem } from '../src/shared/types';

export const arrangeItem = (id: number, name: string, p: Partial<ServiceItem> = {}) =>
  ({
    id,
    name,
    category: '足疗',
    active: true,
    technicianRequired: true,
    gender: null,
    catalogCategory: null,
    durationMinutes: 90,
    prices: [{ tier: 'standard', price: 19800 }],
    roomCategoryIds: [],
    roomSpaceIds: [],
    ...p,
  }) as unknown as ServiceItem;

/** 房号里的数字当空间编号，key 与看板一样是 s-房号 */
export const arrangeRoom = (code: string, capacity: number | null, p: Partial<RoomCard> = {}) =>
  ({
    key: `s-${code}`,
    spaceId: Number(code.replace(/\D/g, '')),
    code,
    name: code,
    kind: 'service',
    businessType: '投影足浴',
    categoryKey: 'foot',
    floor: '3 楼',
    department: 'kangmei',
    status: 'free',
    capacity,
    guests: [],
    booking: null,
    // MC4 显式矩阵：测试默认允许常见示例分类，单项用例需要收窄时可经 p.itemCategories 覆盖
    itemCategories: ['足疗', '按摩', 'SPA', '头疗', '康疗', '大堂按摩', '大堂局部', '中医', '足部疗愈', '伊索足浴', 'SPA身体'],
    preferredCategories: [],
    ...p,
  }) as unknown as RoomCard;

/** 编号就是工号（两位）、也是轮钟的位置 */
export const idleTech = (id: number, p: Partial<BoardTechnician> = {}) =>
  ({
    id,
    techNo: String(id).padStart(2, '0'),
    name: `技师${id}`,
    active: true,
    listed: true,
    suspendedAt: null,
    state: 'on',
    busy: null,
    position: id,
    grade: 'professional',
    allItems: true,
    skills: [],
    skillItems: [],
    ...p,
  }) as unknown as BoardTechnician;
