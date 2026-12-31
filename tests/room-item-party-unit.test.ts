// 「项目与房间」加上按小时收的足浴包房、轰趴房（店主 2026-12-18「轰趴房要能做很多其他项目」，RF136，docs/CRM_ROOM_FLOW.md 第 72 节）不要数据库的那部分：
//   · 哪些房型进表：技师服务的房间、休息大厅照旧；开单即占用的里业态是技师服务类（足浴包房）的照普通房，带轰趴、派对的是轰趴房那一种；棋牌、客房不进；
//   · 轰趴房那一列设过的照表（价目表的支持房型不再管，大堂按摩也照表），没设的照价目表（RF124：只做大堂按摩）；
//   · 普通房照旧：价目表先管、表只收窄（放宽由 #868 保存时回写价目表的支持房型）；拒绝时那一句照它实际卡在哪。

import { describe, expect, it } from 'vitest';
import { itemColumnKind, itemFitsRoom, itemNotFitText, itemsColumnSource, partyRoomByTable, type ItemFit, type RoomSlot } from '../src/shared/room-waits';

/** 价目表里的项目：板块（按摩及助浴价格的 massage.*）与项目分类 */
const priced = (section: string, roomGroup: string): ItemFit => ({
  category: roomGroup,
  roomGroup,
  catalogCategory: { code: `massage.${section}`, name: section },
  massageRoomTypes: null,
  technicianRequired: true,
  roomCategoryIds: [],
  roomSpaceIds: [],
});
const room = (businessType: string, itemCategories: string[] | null): RoomSlot => ({ spaceId: 9, categoryId: 30, businessType, itemCategories });

const lobby = priced('大堂按摩', '大堂按摩');
const kangliao = priced('康疗', '康疗');
const spa = priced('SPA', 'SPA');

describe('哪些房型进「项目与房间」', () => {
  it('技师服务的房间、休息大厅照旧；客房、虫洞位不进', () => {
    expect(itemColumnKind('service', ['按摩'])).toBe('normal');
    expect(itemColumnKind('hall', [])).toBe('normal');
    expect(itemColumnKind('hotel', ['客房'])).toBeNull();
    expect(itemColumnKind('wormhole', ['虫洞'])).toBeNull();
  });

  it('按小时收的：业态是技师服务类（含写成房间类型名的「足浴包房」）照普通房；轰趴、派对是轰趴房；棋牌、娱乐、电竞不进', () => {
    expect(itemColumnKind('party', ['足浴'])).toBe('normal');
    expect(itemColumnKind('party', ['足浴包房'])).toBe('normal');
    expect(itemColumnKind('party', ['轰趴房'])).toBe('party');
    expect(itemColumnKind('party', ['宠物轰趴房'])).toBe('party');
    expect(itemColumnKind('party', ['派对房'])).toBe('party');
    expect(itemColumnKind('party', ['棋牌房'])).toBeNull();
    expect(itemColumnKind('party', ['娱乐室', '电竞房'])).toBeNull();
    expect(itemColumnKind('party', [])).toBeNull();
  });

  it('服务端能存的房型种类加上开单即占用的', () => {
    expect(['service', 'hall', 'party'].every((s) => itemsColumnSource(s))).toBe(true);
    expect(itemsColumnSource('hotel')).toBe(false);
    expect(itemsColumnSource('wormhole')).toBe(false);
  });
});

describe('轰趴房能做哪些项目（MC2 / MC4 单一矩阵闸门）', () => {
  it('未配矩阵默认全部不能做（不再暗地退回价目表或大堂特判）', () => {
    const r = room('轰趴房', null);
    expect(partyRoomByTable(r)).toBe(false);
    expect(itemFitsRoom(lobby, r)).toBe(false);
    expect(itemFitsRoom(kangliao, r)).toBe(false);
    expect(itemFitsRoom(spa, r)).toBe(false);
    expect(itemNotFitText({ ...kangliao, name: '全身推拿' }, 'P01', r)).toContain('不做这一类');
  });

  it('设过照表：勾了的能做，没勾的连大堂按摩也不能做', () => {
    const r = room('轰趴房', ['康疗', 'SPA']);
    expect(partyRoomByTable(r)).toBe(true);
    expect(itemFitsRoom(kangliao, r)).toBe(true);
    expect(itemFitsRoom(spa, r)).toBe(true);
    expect(itemFitsRoom(lobby, r)).toBe(false);
    const text = itemNotFitText({ ...lobby, name: '肩颈放松' }, 'P01', r);
    expect(text).toContain('「大堂按摩」的项目');
    expect(text).not.toContain('价目表支持');
  });

  it('派对房、宠物轰趴房同样照表；设成一样都不做就什么都排不进', () => {
    expect(itemFitsRoom(kangliao, room('派对房', ['康疗']))).toBe(true);
    expect(itemFitsRoom(kangliao, room('宠物轰趴房', []))).toBe(false);
    expect(itemFitsRoom(lobby, room('宠物轰趴房', []))).toBe(false);
  });

  it('项目自己配了可用房型、房间的照项目的', () => {
    const own: ItemFit = { ...kangliao, roomCategoryIds: [], roomSpaceIds: [9] };
    expect(itemFitsRoom(own, room('轰趴房', []))).toBe(true);
    expect(itemFitsRoom({ ...own, roomSpaceIds: [10] }, room('轰趴房', ['康疗']))).toBe(false);
  });

  it('不要技师的项目不管', () => {
    expect(itemFitsRoom({ ...kangliao, technicianRequired: false, catalogCategory: null }, room('轰趴房', []))).toBe(true);
  });

  it('助浴、护理仅在浴区（MC2）：表上勾了、项目自己配了这间也不进', () => {
    const bath: ItemFit = { ...priced('助浴', '助浴'), roomGroupVenueScope: 'pool_bath' };
    const care: ItemFit = { ...priced('护理', '护理'), roomGroupVenueScope: 'bath_care' };
    const r = room('轰趴房', ['助浴', '护理', '康疗']);
    expect(itemFitsRoom(bath, r)).toBe(false);
    expect(itemFitsRoom(care, r)).toBe(false);
    expect(itemFitsRoom({ ...bath, roomSpaceIds: [9] }, r)).toBe(false);
    expect(itemNotFitText({ ...bath, name: '搓澡' }, 'P01', r)).toContain('只能在浴区做');
    expect(itemFitsRoom(kangliao, r)).toBe(true);
  });
});

describe('普通房同样统一走「项目与房间」显式矩阵（MC2 / MC4）', () => {
  it('表上勾了 SPA、康疗就都能做；未配（null）与空列表均不做，不再存在价目表双重闸门或大堂暗规则', () => {
    const r = room('按摩', ['SPA', '康疗']);
    expect(partyRoomByTable(r)).toBe(false);
    expect(itemFitsRoom(spa, r)).toBe(true);
    expect(itemFitsRoom(kangliao, r)).toBe(true);
    expect(itemFitsRoom(lobby, room('按摩', null))).toBe(false);
    expect(itemFitsRoom(lobby, room('按摩', []))).toBe(false);
    expect(itemNotFitText({ ...spa, name: '精油 SPA' }, 'A101', room('按摩', ['康疗']))).toContain('不做这一类');
  });

  it('按小时收的足浴包房（业态「足浴」）：照矩阵显式配置生效', () => {
    const addon = priced('加项', '加项');
    expect(itemFitsRoom(addon, room('足浴', null))).toBe(false);
    expect(itemFitsRoom(addon, room('足浴', ['加项', '大堂按摩']))).toBe(true);
    expect(itemFitsRoom(addon, room('足浴', ['足疗']))).toBe(false);
    expect(itemFitsRoom(kangliao, room('足浴', ['康疗']))).toBe(true);
  });
});
