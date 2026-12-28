// 在线客服服务端纯逻辑测试（人工时段按门店时区判定、智能知识库匹配与动态卡片组装）
import { describe, expect, it } from 'vitest';
import { DEFAULT_MP_SUPPORT_RULES } from '@shared/mp';
import { formatHumanHours, isHumanOnlineAt, matchSupportBotReply } from '../src/server/modules/mp/support';

const STORE = {
  name: '池里宝安店',
  hours: '24 小时全天营业',
  address: '深圳市宝安区海秀路',
  phone: '0755-23988888',
};

const MEMBER = {
  memberId: 7,
  memberNo: 'BA20260918',
  name: '林先生',
  phoneMasked: '138****6219',
  gradeLabel: 'L2 观澜 · 初',
  grade: 2,
  principalBalance: 1500000,
  bonusBalance: 120000,
  availableCoupons: 3,
};

describe('小程序在线客服：人工时段与智能知识库匹配', () => {
  it('按门店时区准确判断 10:00–24:00 与跨午夜人工时段', () => {
    expect(formatHumanHours(DEFAULT_MP_SUPPORT_RULES)).toBe('10:00–24:00');
    // UTC 02:30 = 北京时间 10:30（在线）
    expect(isHumanOnlineAt(DEFAULT_MP_SUPPORT_RULES, 'Asia/Shanghai', new Date('2026-12-26T02:30:00Z'))).toBe(true);
    // UTC 01:30 = 北京时间 09:30（非人工时段）
    expect(isHumanOnlineAt(DEFAULT_MP_SUPPORT_RULES, 'Asia/Shanghai', new Date('2026-12-26T01:30:00Z'))).toBe(false);
    // 跨午夜时段 10:00–02:00：北京时间 01:00 仍在线
    expect(isHumanOnlineAt({ humanStart: '10:00', humanEnd: '02:00' }, 'Asia/Shanghai', new Date('2026-12-26T17:00:00Z'))).toBe(true);
  });

  it('识别转人工意图并在在线/非时段分别返回转人工卡或留言卡', () => {
    const online = matchSupportBotReply({ text: '请帮我转人工客服', rules: DEFAULT_MP_SUPPORT_RULES, humanOnline: true, store: STORE, member: MEMBER });
    expect(online.card?.kind).toBe('transfer');
    expect(online.card?.primaryAction).toBe('transfer');

    const offline = matchSupportBotReply({ text: '我要找人工', rules: DEFAULT_MP_SUPPORT_RULES, humanOnline: false, store: STORE, member: MEMBER });
    expect(offline.card?.kind).toBe('leave_msg');
    expect(offline.card?.primaryAction).toBe('leave_msg');
  });

  it('命中余额/门店/售后问答时返回对应实时卡片', () => {
    const bal = matchSupportBotReply({ text: '我的余额和赠金怎么扣款', rules: DEFAULT_MP_SUPPORT_RULES, humanOnline: true, store: STORE, member: MEMBER });
    expect(bal.card?.title).toContain('¥16,200');
    expect(bal.card?.primaryAction).toBe('send_bill');

    const storeRes = matchSupportBotReply({ text: '门店地址和停车怎么算', rules: DEFAULT_MP_SUPPORT_RULES, humanOnline: true, store: STORE, member: null });
    expect(storeRes.text).toContain('深圳市宝安区海秀路');
    expect(storeRes.card?.primaryAction).toBe('call_store');

    const refundRes = matchSupportBotReply({ text: '昨晚消费多扣款了要退款', rules: DEFAULT_MP_SUPPORT_RULES, humanOnline: true, store: STORE, member: MEMBER });
    expect(refundRes.card?.kind).toBe('transfer');
    expect(refundRes.card?.primaryAction).toBe('transfer');
  });
});
