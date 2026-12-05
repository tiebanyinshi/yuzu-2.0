// OA-07 员工「办公 → 人脸录入」（docs/OA.md 第 10 节）：拍 3 张不同角度的正脸照（正面、稍向左、稍向右），交人事审核。
// 状态：没录、待审核、已通过、被退回（写了原因，可以重新提交）。已通过的再提交一份新的：新的通过以前照旧用旧的。
// 提交带操作编号、先记在本机再发（sendErpOp）；没收到结果的在页面上方查回、原样重提或作废，确认前不让再提交。只看本人的。
// 人脸 2.0（8.3.79）：先看《人脸信息处理说明》、自己勾选同意（默认不勾）；也可以不同意（打卡改拍自拍、由人事核对）或撤回。
// 每拍一张马上传上去请服务端量一下（一张脸、够大、清楚、亮度、角度），不合格的当场重拍；提交时服务端再量一遍。

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, ScanFace } from 'lucide-react';
import { FACE_PHOTO_COUNT, FACE_PHOTO_LABELS, FACE_STATUS_LABELS, type FaceEnrollSaved, type MyFace } from '@shared/oa';
import { FACE_CONSENT_KIND_LABELS, type FaceCheckResult, type FaceConsentKind, type FaceConsentState } from '@shared/oa-face';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Notice, Skeleton } from '../../components/ui';
import { uploadPhoto } from './oaImage';

const FACE_KEY = ['oa', 'my-face'] as const;
const CONSENT_KEY = ['oa', 'face-consent'] as const;
/** 一张照片：本机预览、传上去以后的附件编号、服务端量的结果（null = 服务不可用，交给人事看） */
type Shot = { file: File; preview: string; imageId: number | null; check: FaceCheckResult | null; checking: boolean; error: string | null };

export function FacePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const q = useQuery({ queryKey: FACE_KEY, queryFn: () => api.get<MyFace>('/api/oa/face/me') });
  const consentQ = useQuery({ queryKey: CONSENT_KEY, queryFn: () => api.get<FaceConsentState>('/api/oa/face/consent') });
  const mine = (op: { staffId?: number }) => op.staffId === session.staff.id;
  const pending = useErpRecorded(['oa_face_enroll']).filter(mine);
  const [shots, setShots] = useState<(Shot | null)[]>(() => Array.from({ length: FACE_PHOTO_COUNT }, () => null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  // 换掉、离开页面时放掉预览
  const previews = useRef<string[]>([]);
  useEffect(() => () => previews.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const patch = (i: number, p: Partial<Shot>) => setShots((s) => s.map((x, k) => (k === i && x ? { ...x, ...p } : x)));
  // 拍好一张：传上去、请服务端量一下
  const setShot = async (i: number, file: File) => {
    const preview = URL.createObjectURL(file);
    previews.current.push(preview);
    setShots((s) => s.map((x, k) => (k === i ? { file, preview, imageId: null, check: null, checking: true, error: null } : x)));
    try {
      const up = await uploadPhoto(file, `人脸-${FACE_PHOTO_LABELS[i]}.jpg`);
      const check = await api.post<FaceCheckResult>('/api/oa/face/check', { imageId: up.id, slot: i });
      patch(i, { imageId: up.id, check, checking: false });
    } catch (e) {
      patch(i, { checking: false, error: `没传上：${errorMessage(e)}；请重拍` });
    }
  };
  const shotOk = (x: Shot | null) => !!x && x.imageId !== null && !x.checking && !x.error && (x.check?.quality?.ok ?? true);
  const ready = shots.every(shotOk);

  const submit = async () => {
    if (pending.length) {
      setError('上一次提交结果待确认：请先在页面上方查回、按原内容重新提交或作废');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const photoIds = shots.map((x) => x!.imageId!);
      const key = uuid();
      await sendErpOp<FaceEnrollSaved>({
        key,
        type: 'oa_face_enroll',
        url: '/api/oa/face/enroll',
        body: { clientKey: key, photoIds, consentVersion: consentQ.data?.version },
        summary: '人脸录入（3 张）',
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: '已提交，等人事审核' });
      setShots(shots.map(() => null));
      void qc.invalidateQueries({ queryKey: FACE_KEY });
    } catch (e) {
      if (e instanceof UncertainError) toast({ tone: 'info', title: '提交结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废。' });
      else if (e instanceof ErpPendingStoreError) setError(e.message);
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const data = q.data;
  const consent = consentQ.data;
  const canSubmit = data && data.latest?.status !== 'pending' && consent?.agreed;
  return (
    <>
      <div className="max-md:hidden">
        <PageHeader dateMode="calendar" title="人脸录入" subtitle="考勤组要人脸的，人脸录入通过审核以后才能打卡" />
      </div>
      <div className="mx-auto w-full max-w-3xl space-y-3 p-3 md:space-y-4 md:p-7">
        <h1 className="text-[17px] font-bold text-ink md:hidden">人脸录入</h1>
        <ErpPendingPanel types={['oa_face_enroll']} filter={mine} className="space-y-2" onFound={() => void qc.invalidateQueries({ queryKey: FACE_KEY })} />
        {q.isPending ? (
          <Skeleton className="h-60" />
        ) : q.isError && !data ? (
          <LoadFailed title="人脸录入没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
        ) : (
          <>
            <Card className="p-5" data-testid="face-status">
              <div className="flex flex-wrap items-center gap-2">
                <ScanFace className="size-5 text-pine" />
                <span className="font-semibold text-ink">现在：</span>
                {data!.status === 'approved' ? (
                  <Badge tone="pine">已通过</Badge>
                ) : data!.status === 'pending' ? (
                  <Badge tone="yuzu">待审核</Badge>
                ) : data!.status === 'rejected' ? (
                  <Badge tone="clay">被退回</Badge>
                ) : (
                  <Badge tone="neutral">还没录</Badge>
                )}
              </div>
              {data!.latest?.status === 'rejected' && data!.latest.reviewNote && <p className="mt-2 text-[13px] text-clay">退回原因：{data!.latest.reviewNote}</p>}
              {data!.approved && data!.latest && data!.latest.id !== data!.approved.id && data!.latest.status === 'pending' && (
                <p className="mt-2 text-[13px] text-ink-3">新提交的一份{FACE_STATUS_LABELS[data!.latest.status]}；通过以前打卡照旧用已通过的那份。</p>
              )}
            </Card>
            {consent ? (
              <ConsentCard state={consent} onChanged={() => void qc.invalidateQueries({ queryKey: FACE_KEY })} />
            ) : consentQ.isError ? (
              <LoadFailed title="同意书没有取回来" onRetry={() => consentQ.refetch()} retrying={consentQ.isFetching} />
            ) : (
              <Skeleton className="h-24" />
            )}
            {!consent?.agreed ? null : canSubmit ? (
              <Card className="space-y-4 p-5" data-testid="face-form">
                <p className="text-[13px] text-ink-3">
                  光线充足、不戴帽子口罩，各拍一张：{FACE_PHOTO_LABELS.join('、')}。{data!.status === 'approved' ? '再交一份新的，通过以后替换现在的。' : ''}
                </p>
                <div className="grid grid-cols-3 gap-3">
                  {shots.map((s, i) => (
                    <div key={i} className="flex flex-col items-center gap-2">
                      <button
                        type="button"
                        onClick={() => inputs.current[i]?.click()}
                        className="tap relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg border border-dashed border-line-strong bg-paper"
                        data-testid={`face-shot-${i}`}
                      >
                        {s ? <img src={s.preview} alt={FACE_PHOTO_LABELS[i]} className="size-full object-cover" /> : <Camera className="size-7 text-ink-4" />}
                      </button>
                      <span className="text-[13px] text-ink-2">{FACE_PHOTO_LABELS[i]}</span>
                      {s && <ShotVerdict shot={s} />}
                      <input
                        ref={(el) => {
                          inputs.current[i] = el;
                        }}
                        type="file"
                        accept="image/*"
                        capture="user"
                        className="hidden"
                        data-testid={`face-input-${i}`}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (f) void setShot(i, f);
                        }}
                      />
                    </div>
                  ))}
                </div>
                {error && (
                  <Notice tone="error" data-testid="face-error">
                    {error}
                  </Notice>
                )}
                <div className="flex justify-end">
                  <Button variant="primary" loading={busy} disabled={busy || !ready} onClick={() => void submit()} data-testid="face-submit">
                    提交审核
                  </Button>
                </div>
              </Card>
            ) : (
              <Card className="p-5 text-[13px] text-ink-3">已经提交了一份，等人事审核完再提交新的。</Card>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** 一张照片的核对结果 */
function ShotVerdict({ shot }: { shot: Shot }) {
  if (shot.checking) return <span className="text-[12px] text-ink-3">正在核对…</span>;
  if (shot.error) return <span className="text-center text-[12px] text-clay">{shot.error}</span>;
  const quality = shot.check?.quality;
  if (!quality) return <span className="text-center text-[12px] text-ink-3">{shot.check?.note ?? '已传上'}</span>;
  return quality.ok ? (
    <span className="text-[12px] text-pine" data-testid="face-shot-ok">
      合格
    </span>
  ) : (
    <span className="text-center text-[12px] text-clay" data-testid="face-shot-bad">
      {quality.issues.join('、')}，请重拍
    </span>
  );
}

/** 《人脸信息处理说明》：同意（默认不勾，自己勾选）、不同意（打卡改拍自拍）、撤回 */
function ConsentCard({ state, onChanged }: { state: FaceConsentState; onChanged: () => void }) {
  const qc = useQueryClient();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<FaceConsentKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const send = async (kind: FaceConsentKind) => {
    setBusy(kind);
    setError(null);
    try {
      // 按结果幂等：没收到结果的再点一次就行
      const next = await api.post<FaceConsentState>('/api/oa/face/consent', { kind, version: state.version });
      qc.setQueryData(CONSENT_KEY, next);
      setConfirmRevoke(false);
      onChanged();
    } catch (e) {
      setError(e instanceof UncertainError ? '没收到结果：刷新页面看是不是已经记上了' : errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  if (state.agreed) {
    return (
      <Card className="space-y-2 p-5" data-testid="face-consent">
        <p className="text-[13px] text-ink-2">
          你已同意《人脸信息处理说明》（{state.latest ? new Date(state.latest.at).toLocaleDateString('zh-CN') : ''}）。照片只在门店自己的服务器上处理，不交给第三方。
        </p>
        {confirmRevoke ? (
          <Notice tone="warning" title="撤回同意">
            撤回后马上停用你的人脸录入、删掉人脸特征与录入照片；要人脸的考勤组打卡改拍一张自拍，由人事核对。
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setConfirmRevoke(false)}>
                不撤回
              </Button>
              <Button size="sm" variant="danger" loading={busy === 'revoke'} onClick={() => void send('revoke')} data-testid="face-consent-revoke-confirm">
                撤回同意并删除
              </Button>
            </div>
          </Notice>
        ) : (
          <button type="button" className="text-[12px] text-ink-3 underline" onClick={() => setConfirmRevoke(true)} data-testid="face-consent-revoke">
            撤回同意
          </button>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </Card>
    );
  }
  return (
    <Card className="space-y-3 p-5" data-testid="face-consent">
      <p className="text-[14px] font-semibold text-ink">《人脸信息处理说明》</p>
      {state.optedOut && state.latest && (
        <Notice tone="info">你现在{FACE_CONSENT_KIND_LABELS[state.latest.kind]}：要人脸的考勤组打卡拍一张自拍，由人事核对。想改用刷脸的，看过下面的说明再同意。</Notice>
      )}
      <p className="whitespace-pre-line text-[13px] leading-relaxed text-ink-2">{state.text}</p>
      <ConfirmCheck checked={checked} onChange={setChecked}>
        我已看过上面的说明，同意门店系统处理我的人脸信息
      </ConfirmCheck>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        {!state.optedOut && (
          <Button variant="ghost" loading={busy === 'decline'} disabled={!!busy} onClick={() => void send('decline')} data-testid="face-consent-decline">
            不同意，打卡用自拍
          </Button>
        )}
        <Button variant="primary" loading={busy === 'agree'} disabled={!!busy || !checked} onClick={() => void send('agree')} data-testid="face-consent-agree">
          同意并开始录入
        </Button>
      </div>
    </Card>
  );
}
