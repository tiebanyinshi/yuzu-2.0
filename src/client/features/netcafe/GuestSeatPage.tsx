import { useEffect, useRef, useState } from 'react';
import { clockTextOf } from '@shared/business-date';
import { formatYuan } from '@shared/money';
import type { GuestScreen, NetcafeBridge } from '@shared/netcafe-games';
import artwork from './seat-art.json';
import './guest.css';
import { SeatServices } from './SeatServices';

declare global {
  interface Window {
    netcafe?: NetcafeBridge;
  }
}
const { mark, ripple } = artwork;

function Logo() {
  return (
    <div className="nc-logo">
      <svg role="img" aria-label="汤崎" viewBox={mark.viewBox} fill="currentColor">
        {mark.paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
      <span>电竞休闲区</span>
    </div>
  );
}
const pattern = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ripple.viewBox}">${ripple.paths.map((d) => `<path d="${d}"/>`).join('')}</svg>`;
const waterMask = `url("data:image/svg+xml,${encodeURIComponent(pattern)}")`;
function Water() {
  return (
    <aside className="nc-water" aria-hidden="true">
      <div style={{ maskImage: waterMask }} />
    </aside>
  );
}
const pad = (n: number) => String(n).padStart(2, '0');
function duration(at: string, start: string) {
  const s = Math.max(0, Math.floor((Date.parse(at) - Date.parse(start)) / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(pad).join(':');
}
function Welcome({ screen }: { screen: GuestScreen | null }) {
  const seat = screen?.seat;
  const hold = screen?.transferHold;
  const title =
    hold === 'source'
      ? '换机已锁屏，原单继续计时'
      : hold === 'destination'
        ? '等待员工确认换机'
        : seat?.status === 'locked'
          ? '请到前台刷手牌开台'
          : seat?.status === 'offline'
            ? seat.inUse
              ? '网络异常，计时照常'
              : '连接中，请稍候'
            : seat?.status === 'maintenance'
              ? '这台电脑正在维护'
              : seat?.status === 'unbound'
                ? '等待管理员绑定台位'
                : seat?.status === 'ended'
                  ? screen?.autoRestart === false || screen?.simulation
                    ? screen?.simulation
                      ? '已下机，等待模拟重启'
                      : '已下机，请联系前台重启'
                    : seat.remaining > 0
                      ? `已下机，${seat.remaining} 秒后重启`
                      : '已下机，请等待电脑重启'
                  : seat?.status === 'denied'
                    ? '电脑身份未通过核验'
                    : window.netcafe
                      ? '正在连接机位'
                      : '请从汤崎机位打开';
  const note = hold
    ? '请听从员工安排，确认交接后在新机位继续使用。'
    : seat?.status === 'locked'
      ? '请向员工报出台号。开台后可使用 Windows 桌面，玩游戏请打开「汤崎游戏库」。'
      : seat?.status === 'offline' && seat.inUse
        ? '网络异常，计时继续。请联系前台核对，受管电脑可能锁屏。'
        : seat?.status === 'ended'
          ? '请带好手牌和随身物品，费用以前台结账为准。'
          : '如需帮助，请联系前台。';
  return (
    <main className="nc-guest nc-welcome">
      <Water />
      <header>
        <Logo />
        <time>{seat && 'serverTime' in seat && screen ? clockTextOf(seat.serverTime, screen.timezone) : ''}</time>
      </header>
      <section>
        <div className="nc-eyebrow">
          {screen?.simulation ? '模拟机位 · ' : ''}
          {hold ? '换机保留' : seat?.status === 'locked' ? '机位空闲' : seat?.status === 'ended' ? '本次使用已结束' : '机位状态'}
        </div>
        <h1>{seat && 'spaceCode' in seat ? seat.spaceCode : hold ? '换机' : seat?.status === 'ended' ? '再会' : '汤崎'}</h1>
        <h2>{title}</h2>
        <p>{screen?.note || note}</p>
      </section>
      <footer>
        <div>{seat?.status === 'locked' ? screen?.tariff || '收费标准请咨询前台' : screen?.label || '汤崎 · 机位服务'}</div>
      </footer>
    </main>
  );
}

function Menu({ screen }: { screen: GuestScreen }) {
  const [category, choose] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, say] = useState('');
  const confirm = useRef<HTMLDialogElement>(null);
  const seat = screen.seat;
  if (seat.status !== 'active') return null;
  const categories = [...new Set(screen.games.map((g) => g.category))];
  const selected = categories.includes(category) || ['*', '#'].includes(category) ? category : '';
  const list = screen.games.filter(
    (g) => g.name.toLowerCase().includes(query.trim().toLowerCase()) && (selected === '' || selected === '#' || (selected === '*' ? g.recommended : g.category === selected)),
  );
  if (selected === '#') list.sort((a, b) => b.launches - a.launches);
  if (selected === '') list.sort((a, b) => Number(b.recommended) - Number(a.recommended));
  const act = async (id?: number) => {
    if (!window.netcafe || busy) return;
    setBusy(true);
    say('');
    confirm.current?.close();
    try {
      if (id === undefined) await window.netcafe.end();
      else await window.netcafe.launch(id);
    } catch {
      say('机位连接异常，请联系前台');
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="nc-guest nc-menu">
      <header>
        <Logo />
        <div className="nc-numbers">
          <div>
            机位<strong>{seat.spaceCode}</strong>
          </div>
          <div>
            手牌<strong>{seat.tagCode}</strong>
          </div>
          <div>
            已用时长<strong>{duration(seat.serverTime, seat.openedAt)}</strong>
          </div>
          <div>
            估算费用<strong>{seat.estimate === null ? '待核对' : formatYuan(seat.estimate)}</strong>
          </div>
          {seat.nextExtraAt && (
            <div>
              下次加钟<strong>{clockTextOf(seat.nextExtraAt, screen.timezone)}</strong>
            </div>
          )}
        </div>
        <button disabled={busy || !screen.endEnabled} onClick={() => confirm.current?.showModal()}>
          {screen.pending ? '重试下机' : '下机'}
        </button>
      </header>
      <div className="nc-status" role="status">
        {screen.services && <SeatServices disabled={busy || screen.pending} />}
        {screen.simulation ? '模拟机位 · ' : ''}
        {message || screen.note || (screen.pending ? '正在确认下机结果' : !screen.endEnabled ? '结束使用请联系前台' : '金额为估算，以前台结账为准')}
      </div>
      <section>
        <div className="nc-menu-title">
          <h1>汤崎游戏库</h1>
          <input type="search" aria-label="搜索游戏" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索游戏名称" />
        </div>
        <nav aria-label="游戏分类">
          {[['', '全部'], ['*', '推荐'], ['#', '今日热门'], ...categories.map((c) => [c, c])].map(([id, label]) => (
            <button key={id} aria-pressed={selected === id} onClick={() => choose(id!)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="nc-games">
          {list.map((g) => (
            <button className="nc-card" key={g.id} onClick={() => void act(g.id)} disabled={busy || screen.pending} aria-label={'启动 ' + g.name}>
              <div className="nc-art">
                {g.cover ? (
                  <img src={g.cover} alt="" />
                ) : (
                  <>
                    <Water />
                    <strong>{Array.from(g.name)[0]}</strong>
                  </>
                )}
                {g.recommended && <span>推荐</span>}
              </div>
              <b>{g.name}</b>
            </button>
          ))}
        </div>
        {!list.length && <p>{screen.games.length ? '没有匹配的游戏，请更换分类或搜索词。' : '本机暂时没有可启动的游戏，请联系前台。'}</p>}
      </section>
      <dialog ref={confirm} aria-labelledby="nc-confirm">
        <h2 id="nc-confirm">确认下机？</h2>
        <p>
          请先保存进度并退出游戏账号。下机后停止计时，费用记入手牌 {seat.tagCode}。{!screen.simulation && screen.autoRestart !== false && '电脑将重启。'}
        </p>
        <div>
          <button onClick={() => confirm.current?.close()}>继续使用</button>
          <button disabled={busy || !screen.endEnabled} onClick={() => void act()}>
            确认下机
          </button>
        </div>
      </dialog>
    </main>
  );
}
export function GuestSeatPage() {
  const [screen, setScreen] = useState<GuestScreen | null>(null);
  useEffect(() => {
    const bridge = window.netcafe;
    if (!bridge) return;
    let live = true;
    let last: GuestScreen | null = null;
    let timer: number | undefined;
    const read = async () => {
      try {
        const next = await bridge.screen(last?.menuVersion);
        if (!live) return;
        if (next.games !== null) last = next;
        else if (last && last.menuVersion === next.menuVersion && last.seat.status === 'active' && next.seat.status === 'active' && last.seat.openedAt === next.seat.openedAt) {
          last = { ...next, games: last.games };
        } else last = null;
        setScreen(last);
      } catch {
        last = null;
        if (live) setScreen(null);
      }
      if (live) timer = window.setTimeout(() => void read(), 700);
    };
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, []);
  return screen?.seat.status === 'active' ? <Menu screen={screen} key={screen.seat.openedAt} /> : <Welcome screen={screen} />;
}
