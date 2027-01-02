/**
 * 桌台页右栏「选中这桌」的展示组装（纯函数，无 React）：
 *   · 菜品明细行（补下单时间，自助桌自动折零不标「赠」不重复写「自助」）；
 *   · 选中菜品的上下文操作（仅列这道菜此刻能做的起菜 / 催菜 / 划菜 / 退菜）；
 *   · 客人 / 手牌独立卡片、结构化元信息、整桌主次分层按钮。
 */
import type { TableSessionDetail } from '@shared/dining';
import type { Permission } from '@shared/permissions';
import { formatDateTime, formatTime } from '../../lib/utils';
import { addonNote, addonState, rushOf, servePlan } from './tableDeskAddons';
import type { ParkedBill } from './tableDeskBills';
import type { ViewLine } from './tableDeskFlows';
import { BUFFET_MODE_TEXT, guestOf, lineState, mainTagOf, PAY_MODE_TEXT, payModeOf, TILE_META, type Line, type Tile, type TileState } from './tableDeskModel';
import type { DetailGuestBanner, DetailLine, DetailLineAct, DetailPrimaryAct } from './tableDeskSide';

export interface TableDetailView {
  statusLabel: string;
  statusChip: string;
  modeBadge: string | undefined;
  amount: number | null;
  sessionNo: string | null;
  metaChips: string[];
  guestBanner: DetailGuestBanner | null;
  info: string;
  isBuffet: boolean;
  lines: DetailLine[];
  curLineActions: DetailLineAct[];
  primaryActs: DetailPrimaryAct[];
  acts: { key: string; label?: string; name: string; on: boolean; why?: string }[];
}

const lineNetOf = (l: Line) => (l.discount ? l.discount.finalAmount : l.amount);

export function buildTableDetailView(input: {
  sel: Tile;
  selState: TileState;
  detail: TableSessionDetail | null;
  parkedSel: ParkedBill | null;
  isShared: boolean;
  billRough: boolean;
  mainName: string | null;
  subs: Tile[];
  lines: ViewLine[];
  cur: ViewLine | undefined;
  now: number;
  warn: number;
  inBuffetArea: boolean;
  can: (p: Permission) => boolean;
  canOrder: boolean;
  canGroup: boolean;
  tablesOff: boolean;
}): TableDetailView {
  const { sel, selState, detail, parkedSel, isShared, billRough, mainName, subs, lines, cur, now, warn, inBuffetArea, can, canOrder, canGroup, tablesOff } = input;
  const s = sel.session ?? null;
  const isBuffet = s?.kind === 'buffet';
  const mainTag = mainTagOf(s?.guestLabel);
  const activeTagCode = s ? (s.kind === 'tag' ? (s.tagCode ?? s.guestLabel.replace(/^手牌\s*/, '').trim()) || null : mainTag) : null;

  const detailLines: DetailLine[] = lines.map((x) => {
    const ls = addonState(x, lineState(x.line, x.p, x.water, now, warn), now, warn);
    const buffetAutoZero = isBuffet && x.line.status === 'active' && x.line.discount?.finalAmount === 0 && (x.line.discount.rule === 'buffet' || x.line.discount.reason === '自助');
    return {
      id: x.line.id,
      name: x.line.name,
      quantity: x.line.quantity,
      amount: lineNetOf(x.line) + x.addons.reduce((n, a) => n + lineNetOf(a), 0),
      postedAt: formatTime(x.line.postedAt),
      sub: [
        x.line.kitchen?.note ?? '',
        addonNote(x, now, warn),
        x.tableName !== sel.name ? `原 ${x.tableName}` : '',
        x.p?.rushCount ? `催 ${x.p.rushCount} 次` : '',
        x.p?.urgent ? '加急' : '',
        x.p?.takeaway ? '打包' : '',
        x.line.status === 'active' && x.line.discount && !buffetAutoZero ? x.line.discount.reason : '',
        x.line.status === 'voided' && x.line.voidReason ? `退：${x.line.voidReason}` : '',
        x.line.postedByName,
      ]
        .filter(Boolean)
        .join(' · '),
      state: ls,
      pending: ls.tone === 'hold' || ls.tone === 'wait' || ls.tone === 'late' || ls.tone === 'done',
      voided: x.line.status === 'voided',
      gift: (x.line.status === 'voided' && (x.line.voidReason ?? '').startsWith('赠送')) || (x.line.status === 'active' && x.line.discount?.finalAmount === 0 && !buffetAutoZero),
    };
  });

  const curLineActions: DetailLineAct[] = [];
  if (cur && cur.line.status !== 'voided') {
    if (can('dining.order')) {
      if (cur.p?.hold || cur.waiting.some((w) => w.hold)) curLineActions.push({ key: 'F2', label: 'F2', name: '起菜', tone: 'lake' });
      const rp = rushOf(cur);
      if (rp && !rp.hold && !(rp.status === 'done' && !rp.paper)) curLineActions.push({ key: 'F3', label: 'F3', name: '催菜', tone: 'ember' });
      if (!('no' in servePlan(cur, now, warn))) curLineActions.push({ key: 'F4', label: 'F4', name: '划菜', tone: 'pine' });
    }
    if (canOrder) curLineActions.push({ key: 'Delete', label: 'Del', name: '退菜', tone: 'clay' });
  }

  const statusLabel = parkedSel ? (parkedSel.parkKind === 'close' ? '已结单' : '挂账中') : isShared ? `拼台 · ${guestOf(s!)}` : mainName ? `并入 ${mainName}` : TILE_META[selState].label;
  const modeBadge = !s ? undefined : isBuffet ? '自助免收' : s.kind === 'tag' ? '平板开台' : sel.roomTypeId ? '包房' : undefined;
  const metaChips: string[] =
    !s || billRough
      ? []
      : [
          `${s.guests}/${sel.seats} 位`,
          `开台 ${Math.max(0, Math.floor((now - new Date(s.openedAt).getTime()) / 60_000))} 分钟（${formatTime(s.openedAt)}）`,
          s.openedByName ? `${s.openedByName}开台` : '',
          sel.area || '未分区',
        ].filter(Boolean);

  const guestBanner: DetailGuestBanner | null =
    !s || billRough
      ? null
      : activeTagCode
        ? {
            tagCode: activeTagCode,
            tagLabel: s.kind === 'tag' ? `手牌 ${activeTagCode}` : `主牌 ${activeTagCode}`,
            subtitle: [
              s.memberName ? `会员 ${s.memberName}${detail?.member ? `（${detail.member.memberNo}）` : ''}` : '',
              s.kind === 'tag' ? (s.tagLeft ? '客人已结账离店，请 F9 清台' : '菜记在此手牌，离店时前台一起结') : canGroup ? '同组手牌刷卡也可定位此桌' : '餐费记在桌上，收银结此牌时会提醒',
            ]
              .filter(Boolean)
              .join(' · '),
            tone: 'pine',
            action: canOrder && !parkedSel && s.kind !== 'tag' ? { label: '登记会员 / 人数', key: 'F5' } : undefined,
          }
        : {
            tagCode: null,
            tagLabel: s.memberName
              ? `会员 ${s.memberName}${detail?.member ? `（${detail.member.memberNo}）` : ''}`
              : s.guestLabel
                ? s.guestLabel
                : isBuffet
                  ? '自助开台（未登手牌）'
                  : '散客（未挂手牌）',
            subtitle: isBuffet ? '自助菜品不收钱、不结账，酒水另收费记客人手牌；吃完按 F9 清台' : '餐费记在桌上，吃完按 F8 结账',
            tone: s.memberName ? 'pine' : 'neutral',
            action: canOrder && !parkedSel ? { label: '称呼 / 会员 / 人数', key: 'F5' } : undefined,
          };

  const info =
    s && billRough
      ? `正在取这张单的明细（${s.sessionNo}）…`
      : s
        ? [
            parkedSel
              ? parkedSel.parkKind === 'close'
                ? `${formatDateTime(parkedSel.parkedAt)} ${parkedSel.parkedByName}结单；包房待清台，这张单只能结账、退菜、催菜、划菜（F8 结账；客人还要加菜 F8 撤销结单）`
                : `${formatDateTime(parkedSel.parkedAt)} ${parkedSel.parkedByName}转挂账：${parkedSel.reason}；桌台已空出来，只能结账、退菜、催菜、划菜（F8 结账、返台补低消）`
              : '',
            s.kind === 'tag'
              ? `平板开的台：菜记在${s.tagCode ? `手牌 ${s.tagCode} ` : '客人手牌'}上、离店时在前台一起结，这里不结账，吃完 F9 清台${s.tagLeft ? '（客人已经结账离店：不能再加菜）' : ''}`
              : '',
            subs.length ? `并着 ${subs.map((x) => x.name).join('、')}` : '',
            mainName ? `并入了 ${mainName}，在那边结账、清台` : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : sel.state === 'maintenance'
          ? `${sel.maintenanceReason ?? '没写原因'}，预计 ${sel.maintenanceUntil ? formatDateTime(sel.maintenanceUntil) : '不清楚'} 恢复${sel.maintenanceUntil && new Date(sel.maintenanceUntil).getTime() < now ? '（已过预计恢复时间）' : ''}；修好了按 F8 选「恢复使用」`
          : sel.state === 'dirty'
            ? '上一桌结完账还没收拾：收拾好按 F9 清台，之前不能开台、不能转过来'
            : `${sel.area || '未分区'} · ${sel.seats} 座 · ${inBuffetArea ? BUFFET_MODE_TEXT : PAY_MODE_TEXT[payModeOf(sel.area)]}；回车开台，F8 可以设为维修、看桌台历史`;

  const primaryActs: DetailPrimaryAct[] = parkedSel
    ? [{ key: 'F8', name: parkedSel.parkKind === 'close' ? '结账 / 撤销结单' : '结账 / 返台', on: true, tone: 'yuzu' }]
    : s
      ? isBuffet || s.kind === 'tag'
        ? [
            { key: 'Enter', name: '加菜', on: can('dining.order') && !tablesOff, tone: 'pine' },
            { key: 'F9', name: '清台', on: canOrder, tone: 'outline' },
          ]
        : [
            { key: 'Enter', name: '加菜', on: can('dining.order') && !tablesOff, tone: 'pine' },
            { key: 'F8', name: '结账 / 更多', on: true, tone: 'yuzu' },
          ]
      : sel.state === 'dirty'
        ? [
            { key: 'F9', name: '清台', on: canOrder, tone: 'pine' },
            { key: 'F8', name: '更多', on: true, tone: 'outline' },
          ]
        : [
            { key: 'Enter', name: '开台', on: canOrder && sel.state === 'available' && !tablesOff, tone: 'pine' },
            { key: 'F8', name: '更多', on: true, tone: 'outline' },
          ];

  const acts = parkedSel
    ? []
    : s
      ? [
          { key: 'F5', name: '人数备注', on: canOrder },
          { key: 'F6', name: '转台', on: canOrder },
          ...(isBuffet || s.kind === 'tag'
            ? [{ key: 'F8', name: '更多', on: true }]
            : [
                { key: 'F7', name: '并台', on: canOrder },
                { key: 'F9', name: '清台', on: canOrder },
              ]),
        ]
      : [];

  const totalAmount = s ? s.amount + (detail?.merged.reduce((n, m) => n + m.amount, 0) ?? 0) : null;
  return {
    statusLabel,
    statusChip: TILE_META[selState].chip,
    modeBadge,
    amount: isBuffet && totalAmount === 0 ? null : totalAmount,
    sessionNo: s?.sessionNo ?? null,
    metaChips,
    guestBanner,
    info,
    isBuffet: !!isBuffet,
    lines: detailLines,
    curLineActions,
    primaryActs,
    acts,
  };
}
