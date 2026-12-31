/**
 * 发卡台故障手牌拦截与分拣辅助逻辑（店主 2026-12-31）：
 * 一线发卡习惯是「先拿物理手牌 → 读卡器滴卡」，因此滴卡/点选/手输到泰格离线（comm_fault）或锁异常（lock_fault）手牌时：
 *   · 不加提示音，默认不直接加入本单；
 *   · 在底部输入区弹出红色「就地问一句」（不发换一张 / 不发并标为待修 / 应急仍要发放）；
 *   · 问句打开期间若员工直接顺手刷下一张不同的手牌，自动放弃当前红牌并无缝读取新牌，不打断高峰期连刷节奏。
 */
import type { BoardTag } from '@shared/frontdesk';
import type { Ask } from './deskKit';
import { sendTagServiceOp } from './tagServicePending';

export type LockerFaultKind = NonNullable<BoardTag['lockerFault']>;

export function lockerFaultLabel(fault: LockerFaultKind): string {
  return fault === 'comm_fault' ? '锁离线' : '锁具异常';
}

export function faultRepairNote(fault: LockerFaultKind): string {
  return fault === 'comm_fault' ? '发卡台检测到泰格锁离线，已抽出待修' : '发卡台检测到泰格锁具异常，已抽出待修';
}

/** 构造发卡台底部「就地问一句」：默认第一项为「不发，换一张」，按 Enter 或 Esc 都不会误把红牌发出去 */
export function buildFaultTagAsk(tag: Pick<BoardTag, 'code' | 'lockerFault'>, canManageTags: boolean): Omit<Ask, 'resolve'> {
  const fault: LockerFaultKind = tag.lockerFault ?? 'lock_fault';
  const label = lockerFaultLabel(fault);
  return {
    title: `${tag.code} 当前${label}，是否仍要发放？`,
    prompt: `该柜当前${label}，发给客人可能打不开衣柜。建议抽出放入「待修盒」，直接换下一张好牌刷卡。`,
    options: [
      {
        label: '不发，换一张',
        sub: '抽出放入待修盒，再拿下一张牌刷（直接刷下一张好牌也可自动换牌）',
        value: 'skip',
      },
      ...(canManageTags
        ? [
            {
              label: '不发，并标为待修',
              sub: '标记维修中拦截后续误发，抽出放入待修盒',
              value: 'repair',
            },
          ]
        : []),
      {
        label: '仍要发放（应急）',
        sub: '确认已知情，应急加入本单',
        value: 'force',
      },
    ],
  };
}

/**
 * 故障牌下方问句打开期间再次刷卡时的处理策略：
 * - none：当前没在问故障牌，按常规逻辑走
 * - same：员工又刷了同一张红牌，保留下方提示问题，不误放行
 * - switch：员工把红牌放一边、顺手刷了另一张手牌，自动以 skip 关闭当前问句并直接收新牌
 */
export function faultSwipeAction(activeFaultCode: string | null, swipedCode: string): 'none' | 'same' | 'switch' {
  if (!activeFaultCode) return 'none';
  return activeFaultCode === swipedCode ? 'same' : 'switch';
}

/** 应急确认加入某张故障牌后，计算底部男女数量格的新文本（避免在 React state updater 内嵌套 setState） */
export function nextBufAfterManualAdd<B extends Record<string, string>>(buf: B, sex: keyof B & string, nextManualCount: number): B {
  const raw = buf[sex] ?? '';
  const curCnt = /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
  if (nextManualCount > curCnt) return { ...buf, [sex]: String(nextManualCount) };
  return raw.length >= 3 ? { ...buf, [sex]: '' } : buf;
}

/** 处理发卡台故障手牌下方问句的异步决议（拒收 / 标为维修中带 R14 结果待确认 / 应急加入本单） */
export async function resolveFaultTagDecision(opts: {
  tag: BoardTag;
  fault: LockerFaultKind;
  canManageTags: boolean;
  storeId: number;
  staffId: number;
  staffName: string;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  isCurrent: () => boolean;
  onCleanup: () => void;
  onRefresh: () => void;
  onForceAdd: (code: string) => void;
  onSwipeMsg: (m: { tone: 'ok' | 'warn' | 'error'; text: string }) => void;
  onToast: (t: { tone: 'info' | 'error'; title: string; body?: string }) => void;
}): Promise<void> {
  const { tag, fault } = opts;
  const code = tag.code;
  const faultName = lockerFaultLabel(fault);
  let decision: string | null = null;
  try {
    decision = await opts.askFor(buildFaultTagAsk(tag, opts.canManageTags));
  } finally {
    opts.onCleanup();
  }
  if (!opts.isCurrent()) return;
  if (decision === 'repair') {
    const res = await sendTagServiceOp({ storeId: opts.storeId, staffId: opts.staffId, staffName: opts.staffName, tagId: tag.id, code, op: 'repair', reason: faultRepairNote(fault) });
    opts.onRefresh();
    if (res.outcome === 'ok') {
      opts.onSwipeMsg({ tone: 'warn', text: `已拒收 ${code} 并标为维修中，请抽出放入待修盒后换牌` });
      opts.onToast({ tone: 'info', title: `已拒收 ${code} 并标为维修中`, body: '请把这张手牌抽出放入待修盒，换一张好牌再刷' });
    } else if (res.outcome === 'uncertain') {
      opts.onSwipeMsg({ tone: 'warn', text: `${code} 已拒收；标为维修中结果待确认，请在右侧查回或原样重提` });
      opts.onToast({ tone: 'info', title: `结果待确认：标为维修中 ${code}`, body: '未收到结果，已保留原请求；手牌板刷新后自动核对，可查回或原样重提' });
    } else {
      opts.onSwipeMsg({ tone: 'error', text: `${code} 已拒收，未标为维修中：${res.message}` });
      opts.onToast({ tone: 'error', title: `${code} 已拒收，未标为维修中`, body: `${res.message}；请先放入待修盒并换一张好牌` });
    }
    return;
  }
  if (decision !== 'force') {
    opts.onSwipeMsg({ tone: 'warn', text: `已拒收 ${code}（${faultName}），请抽出放入待修盒并换一张好牌` });
    return;
  }
  opts.onForceAdd(code);
  opts.onSwipeMsg({ tone: 'ok', text: `${code}（${faultName}）已按应急加入本单` });
  opts.onToast({ tone: 'info', title: `${code}（${faultName}）已按应急加入本单`, body: '发给客人前请确认柜锁可开或安排工作人员协助' });
}
