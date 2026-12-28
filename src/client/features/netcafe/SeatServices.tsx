import { useRef, useState } from 'react';
import { SERVICES, STAGES, TITLES, type Selection, type RequestBody, type Kind } from '@shared/netcafe-services';

export function SeatServices({ disabled }: { disabled: boolean }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Selection>();
  const [view, setView] = useState<Kind>('service');
  const [notice, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [choice, choose] = useState<number>();
  const api = window.netcafe;
  if (!api?.options || !api.request) return null;
  const load = async (message = '') => {
    setBusy(true);
    try {
      const next = await api.options!();
      setData(next);
      setView((v) => (next.features.includes(v) ? v : (next.features[0] ?? 'service')));
      choose(undefined);
      say(message);
    } catch {
      setData(undefined);
      say('暂时无法核对机位，请刷新或联系前台。');
    } finally {
      setBusy(false);
    }
  };
  const send = async (body: RequestBody | null) => {
    if (!data || disabled || busy) return;
    setBusy(true);
    try {
      const message = await api.request!(body ? { body, offer: data.offer } : null);
      await load(message);
    } catch {
      await load('请求结果待确认，请查看记录。');
    }
  };
  const target = data?.targets.find((t) => t.id === choice);
  const blocked = disabled || busy || data?.pending;
  return (
    <>
      <button
        className="nc-help-open"
        disabled={disabled}
        onClick={() => {
          modal.current?.showModal();
          void load();
        }}
      >
        机位服务
      </button>
      <dialog ref={modal} className="nc-help" aria-label="机位服务">
        <div className="nc-help-heading">
          <h2>机位服务</h2>
          <button aria-label="关闭机位服务" onClick={() => modal.current?.close()}>
            关闭
          </button>
        </div>
        {data && (
          <>
            <nav aria-label="选择服务">
              {data.features.map((kind) => (
                <button
                  key={kind}
                  aria-pressed={view === kind}
                  onClick={() => {
                    setView(kind);
                    say('');
                  }}
                >
                  {TITLES[kind]}
                </button>
              ))}
            </nav>
            {view === 'service' && (
              <>
                <p>请选择需要的帮助。值班员工会收到本机台号。</p>
                <div className="nc-help-actions">
                  {SERVICES.map((category) => (
                    <button key={category} disabled={blocked} onClick={() => void send({ kind: 'service', category })}>
                      {category}
                    </button>
                  ))}
                </div>
              </>
            )}
            {view === 'food' && (
              <>
                <p>员工会到机位确认餐品和金额。发出请求不会下单或挂账。</p>
                <div className="nc-help-actions">
                  <button disabled={blocked} onClick={() => void send({ kind: 'food' })}>
                    请员工来点餐
                  </button>
                </div>
              </>
            )}
            {view === 'transfer' && (
              <>
                <p>同价区换机保留原开台时间。请保存游戏进度并退出账号，待员工确认再换机。跨价区或原机掉线请找员工。</p>
                <div className="nc-help-actions">
                  {data.targets.map((t) => (
                    <button key={t.id} disabled={blocked} aria-pressed={choice === t.id} onClick={() => choose(t.id)}>
                      {t.code}
                    </button>
                  ))}
                </div>
                {!data.targets.length ? (
                  <p>暂时没有可选的同区空闲机位。</p>
                ) : (
                  <button disabled={blocked || !target} onClick={() => target && void send({ kind: 'transfer', target: target.id, version: target.version })}>
                    申请换到 {target?.code ?? '所选机位'}
                  </button>
                )}
              </>
            )}
          </>
        )}
        <p role="status" className="nc-help-note">
          {busy ? '正在核对…' : notice}
        </p>
        {data?.pending && (
          <button disabled={busy || disabled} onClick={() => void send(null)}>
            原样重试上次请求
          </button>
        )}
        <div className="nc-help-heading">
          <b>本次使用记录</b>
          <button disabled={busy} onClick={() => void load()}>
            刷新进度
          </button>
        </div>
        {data?.recent.map((t) => (
          <div className="nc-help-item" key={t.id}>
            <span>
              {t.details.category || TITLES[t.kind]} {t.details.destination}
            </span>
            <b>{STAGES[t.status]}</b>
          </div>
        ))}
        {data && !data.recent.length && <p>还没有服务请求</p>}
      </dialog>
    </>
  );
}
