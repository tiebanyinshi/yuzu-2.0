import { useEffect, useState } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { matchTags, normalizeTagCode, tagBlockedText, tagIssuable, uniqueTagMatch, ZONE_LABELS, type BoardTag, type FrontdeskBoardRules, type VisitDetail } from '@shared/frontdesk';
import { grantCovers, type VipGrant } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { useReasons, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { Button, ConfirmCheck, Field, Input, Notice } from '../../components/ui';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { cardProblem } from '@shared/frontdesk-risk';
import { ReaderStatusLine, TagCardInput, type CardMessage, type TagCardInputProps } from './TagCardInput';
import { VipChip } from './parts';
import { PendingPanel, useFrontdeskOp } from './pending';

// ───────────────────────── 换牌 ─────────────────────────

const LOST_REASON = '手牌丢失';
const GRANT_ERRORS = ['VIP_AUTH_REQUIRED', 'GRANT_INVALID', 'GRANT_USED', 'GRANT_EXPIRED', 'GRANT_SCOPE'];

export function SwapDialog({
  open,
  visit,
  tags,
  rules,
  lost,
  onClose,
  onDone,
}: {
  open: boolean;
  visit: VisitDetail;
  tags: BoardTag[];
  rules: FrontdeskBoardRules | undefined;
  /** 手牌丢失（8.1.15，从「异常处置」进来）：原因、锁定原手牌、丢牌赔偿都预先选好，一步走完「锁旧牌、收赔付、换新牌」 */
  lost?: boolean;
  onClose: () => void;
  onDone: (v: VisitDetail) => void;
}) {
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [lockOld, setLockOld] = useState(false);
  /** 丢牌赔偿（店主 #30：固定 200 元，挂到客人账单）；勾选时原手牌必须同时锁定 */
  const [chargeFee, setChargeFee] = useState(false);
  const [grant, setGrant] = useState<VipGrant | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const fee = rules?.lostTagFeeCents ?? 0;
  const session = useSession();
  const swapReasons = useReasons('swapReasons');
  // 这位客人上一笔换牌结果待确认时，先处理那一笔
  const op = useFrontdeskOp<VisitDetail>({
    type: 'tag_swap',
    visitId: visit.id,
    staffName: session.staff.displayName,
    pick: (found) => ('visit' in found ? found.visit : null),
  });
  /** 刷新牌带出牌号（8.1.15）：最近一次读卡的结果 */
  const [cardNote, setCardNote] = useState<CardMessage | null>(null);
  useResetOnOpen(open, () => {
    setCode('');
    setReason(lost ? LOST_REASON : '');
    setLockOld(!!lost);
    setChargeFee(!!lost && fee > 0);
    setGrant(null);
    setCardNote(null);
    op.clearError();
  });
  useEffect(() => {
    if (op.state.phase === 'error' && op.state.code && GRANT_ERRORS.includes(op.state.code)) setGrant(null);
  }, [op.state]);

  const free = tags.filter((t) => t.zone === visit.zone && tagIssuable(t));
  const c = normalizeTagCode(code);
  const target = tags.find((t) => t.code === c);
  const problem = !c
    ? null
    : !target
      ? `没有牌号 ${c}`
      : target.code === visit.tag.code
        ? '这就是客人现在的手牌'
        : target.zone !== visit.zone
          ? `${c} 是${ZONE_LABELS[target.zone].title}牌，客人是${ZONE_LABELS[visit.zone].title}`
          : target.visit
            ? `${c} 已在店`
            : tagBlockedText(target);
  // 只输了末位且对上多张空闲牌时，列出候选让员工点选，不自动取第一张
  const candidates = c && !target ? matchTags(free, c).slice(0, 8) : [];
  // VIP 柜：按这位客人的档级能用的柜子等级（散客为 0）
  const guestLevel = visit.memberGrade?.lockerLevel ?? 0;
  const vipShort = !!target && !problem && target.kind === 'vip' && guestLevel < target.vipLevel!;
  const overrideOn = !!rules?.vipOverrideEnabled;
  const needs = vipShort ? [{ code: target!.code, memberId: visit.member?.id ?? null }] : [];
  const grantOk = needs.length === 0 || (!!grant && grantCovers(grant.scope, needs) && new Date(grant.expiresAt).getTime() > Date.now());
  const ready = !!target && !problem && reason.trim().length >= 2 && (!vipShort || (overrideOn && grantOk)) && (!chargeFee || lockOld);
  const guestText = visit.member ? `会员「${visit.member.name}」（${visit.memberGrade?.label ?? ''}，能用 ${guestLevel} 级柜）` : '散客';
  const locked = op.locked;
  const edit = (fn: () => void) => {
    if (locked) return;
    op.clearError();
    fn();
  };

  const submit = async () => {
    const r = await op.submit((key) => ({
      url: `/api/frontdesk/visits/${visit.id}/swap`,
      body: {
        clientKey: key,
        toTagCode: c,
        reason: reason.trim(),
        lockOld,
        lostFee: chargeFee ? fee : null,
        // 8.2.27：丢牌换牌锁了原牌的，原牌进挂失清单
        lost: !!lost && lockOld,
        vipGrantId: needs.length && grant ? grant.grantId : null,
      },
      tagCodes: [visit.tag.code, c],
      summary: `换牌 ${visit.tag.code} → ${c}（${reason.trim()}${chargeFee ? `，丢牌赔偿 ${formatYuan(fee)}` : ''}）`,
      amount: chargeFee ? fee : null,
    }));
    if (r) onDone(r);
  };

  return (
    <Dialog
      open={open}
      onClose={op.busy ? () => {} : onClose}
      title={`${lost ? '手牌丢失 · 换牌' : '换牌'} · ${visit.tag.code}`}
      description={lost ? '锁旧牌、收赔付、换新牌一步走完：账单跟着客人走，原手牌锁定后不会再发出' : '账单跟着客人走：换牌后原有消费明细全部保留在新手牌上'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={!ready || op.locked} loading={op.busy} onClick={submit} data-testid="swap-submit">
            确认换牌
          </Button>
        </>
      }
    >
      <PendingPanel op={op} onResolved={onDone} />
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <div className="rounded-lg border border-line bg-paper px-4 py-2.5 text-center">
            <p className="text-[12px] text-ink-3">原手牌</p>
            <p className="num text-[22px] font-bold">{visit.tag.code}</p>
          </div>
          <ArrowRight className="size-5 text-ink-3" />
          <div className="flex-1">
            <Field
              label="新手牌"
              htmlFor="swap-code"
              error={candidates.length ? null : problem}
              hint={
                !c && free[0]
                  ? `同分区空闲牌如 ${free
                      .slice(0, 4)
                      .map((t) => t.code)
                      .join('、')}`
                  : undefined
              }
            >
              {/* 新牌可以刷卡带出（8.1.15）：要同分区的空闲牌；读不出来的原因写在上面那一行 */}
              <TagCardInput
                id="swap-code"
                autoFocus
                value={code}
                disabled={locked}
                onChange={(v) => edit(() => setCode(v))}
                onBlur={() => {
                  if (c && !target) {
                    const m = uniqueTagMatch(free, c);
                    if (m) setCode(m.code);
                  }
                }}
                isTagCode={(v) => matchTags(tags, v).length > 0}
                listening={open && !locked}
                showStatus={false}
                showMessage={false}
                onMessage={setCardNote}
                check={(found) => cardProblem(found, visit.zone, (z) => ZONE_LABELS[z].title)}
                okText={(found) => `已读到 ${found.tag.code}，核对后点「确认换牌」`}
                invalid={!!problem}
                placeholder={`${ZONE_LABELS[visit.zone].title}牌号`}
                ariaLabel="新手牌"
                inputClassName="num text-[18px] font-bold"
              />
              {candidates.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]" data-testid="swap-candidates">
                  <span className="font-semibold text-yuzu-deep">匹配多张，请点选实际拿到的：</span>
                  {candidates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => edit(() => setCode(t.code))}
                      className="tap relative num h-8 rounded-full border border-line bg-card px-3 font-bold text-ink-2 hover:border-pine hover:text-pine"
                    >
                      {t.code}
                    </button>
                  ))}
                </div>
              )}
            </Field>
          </div>
        </div>
        <ReaderStatusLine message={cardNote} />
        <Field label="换牌原因">
          <div className="flex flex-wrap gap-1.5">
            {swapReasons.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() =>
                  edit(() => {
                    setReason(r);
                    // 8.2.1（会议纪要「会所管理系统演示」一.2）：柜子打不开、顾客要求换柜等正常换牌不锁原牌；只有丢牌锁原牌并收赔偿
                    setLockOld(r === LOST_REASON);
                    setChargeFee(r === LOST_REASON && fee > 0);
                  })
                }
                className={cn(
                  'tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold',
                  reason === r ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
                )}
              >
                {r}
              </button>
            ))}
          </div>
          <Input value={reason} disabled={locked} onChange={(e) => edit(() => setReason(e.target.value))} placeholder="或填写其他原因" maxLength={100} className="mt-2" />
        </Field>
        {fee > 0 && (
          <ConfirmCheck
            checked={chargeFee}
            onChange={(v) =>
              edit(() => {
                setChargeFee(v);
                if (v) setLockOld(true);
              })
            }
          >
            收取丢牌赔偿 <span className="num">{formatYuan(fee)}</span>
            <span className="block text-[12.5px] font-normal text-ink-3">挂到这位客人的账单（来源「其他」），原手牌同时锁定</span>
          </ConfirmCheck>
        )}
        <ConfirmCheck checked={lockOld} onChange={(v) => edit(() => setLockOld(v || chargeFee))}>
          同时锁定原手牌 {visit.tag.code}
          <span className="block text-[12.5px] font-normal text-ink-3">
            {chargeFee ? '收取丢牌赔偿时原手牌必须锁定，找回后由店主解锁' : '只有丢牌默认锁定；柜锁故障、换柜等正常换牌不锁，确实坏了要停用的再勾选，修好后由店主解锁'}
          </span>
        </ConfirmCheck>
        {vipShort && (
          <Notice
            tone={!overrideOn ? 'error' : grantOk ? 'success' : 'warning'}
            icon={<ShieldCheck className="size-4" />}
            title={
              <span className="flex items-center gap-1.5">
                <VipChip level={target!.vipLevel!} /> {target!.code} 是第 {target!.vipLevel} 级 VIP 柜，{guestText}不够
              </span>
            }
          >
            {!overrideOn ? (
              '请换普通柜或等级相符的 VIP 柜。'
            ) : grantOk && grant ? (
              `已由${grant.approverName}当场授权，${formatTime(grant.expiresAt)} 前有效。`
            ) : (
              <span className="flex flex-wrap items-center gap-3">
                需值班经理、店总或店主当场授权。
                <Button size="sm" variant="secondary" icon={<ShieldCheck className="size-4" />} disabled={locked} onClick={() => setAuthOpen(true)} data-testid="request-authorize">
                  请经理授权
                </Button>
              </span>
            )}
          </Notice>
        )}
        {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}
      </div>
      <AuthorizeDialog
        open={authOpen}
        request={{ purpose: 'vip_tag', scope: { tags: needs } }}
        lines={target ? [`${guestText} · 换到 VIP 柜 ${target.code}（第 ${target.vipLevel} 级）`] : []}
        onClose={() => setAuthOpen(false)}
        onGranted={(g) => {
          setGrant(g);
          setAuthOpen(false);
          op.clearError();
        }}
      />
    </Dialog>
  );
}

/**
 * 在店客人的牌号框（8.1.16 房态中心登记用，docs/ROOM_CENTER_V8115.md 第 7.2 节）：就是 TagCardInput（读卡器刷到的先按芯片号查绑定、随时能手输），
 * 刷到的牌要是在店的（有来访）——空闲、停用、锁定的写明原因。
 * 放在这里（已经引了 TagCardInput 的模块）给房态中心用，不让房态中心直接引 TagCardInput：多一个模块直接引它，打包时前台的共用代码
 * （手牌状态章、前台的取数等）会被挤进首屏主包，主包超过 check:bundle 的上限（8.1.16 实测 881 KB → 903 KB）。
 */
export function InStoreTagInput(props: Omit<TagCardInputProps, 'check' | 'okText'>) {
  return (
    <TagCardInput
      {...props}
      check={(found) => (found.state === 'in_use' ? null : `手牌 ${found.tag.code} 现在没有在店的客人（要先在发卡台接待、领手牌）`)}
      okText={(found) => `已读到 ${found.tag.code}，带出这位客人`}
    />
  );
}
