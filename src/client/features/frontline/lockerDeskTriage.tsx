/**
 * 柜况页「红牌清池下架 · 已修好待上架 · 扫牌快速分拣」工作视图（店主 2026-12-31）：
 * 零提示音，全视觉大字反馈 + 复用柜况页底部「就地问一句」确认批量操作。
 */
import { useState } from 'react';
import { CheckCircle2, ClipboardCopy, Printer, ScanLine, ShieldAlert, Wrench, X } from 'lucide-react';
import type { BoardTag } from '@shared/frontdesk';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { lockerFaultLabel } from './issueDeskFault';
import { zoneTitle } from './lockerDeskModel';
import { formatOffShelfChecklist, type ManualRepairGroup, type TriageOffShelfGroup, type TriageRecoveredItem, type TriageScanEntry } from './lockerDeskTriageModel';
import { ASK_TAGS, NEED_TAGS } from './tagPoolAccess';

export type TriageTab = 'off_shelf' | 'recovered' | 'manual' | 'scan';

export function LockerTriagePanel({
  storeName,
  tab,
  setTab,
  groups,
  recovered,
  manualGroups,
  restoreResults,
  scans,
  canTags,
  busy,
  onClose,
  onPickTag,
  onBatchMarkRepair,
  onBatchRestore,
  onClearScans,
  onNotify,
}: {
  storeName: string;
  tab: TriageTab;
  setTab: (t: TriageTab) => void;
  groups: readonly TriageOffShelfGroup[];
  recovered: readonly TriageRecoveredItem[];
  manualGroups: readonly ManualRepairGroup[];
  restoreResults: readonly string[];
  scans: readonly TriageScanEntry[];
  canTags: boolean;
  busy: boolean;
  onClose: () => void;
  onPickTag: (tag: BoardTag) => void;
  onBatchMarkRepair: (targets: readonly BoardTag[], sourceLabel: string) => void;
  onBatchRestore: (targets: readonly BoardTag[], manualZone?: string) => void;
  onClearScans: () => void;
  onNotify: (tone: 'ok' | 'warn' | 'error', title: string, body?: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const allOffShelf = groups.flatMap((g) => g.items);
  const idleOffShelf = allOffShelf.filter((x) => !x.inUse).map((x) => x.tag);
  const lockFaultCount = allOffShelf.filter((x) => x.fault === 'lock_fault').length;
  const commFaultCount = allOffShelf.filter((x) => x.fault === 'comm_fault').length;

  const manualCount = manualGroups.reduce((total, g) => total + g.tags.length, 0);
  const latestScan = scans[0] ?? null;
  const scanOkCount = scans.filter((s) => s.verdict === 'ok').length;
  const scanBadEntries = scans.filter((s) => s.verdict === 'fault_active' || s.verdict === 'isolated' || s.verdict === 'in_use');
  const scanUnmarkedFaultIds = new Set(scans.filter((s) => s.verdict === 'fault_active' && s.tagId).map((s) => s.tagId!));
  const scanUnmarkedTags = allOffShelf.filter((x) => !x.inUse && scanUnmarkedFaultIds.has(x.tag.id)).map((x) => x.tag);

  const copyChecklist = async () => {
    const text = formatOffShelfChecklist(groups, storeName);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onNotify('ok', '已复制红牌下架清单', `共 ${allOffShelf.length} 个红牌，可直接发给发卡台或工程部`);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify('warn', '浏览器未授予剪贴板权限', '请点击「打印清单」直接打印或手动复制');
    }
  };

  const printChecklist = () => {
    const text = formatOffShelfChecklist(groups, storeName);
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) {
      frame.remove();
      onNotify('warn', '无法调用打印预览', '请改用「复制下架清单」后打印');
      return;
    }
    const pre = doc.createElement('pre');
    pre.style.cssText = 'font: 14px/1.7 -apple-system, BlinkMacSystemFont, "PingFang SC", monospace; white-space: pre-wrap; padding: 20px;';
    pre.textContent = text;
    doc.title = `${storeName} · 红牌物理下架清单`;
    doc.body.appendChild(pre);
    const cleanup = () => window.setTimeout(() => frame.remove(), 500);
    win.addEventListener('afterprint', cleanup, { once: true });
    win.focus();
    win.print();
    window.setTimeout(() => frame.remove(), 30_000);
  };

  return (
    <section className="flex min-h-[360px] min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="locker-triage">
      <div className="shrink-0 space-y-2 border-b border-line px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[15px] font-bold">维修上架 · 扫牌分拣</span>
          <button
            type="button"
            onClick={onClose}
            className="tap relative ml-auto flex h-8 items-center gap-1 rounded-full border border-line bg-paper-2 px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
            data-testid="locker-triage-close"
          >
            <X className="size-3.5" /> 返回柜况 <Kbd>Esc</Kbd>
          </button>
        </div>

        {/* 没有这项权限的看不到「标为待修」「恢复上架」的按钮：写清要什么、找谁，他还能做什么（试营业前排查，2026-12-31） */}
        {!canTags && (
          <p className="text-[12.5px] text-ink-2" data-testid="locker-triage-no-perm">
            标为待修、恢复上架{NEED_TAGS}，{ASK_TAGS}。你可以先复制、打印清单，扫牌分拣。
          </p>
        )}

        <div role="tablist" aria-label="清池分拣模式" className="flex flex-wrap gap-1.5">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'off_shelf'}
            onClick={() => setTab('off_shelf')}
            className={cn(
              'tap relative flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold',
              tab === 'off_shelf' ? 'border-clay bg-clay text-paper' : 'border-line bg-paper-2 text-ink-2',
            )}
            data-testid="triage-tab-off-shelf"
          >
            <ShieldAlert className="size-3.5" />
            待下架红牌 <span className="num">{allOffShelf.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'recovered'}
            onClick={() => setTab('recovered')}
            className={cn(
              'tap relative flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold',
              tab === 'recovered' ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2',
            )}
            data-testid="triage-tab-recovered"
          >
            <CheckCircle2 className="size-3.5" />
            锁已恢复 <span className="num">{recovered.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'manual'}
            onClick={() => setTab('manual')}
            className={cn(
              'tap relative flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold',
              tab === 'manual' ? 'border-ink bg-ink text-paper' : 'border-line bg-paper-2 text-ink-2',
            )}
            data-testid="triage-tab-manual"
          >
            <Wrench className="size-3.5" /> 人工验收 <span className="num">{manualCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'scan'}
            onClick={() => setTab('scan')}
            className={cn(
              'tap relative flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold',
              tab === 'scan' ? 'border-ink bg-ink text-paper' : 'border-line bg-paper-2 text-ink-2',
            )}
            data-testid="triage-tab-scan"
          >
            <ScanLine className="size-3.5" />
            扫牌快速分拣 {scans.length > 0 && <span className="num">({scans.length})</span>}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {(tab === 'manual' || tab === 'recovered') && restoreResults.length > 0 && (
          <div role="status" className="mb-2 flex max-h-24 flex-wrap gap-x-3 gap-y-1 overflow-y-auto text-[13px] font-semibold" data-testid="triage-restore-results">
            {restoreResults.map((result) => (
              <span key={result}>{result}</span>
            ))}
          </div>
        )}
        {tab === 'manual' ? (
          <div className="space-y-3 text-[13px]">
            <p className="text-ink-2">逐柜检查并试锁，勾选验收通过的手牌。仍报锁故障的柜先检修。</p>
            {!manualCount && <p>暂无可验收的人工报修手牌</p>}
            {manualGroups.map((group) => (
              <ManualZone key={group.key} group={group} busy={busy} canTags={canTags} restore={onBatchRestore} />
            ))}
          </div>
        ) : tab === 'off_shelf' ? (
          <div className="space-y-3" data-testid="triage-off-shelf">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-line bg-paper-2 px-3.5 py-2.5 text-[13px]">
              <div className="space-y-0.5">
                <p className="font-semibold text-ink">
                  当前仍在正常发牌池中的红牌共 <b className="num text-clay">{allOffShelf.length}</b> 个
                  <span className="ml-2 text-[12.5px] font-normal text-ink-2">
                    （锁异常 <b className="num">{lockFaultCount}</b> · 锁离线 <b className="num">{commFaultCount}</b> · 空闲立即可抽 <b className="num">{idleOffShelf.length}</b>）
                  </span>
                </p>
                <p className="text-[12px] text-ink-3">建议交接班按清单把物理手牌抽出放入「红牌待修盒」，再一键标为维修中，彻底避免一线发牌撞红牌。</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={allOffShelf.length === 0}
                  onClick={() => void copyChecklist()}
                  className="tap relative flex h-8 items-center gap-1 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold text-ink-2 disabled:opacity-50"
                  data-testid="triage-copy-list"
                >
                  <ClipboardCopy className="size-3.5" />
                  {copied ? '已复制' : '复制下架清单'}
                </button>
                <button
                  type="button"
                  disabled={allOffShelf.length === 0}
                  onClick={printChecklist}
                  className="tap relative flex h-8 items-center gap-1 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold text-ink-2 disabled:opacity-50"
                  data-testid="triage-print-list"
                >
                  <Printer className="size-3.5" />
                  打印清单
                </button>
                {canTags && idleOffShelf.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onBatchMarkRepair(idleOffShelf, '全店空闲红牌')}
                    className="tap relative flex h-8 items-center gap-1 rounded-full border border-clay bg-clay px-3 text-[12.5px] font-semibold text-paper disabled:opacity-50"
                    data-testid="triage-batch-repair"
                  >
                    <Wrench className="size-3.5" />
                    批量标为待修（{idleOffShelf.length}）
                  </button>
                )}
              </div>
            </div>

            {groups.length === 0 ? (
              <div className="rounded-[12px] border border-pine/30 bg-pine-soft/40 px-4 py-6 text-center text-[13.5px] font-semibold text-pine" data-testid="triage-off-shelf-empty">
                暂无明确报离线或异常的手牌。
              </div>
            ) : (
              <div className="space-y-3">
                {groups.map((g) => {
                  const groupIdle = g.items.filter((x) => !x.inUse).map((x) => x.tag);
                  return (
                    <div key={g.groupKey} className="rounded-[12px] border border-line bg-paper-2/50 p-3" data-testid={`triage-group-${g.groupKey}`}>
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13.5px] font-bold text-ink">
                          {g.groupLabel}
                          <span className="ml-2 text-[12px] font-normal text-ink-2">
                            共 <b className="num">{g.items.length}</b> 个（空闲 <b className="num">{g.idleCount}</b>
                            {g.inUseCount > 0 ? ` · 在用 ${g.inUseCount}` : ''}）
                          </span>
                        </span>
                        {canTags && groupIdle.length > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onBatchMarkRepair(groupIdle, `${g.groupLabel} 空闲红牌`)}
                            className="h-7 rounded-full border border-clay/60 bg-card px-2.5 text-[12px] font-semibold text-clay hover:bg-clay hover:text-paper disabled:opacity-50"
                          >
                            仅标本区待修（{groupIdle.length}）
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {g.items.map((it) => (
                          <button
                            key={it.tag.id}
                            type="button"
                            onClick={() => onPickTag(it.tag)}
                            className={cn(
                              'num flex items-center gap-1 rounded-md border px-2 py-1 text-[12.5px] font-semibold',
                              it.inUse ? 'border-yuzu bg-yuzu-soft/70 text-yuzu-deep' : 'border-clay/50 bg-clay-soft/60 text-clay hover:border-clay',
                            )}
                            title={`${it.tag.code} · ${lockerFaultLabel(it.fault)}${it.inUse ? '（客人在用，待离场后收回待修）' : '（空闲，可物理抽离并标待修）'}`}
                          >
                            <span>{it.tag.code}</span>
                            <span className="rounded-sm bg-card/80 px-1 text-[12px] font-bold">{it.fault === 'lock_fault' ? '异常' : '离线'}</span>
                            {it.inUse && <span className="rounded-sm bg-yuzu px-1 text-[12px] font-bold text-on-bright">在用</span>}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : tab === 'recovered' ? (
          <div className="space-y-3" data-testid="triage-recovered">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-line bg-paper-2 px-3.5 py-2.5 text-[13px]">
              <div className="space-y-0.5">
                <p className="font-semibold text-ink">
                  已修好待重新上架 <b className="num text-pine">{recovered.length}</b> 个
                </p>
                <p className="text-[12px] text-ink-3">只恢复因锁故障下架、已回报正常的手牌。门坏、漏水等请到「人工验收」。</p>
              </div>
              {canTags && recovered.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onBatchRestore(recovered.map((r) => r.tag))}
                  className="tap relative flex h-8 items-center gap-1 rounded-full border border-pine bg-pine px-3 text-[12.5px] font-semibold text-paper disabled:opacity-50"
                  data-testid="triage-batch-restore"
                >
                  <CheckCircle2 className="size-3.5" />
                  全部恢复上架（{recovered.length}）
                </button>
              )}
            </div>

            {recovered.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-ink-3" data-testid="triage-recovered-empty">
                当前没有「因锁故障标维修、锁已恢复正常」的待上架手牌。
              </p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                {recovered.map((r) => (
                  <div key={r.tag.id} className="flex items-center justify-between gap-2 rounded-[10px] border border-pine/40 bg-pine-soft/30 px-3 py-2">
                    <button type="button" onClick={() => onPickTag(r.tag)} className="text-left">
                      <span className="num block text-[14px] font-bold text-ink">{r.tag.code}</span>
                      <span className="block text-[12px] text-ink-2">
                        {r.groupLabel} · 原{r.prevStatus === 'repair' ? '维修中' : '暂停'}
                      </span>
                    </button>
                    {canTags && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onBatchRestore([r.tag])}
                        className="h-7 shrink-0 rounded-full border border-pine bg-card px-2.5 text-[12px] font-semibold text-pine hover:bg-pine hover:text-paper disabled:opacity-50"
                      >
                        恢复上架
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3" data-testid="triage-scan">
            {/* 超大号纯视觉分拣结果卡（严格无提示音） */}
            <div
              role="status"
              className={cn(
                'rounded-[14px] border-2 px-5 py-6 text-center',
                !latestScan
                  ? 'border-dashed border-line-strong bg-paper-2/60 text-ink-2'
                  : latestScan.verdict === 'ok'
                    ? 'border-pine bg-pine-soft/60 text-pine'
                    : latestScan.verdict === 'fault_active'
                      ? 'border-clay bg-clay-soft text-clay'
                      : 'border-yuzu bg-yuzu-soft/70 text-yuzu-deep',
              )}
              data-testid="triage-scan-banner"
            >
              {latestScan ? (
                <>
                  <p className="num text-[26px] leading-tight font-extrabold">{latestScan.headline}</p>
                  <p className="mt-1.5 text-[14px] font-semibold opacity-90">{latestScan.detail}</p>
                </>
              ) : (
                <>
                  <p className="text-[18px] font-bold text-ink">请拿起一摞回收手牌，在读卡器上连续滴卡</p>
                  <p className="mt-1 text-[13px] text-ink-3">也可在底部输入框敲牌号回车；绿屏放发卡架，红屏直接挑进待修盒（静默分拣，无提示音）</p>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-line bg-paper-2 px-3.5 py-2 text-[13px]">
              <span>
                本次已扫 <b className="num">{scans.length}</b> 张 · 可放发卡架 <b className="num text-pine">{scanOkCount}</b> 张 · 筛出异常/隔离{' '}
                <b className="num text-clay">{scanBadEntries.length}</b> 张 · 待核对 {scans.length - scanOkCount - scanBadEntries.length} 张
              </span>
              <div className="flex flex-wrap gap-1.5">
                {canTags && scanUnmarkedTags.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onBatchMarkRepair(scanUnmarkedTags, '本次扫牌筛出的红牌')}
                    className="h-8 rounded-full border border-clay bg-clay px-3 text-[12.5px] font-semibold text-paper disabled:opacity-50"
                    data-testid="triage-scan-mark-repair"
                  >
                    将筛出的 {scanUnmarkedTags.length} 张红牌标为待修
                  </button>
                )}
                {scans.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearScans}
                    className="h-8 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold text-ink-2"
                    data-testid="triage-scan-clear"
                  >
                    清空记录
                  </button>
                )}
              </div>
            </div>

            {scans.length > 0 && (
              <ul className="space-y-1.5" data-testid="triage-scan-list">
                {scans.slice(0, 40).map((s, idx) => (
                  <li
                    key={`${s.code}-${s.at}-${idx}`}
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3 py-1.5 text-[13px]',
                      s.verdict === 'ok'
                        ? 'border-line bg-card text-ink-2'
                        : s.verdict === 'fault_active'
                          ? 'border-clay/60 bg-clay-soft/50 text-clay'
                          : 'border-yuzu/60 bg-yuzu-soft/50 text-yuzu-deep',
                    )}
                  >
                    <span className="font-bold">{s.headline}</span>
                    <span className="text-[12px] opacity-85">{s.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function ManualZone({ group, busy, canTags, restore }: { group: ManualRepairGroup; busy: boolean; canTags: boolean; restore: (tags: BoardTag[], key: string) => void }) {
  const [checked, setChecked] = useState<Map<number, string>>(new Map());
  const selected = group.tags.filter((t) => t.serviceVersion && checked.get(t.id) === t.serviceVersion);
  return (
    <section className="border-t border-line pt-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">
          {zoneTitle(group.key)} · {group.tags.length} 张
        </h3>
        {canTags && (
          <button
            type="button"
            disabled={busy || !selected.length}
            onClick={() => restore(selected, group.key)}
            className="tap relative h-9 rounded-full bg-pine px-3 font-semibold text-paper disabled:opacity-50"
            data-testid={`triage-restore-${group.key}`}
          >
            恢复已验收（{selected.length}）
          </button>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-1">
        {group.tags.map((t) => (
          <label key={t.id} className="flex min-h-10 items-center gap-2 rounded-lg bg-paper-2 px-2 py-1.5">
            {canTags && (
              <input
                type="checkbox"
                aria-label={`${t.code} 已验收`}
                className="size-5 shrink-0 accent-pine"
                disabled={busy || !t.serviceVersion}
                checked={!!t.serviceVersion && checked.get(t.id) === t.serviceVersion}
                onChange={(e) => {
                  const next = new Map(checked);
                  if (e.target.checked && t.serviceVersion) next.set(t.id, t.serviceVersion);
                  else next.delete(t.id);
                  setChecked(next);
                }}
              />
            )}
            <b className="num">{t.code}</b>
            <span className="min-w-0 break-all text-ink-2">{t.serviceNote || '报修时未写原因'}</span>
          </label>
        ))}
      </div>
    </section>
  );
}
