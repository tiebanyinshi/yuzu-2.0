// 业财法审批（src/utils/gov.ts，员工小程序 1.5.0）：几组文字与门店系统一样、列表与详情怎么显示、发起表单的核对与提交内容。

import { describe, expect, it } from 'vitest';
import type { GfDocCard } from '../../src/shared/govflow';
import { GF_DOC_TYPE_LABELS, GF_FLAG_LABELS, GF_FLAGS, GF_ROLE_SHORT, GF_STATUS_LABELS } from '../../src/shared/govflow';
import {
  cardRow,
  canActOnMobile,
  DOC_TYPE_LABELS,
  emptyForm,
  FLAG_LABELS,
  FLAGS,
  newBody,
  nodeRow,
  payloadRows,
  SEAT_LABELS,
  seatText,
  STATUS_LABELS,
  toggleFlag,
  travelOptions,
} from '../src/utils/gov';

const card = (over: Partial<GfDocCard>): GfDocCard =>
  ({
    id: 1,
    bizNo: 'GF-1',
    docType: 'expense',
    title: '报销：打车',
    amountCents: 8800,
    departmentName: '前厅部',
    entityName: null,
    flags: [],
    status: 'reviewing',
    overdue: false,
    createdByName: '小菲',
    createdAt: '2026-11-30T02:00:00Z',
    currentLabel: '财务审核人',
    canAct: true,
    ...over,
  }) as GfDocCard;

describe('和门店系统一样的几组文字', () => {
  it('状态、单据类型、标记（含先后）', () => {
    expect(STATUS_LABELS).toEqual(GF_STATUS_LABELS);
    expect(DOC_TYPE_LABELS).toEqual(GF_DOC_TYPE_LABELS);
    expect(FLAG_LABELS).toEqual(GF_FLAG_LABELS);
    expect(FLAGS).toEqual([...GF_FLAGS]);
    for (const [role, label] of Object.entries(GF_ROLE_SHORT)) expect(SEAT_LABELS[role], role).toBe(label);
    expect(seatText(['dept_head', 'cfo'])).toBe('部门负责人、CFO');
  });
});

describe('列表与详情', () => {
  it('列表的一行：我发起的写到哪一级，别的写谁发起；金额；状态', () => {
    expect(cardRow('mine', card({}))).toMatchObject({ title: '报销：打车', sub: '报销 · 到「财务审核人」', amount: '¥88.00', statusText: '审核中', canAct: true });
    expect(cardRow('todo', card({})).sub).toBe('报销 · 小菲 发起 · 到「财务审核人」');
    expect(cardRow('cc', card({ status: 'to_execute', amountCents: null })).sub).toBe('报销 · 小菲 发起');
    expect(cardRow('cc', card({ amountCents: null })).amount).toBe('');
  });

  it('各种单据多写的几项', () => {
    expect(payloadRows({ docType: 'expense', payload: { invoiceNo: '', travelDocId: 7, lateClaim: true } })).toEqual([
      { label: '发票号', text: '没有发票（要财总复核）' },
      { label: '关联出差', text: '出差申请 #7' },
      { label: '提醒', text: '出差结束 5 个工作日以后才报销' },
    ]);
    expect(payloadRows({ docType: 'travel', payload: { destination: '广州', startDate: '2026-12-01', endDate: '2026-12-03', overBudget: true, overBudgetMode: 'defer' } }).map((r) => r.text)).toEqual([
      '广州',
      '2026-12-01 至 2026-12-03',
      '超部门预算，挪到下个月的额度',
    ]);
    expect(payloadRows({ docType: 'entertain', payload: { guests: '供应商两位', people: 4 } }).map((r) => r.text)).toEqual(['供应商两位', '4 人']);
    expect(payloadRows({ docType: 'general', payload: { contractLike: false } })).toEqual([]);
  });

  it('审批链一级：审批中的写谁能审', () => {
    expect(nodeRow({ level: 2, label: '财务审核人', stage: 'review', state: 'current', waiting: ['finance_reviewer'], eligibleNames: ['阿财'] })).toMatchObject({
      stateText: '审批中',
      who: '能审：阿财',
    });
    expect(nodeRow({ level: 1, label: '部门负责人', stage: 'review', state: 'done', waiting: [], eligibleNames: [] }).who).toBe('');
  });

  it('要看附带明细的单据请在电脑上审', () => {
    expect(canActOnMobile('expense')).toBe(true);
    expect(canActOnMobile('sku_batch')).toBe(false);
    expect(canActOnMobile('payment')).toBe(false);
  });
});

describe('发起', () => {
  const base = (type: Parameters<typeof emptyForm>[0]) => ({ ...emptyForm(type, '2026-11-30', 3), title: '打车回店', amount: '88.5' });

  it('报销：金额转成分，发票号、关联出差、说明', () => {
    expect(newBody({ ...base('expense'), invoiceNo: ' INV-1 ', travelDocId: 9 })).toEqual({
      path: '/gf/expenses',
      body: { departmentId: 3, title: '打车回店', amountCents: 8850, invoiceNo: 'INV-1', travelDocId: 9, note: '' },
    });
  });

  it('核对：部门、标题、金额', () => {
    expect(newBody({ ...base('expense'), departmentId: null })).toEqual({ error: '请选费用承担部门' });
    expect(newBody({ ...base('expense'), title: '打' })).toEqual({ error: '标题至少写 2 个字' });
    expect(newBody({ ...base('expense'), amount: '' })).toEqual({ error: '请写金额（元）' });
    expect(newBody({ ...base('expense'), amount: '1.234' })).toEqual({ error: '金额写数字，最多两位小数' });
    expect(newBody({ ...base('expense'), amount: '100000001' })).toEqual({ error: '金额太大' });
  });

  it('出差：目的地、日子先后', () => {
    const f = { ...base('travel'), destination: '广州', startDate: '2026-12-01', endDate: '2026-12-03' };
    expect(newBody(f)).toEqual({
      path: '/gf/travel',
      body: {
        departmentId: 3,
        title: '打车回店',
        destination: '广州',
        startDate: '2026-12-01',
        endDate: '2026-12-03',
        amountCents: 8850,
        priorApplied: true,
        overStandard: false,
        majorAbnormal: false,
        overBudgetMode: null,
      },
    });
    expect(newBody({ ...f, destination: ' ' })).toEqual({ error: '请写目的地' });
    expect(newBody({ ...f, endDate: '2026-11-30' })).toEqual({ error: '回来的日子不能早于出发的日子' });
  });

  it('招待：来宾、人数', () => {
    const f = { ...base('entertain'), guests: '供应商两位', people: '4' };
    expect(newBody(f)).toEqual({ path: '/gf/entertain', body: { departmentId: 3, title: '打车回店', guests: '供应商两位', people: 4, amountCents: 8850, priorApplied: true } });
    expect(newBody({ ...f, people: '0' })).toEqual({ error: '人数写 1 到 500' });
    expect(newBody({ ...f, people: '2.5' })).toEqual({ error: '人数写 1 到 500' });
  });

  it('通用事项：金额可以不写；合同类要选履约执行人', () => {
    const f = { ...base('general'), amount: '' };
    expect(newBody(f)).toMatchObject({ path: '/gf/docs', body: { docType: 'general', amountCents: null, performerId: null, payload: { contractLike: false } } });
    expect(newBody({ ...f, contractLike: true })).toEqual({ error: '合同类事项要选内部履约执行人' });
    expect(newBody({ ...f, contractLike: true, performerId: 5 })).toMatchObject({ body: { performerId: 5, payload: { contractLike: true } } });
    expect(newBody({ ...f, title: ' ' })).toEqual({ error: '请写事项名称' });
  });

  it('报销能关联的出差：我发起的、批了待执行的', () => {
    const list = [card({ id: 1, docType: 'travel', status: 'to_execute' }), card({ id: 2, docType: 'travel', status: 'reviewing' }), card({ id: 3, docType: 'expense', status: 'to_execute' })];
    expect(travelOptions(list).map((d) => d.id)).toEqual([1]);
  });

  it('标记：点一下加上或去掉，按门店系统的先后', () => {
    expect(toggleFlag(['urgent'], 'tender')).toEqual(['tender', 'urgent']);
    expect(toggleFlag(['tender', 'urgent'], 'tender')).toEqual(['urgent']);
  });
});
