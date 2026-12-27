// 外壳进程保留使用单和程序路径。网页只有画面、下机和按编号启动三个接口。
import { updateNetcafeDisplay, type NetcafeDisplay } from '../../src/shared/netcafe';
import type { GameCard, GameEntry, GameFile, GuestFrame, GuestScreen, NetcafePoll, EndRequest } from '../../src/shared/netcafe-games';

type Session = Pick<EndRequest, 'usageId' | 'bindingVersion'>;
type Launch = Session & { gameId: number; version: number; clientKey: string };
type Path = 'poll' | 'inventory' | 'games' | 'end' | 'end-result' | 'permit' | 'launched';
export class Refused extends Error {}

export interface Host {
  instance: string;
  simulation: boolean;
  report: { mac: string; hostname: string; shellVersion: string };
  post<T>(path: Path, body: object): Promise<T>;
  installed: (game: GameFile) => Promise<boolean>;
  run: (game: GameEntry) => Promise<void>;
  now: () => number;
  key: () => string;
  read: () => EndRequest | null;
  write: (value: EndRequest | null) => void;
  lock: (locked: boolean) => void;
  restart?: () => void;
}
function same(a: Session | null, b: Session | null) {
  return !!a && !!b && a.usageId === b.usageId && a.bindingVersion === b.bindingVersion;
}

export class Station {
  private display: NetcafeDisplay | null = null;
  private serial = 0;
  private binding = 0;
  private tariff: string | null = null;
  private timezone = 'Asia/Shanghai';
  private allowed = false;
  private note = '';
  private inventory: number[] | undefined;
  private refresh = 0;
  private games: GameEntry[] = [];
  private menuVersion = 0;
  private setGames(games: GameEntry[]) {
    this.games = games;
    this.menuVersion++;
  }
  private deadline: number | null = null;
  private rebooted = false;
  private pending: EndRequest | null;
  private sending = false;
  private launching = false;
  private polling = false;
  private notices: Launch[] = [];
  private locked = true;
  private lastTick = 0;
  private nextLaunch = 0;

  constructor(private host: Host) {
    this.pending = host.read();
    host.lock(true);
  }
  private session(): Session | null {
    const seat = this.display?.seat;
    return seat?.status === 'active' ? { usageId: seat.usageId, bindingVersion: this.binding } : null;
  }
  private apply(state: NetcafePoll | 'denied' | 'offline', sequence: number) {
    if (this.display && sequence <= this.display.sequence) return;
    const before = this.session();
    if (typeof state !== 'string' && (state.instance !== this.host.instance || !state.seat || !Number.isSafeInteger(state.bindingVersion))) state = 'denied';
    const next = typeof state === 'string' ? state : state.seat;
    this.display = updateNetcafeDisplay(this.display, sequence, next);
    const seat = this.display.seat;
    this.lastTick = this.host.now();
    this.allowed = typeof state !== 'string' && state.endEnabled;
    if (typeof state !== 'string') {
      this.timezone = state.timezone;
      this.tariff = state.tariff;
      if (this.binding !== state.bindingVersion) {
        this.inventory = undefined;
        this.refresh = 0;
      }
      this.binding = state.bindingVersion;
    }
    if (seat.status === 'ended' && this.deadline === null && !this.host.simulation && this.host.restart) this.deadline = this.host.now() + 30_000;
    const lock = seat.status !== 'active' && !(seat.status === 'offline' && seat.activeUsageId !== null);
    if (lock !== this.locked) {
      this.locked = lock;
      this.host.lock(lock);
    }
    const after = this.session();
    if ((before || after) && !same(before, after)) {
      this.setGames([]);
      this.refresh = 0;
      this.note = '';
    }
    if (lock) this.notices = [];
  }
  private clear() {
    this.host.write(null);
    this.pending = null;
  }
  private async reconcile() {
    const p = this.pending;
    if (!p || this.sending || !this.display || this.display.seat.status === 'offline' || this.display.seat.status === 'denied') return;
    if (!same(p, this.session())) {
      this.clear();
      return;
    }
    this.sending = true;
    try {
      const result = await this.host.post<{ ended: boolean }>('end-result', p);
      if (result.ended) this.ended();
      else this.note = '尚未查到下机结果，请按原请求重试或联系前台';
    } catch {
      this.note = '正在确认下机结果，请勿换机';
    } finally {
      this.sending = false;
    }
  }
  private ended() {
    this.apply('denied', ++this.serial);
    this.clear();
  }
  private async scan() {
    const seat = this.display?.seat;
    if (!seat || !['active', 'locked', 'maintenance'].includes(seat.status) || this.host.now() < this.refresh) return;
    const token = this.session();
    const bindingVersion = this.binding;
    this.refresh = this.host.now() + 60_000;
    try {
      const list = token ? await this.host.post<GameEntry[]>('games', token) : await this.host.post<GameFile[]>('inventory', { bindingVersion });
      const found: GameFile[] = [];
      for (const game of list) {
        if (await this.host.installed(game)) found.push(game);
      }
      if (this.binding !== bindingVersion || (token && !same(token, this.session()))) return;
      this.inventory = found.map((g) => g.id);
      if (token) {
        this.setGames(found as GameEntry[]);
        if (this.note === '暂时读不到游戏库，请稍候') this.note = '';
      }
    } catch {
      this.setGames([]);
      this.refresh = this.host.now() + 8_000;
      if (token) this.note = '暂时读不到游戏库，请稍候';
    }
  }
  async poll() {
    if (this.polling || this.rebooted) return;
    this.polling = true;
    try {
      const sequence = ++this.serial;
      const installed = this.inventory;
      const state = this.display?.seat.status === 'ended' ? 'restarting' : this.locked ? 'locked' : 'active';
      try {
        const reply = await this.host.post<NetcafePoll>('poll', { ...this.host.report, state, ...(installed ? { installed } : {}) });
        this.inventory = undefined;
        this.apply(reply, sequence);
      } catch (error) {
        this.apply(error instanceof Refused ? 'denied' : 'offline', sequence);
      }
      await this.reconcile();
      await this.scan();
      const event = this.notices[0];
      if (event && same(event, this.session())) await this.record(event);
    } finally {
      this.polling = false;
    }
  }
  tick() {
    if (this.deadline !== null && this.host.now() >= this.deadline && !this.rebooted) {
      this.rebooted = true;
      try {
        this.host.restart?.();
      } catch {
        this.note = '重启失败，请联系前台';
      }
    }
  }
  screen(): GuestScreen;
  screen(knownMenu: unknown): GuestFrame;
  screen(knownMenu?: unknown): GuestFrame {
    const seat = this.display?.seat ?? { status: 'denied' as const };
    const shown: GuestScreen['seat'] =
      seat.status === 'active'
        ? {
            status: 'active',
            spaceCode: seat.spaceCode,
            tagCode: seat.tagCode,
            openedAt: seat.openedAt,
            serverTime: new Date(Date.parse(seat.serverTime) + Math.max(0, this.host.now() - this.lastTick)).toISOString(),
            minutes: seat.minutes,
            estimate: seat.estimate,
            nextExtraAt: seat.nextExtraAt,
          }
        : seat.status === 'offline'
          ? { status: 'offline', inUse: seat.activeUsageId !== null }
          : seat.status === 'ended'
            ? { status: 'ended', remaining: Math.max(0, Math.ceil(((this.deadline ?? 0) - this.host.now()) / 1000)) }
            : 'spaceCode' in seat
              ? { status: seat.status, spaceCode: seat.spaceCode, serverTime: seat.serverTime }
              : seat.status === 'unbound'
                ? { status: 'unbound', serverTime: seat.serverTime }
                : { status: 'denied' };
    const { mac, hostname } = this.host.report;
    const info = {
      seat: shown,
      autoRestart: !this.host.simulation && !!this.host.restart,
      label: hostname + ' · ' + mac.replaceAll(':', '').slice(-4).toUpperCase(),
      timezone: this.timezone,
      tariff: seat.status === 'locked' ? this.tariff : null,
      pending: !!this.pending,
      endEnabled: seat.status === 'active' && this.allowed && !this.sending,
      simulation: this.host.simulation,
      note: this.note,
    };
    if (seat.status !== 'active') return { ...info, games: [] };
    const menuVersion = this.menuVersion;
    if (knownMenu === menuVersion) return { ...info, menuVersion, games: null };
    const games: GameCard[] = this.games.map(({ id, name, category, cover, launches, recommended }) => ({ id, name, category, cover, launches, recommended }));
    return { ...info, menuVersion, games };
  }
  async end() {
    const token = this.session();
    if (!token || this.sending || !this.allowed || (this.pending && !same(this.pending, token))) return;
    this.sending = true;
    try {
      if (!this.pending) {
        const end = { ...token, clientKey: this.host.key() };
        this.host.write(end);
        const saved = this.host.read();
        if (!same(saved, end) || saved?.clientKey !== end.clientKey) throw new Error('write');
        this.pending = end;
      }
      const result = await this.host.post<{ ended: boolean }>('end', this.pending);
      if (result.ended) this.ended();
    } catch (error) {
      if (error instanceof Refused) {
        this.clear();
        this.note = '未能下机，请联系前台';
      } else this.note = this.pending ? '正在确认下机结果，请勿换机' : '未能保存请求，请联系前台';
    } finally {
      this.sending = false;
    }
  }
  private async record(event: Launch) {
    try {
      await this.host.post('launched', event);
    } catch (error) {
      if (!(error instanceof Refused)) return;
    }
    this.notices = this.notices.filter((e) => e !== event);
  }
  async launch(id: number) {
    const game = this.games.find((g) => g.id === id);
    const token = this.session();
    if (!game || !token || this.launching || this.pending || this.host.now() < this.nextLaunch) return;
    this.nextLaunch = this.host.now() + 1500;
    this.launching = true;
    this.note = '';
    const permit = { ...token, gameId: id, version: game.version };
    try {
      await this.host.post('permit', permit);
      if (!same(token, this.session()) || this.pending || !this.games.includes(game)) return;
      if (!this.host.simulation) await this.host.run(game);
      if (!same(token, this.session())) return;
      if (this.host.simulation) {
        this.note = '模拟启动完成，未运行程序';
        return;
      }
      const event = { ...permit, clientKey: this.host.key() };
      this.notices.push(event);
      await this.record(event);
      this.refresh = 0;
    } catch {
      this.note = '启动失败，请刷新菜单或联系前台';
      this.refresh = 0;
    } finally {
      this.launching = false;
    }
  }
}
