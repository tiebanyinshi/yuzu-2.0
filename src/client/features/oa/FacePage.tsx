// OA-07 员工「办公 → 人脸录入」（docs/OA.md 第 10 节）：录一遍人脸，交人事审核。
// 状态：没录、待审核、已通过、被退回（写了原因，可以重新提交）。已通过的再提交一份新的：新的通过以前照旧用旧的。
// 提交带操作编号、先记在本机再发（sendErpOp）；没收到结果的在页面上方查回、原样重提或作废，确认前不让再提交。只看本人的。
// 人脸 2.0（8.3.81）：先看《人脸信息处理说明》、自己勾选同意（默认不勾）；也可以不同意（打卡改拍自拍、由人事核对）或撤回。
// 动态录入（店主 2026-12-05：不要 3 张照片，做成转头、有语音提示的）：开摄像头、照着语音正对、向左、向右转头，
// 服务端判活体与质量、挑出正面、向左、向右三帧当录入照片；不合格当场重来，录好了再提交（带拍摄编号 captureId）。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanFace } from 'lucide-react';
import { FACE_STATUS_LABELS, type FaceEnrollSaved, type MyFace } from '@shared/oa';
import { FACE_CONSENT_KIND_LABELS, type FaceConsentKind, type FaceConsentState } from '@shared/oa-face';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Notice, Skeleton } from '../../components/ui';
import { FaceEnrollCapture, liveCameraSupported, type FaceCaptureDone } from './FaceCapture';

const FACE_KEY = ['oa', 'my-face'] as const;
const CONSENT_KEY = ['oa', 'face-consent'] as const;

export function FacePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const q = useQuery({ queryKey: FACE_KEY, queryFn: () => api.get<MyFace>('/api/oa/face/me') });
  const consentQ = useQuery({ queryKey: CONSENT_KEY, queryFn: () => api.get<FaceConsentState>('/api/oa/face/consent') });
  const mine = (op: { staffId?: number }) => op.staffId === session.staff.id;
  const pending = useErpRecorded(['oa_face_enroll']).filter(mine);
  const [capture, setCapture] = useState<FaceCaptureDone | null>(null);
  const [noCamera, setNoCamera] = useState(() => !liveCameraSupported());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !!capture && !capture.result.blocked;

  const submit = async () => {
    if (pending.length) {
      setError('上一次提交结果待确认：请先在页面上方查回、按原内容重新提交或作废');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const key = uuid();
      await sendErpOp<FaceEnrollSaved>({
        key,
        type: 'oa_face_enroll',
        url: '/api/oa/face/enroll',
        body: { clientKey: key, captureId: capture!.challengeId, consentVersion: consentQ.data?.version },
        summary: '人脸录入',
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: '已提交，等人事审核' });
      setCapture(null);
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
                {data!.status === 'approved' && <p className="text-[13px] text-ink-3">再录一份新的，通过以后替换现在的。</p>}
                {noCamera ? (
                  <Notice tone="warning" data-testid="face-no-camera">
                    这台设备打不开摄像头的实时画面（要用手机或带摄像头的电脑，并允许网页用摄像头）。请用手机打开「办公 → 人脸录入」，或在员工小程序里录。
                  </Notice>
                ) : (
                  <FaceEnrollCapture done={capture} onDone={setCapture} onUnavailable={() => setNoCamera(true)} disabled={busy} />
                )}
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
