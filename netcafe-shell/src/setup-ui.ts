import type { SetupApi } from './setup-preload';
import type { Adapter, SiteForm, checkStation } from './setup';
const lab = (window as Window & typeof globalThis & { lab: SetupApi }).lab;
const el = (id: string) => document.getElementById(id)!;
const value = (id: string) => (el(id) as HTMLInputElement).value.trim();
const result = el('result');
const summary = (info: Partial<SiteForm>) => [info.origin, info.instance, '门店 ' + (info.storeId ?? '未填写')].join('  ·  ');
function report(message: string, error = false) {
  result.textContent = message;
  result.classList.toggle('error', error);
  if (message) result.scrollIntoView({ block: 'nearest' });
}
async function unwrap<T>(call: Promise<{ value: T; error?: string }>) {
  const response = await call;
  if (response.error) {
    report(response.error, true);
    throw new Error();
  }
  return response.value;
}
async function run(action: () => Promise<void>) {
  const buttons = document.querySelectorAll('button');
  buttons.forEach((b) => (b.disabled = true));
  report('正在处理…');
  try {
    await action();
  } catch {
    if (!result.classList.contains('error')) report('操作未完成，请重新打开配置程序检查本机状态。', true);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}
type PC = Partial<SiteForm> & { hostname: string; saved: boolean; cards: Adapter[]; mac?: string; mode?: string; invalid?: boolean };
async function refresh() {
  const pc = await unwrap<PC>(lab.status());
  el('name').textContent = pc.hostname + (pc.saved ? '  ·  已有机位配置' : '  ·  首次配置');
  el('new').hidden = pc.saved;
  el('saved').hidden = !pc.saved;
  el('check').hidden = !!pc.invalid;
  el('current').textContent = pc.invalid ? '原配置无法读取，请管理员检查。已保留原文件。' : summary(pc) + '\n' + pc.mac + '  ·  ' + pc.mode;
  el('mac').replaceChildren(new Option('选择有线网卡，核对物理地址', ''), ...pc.cards.map((c) => new Option(c.name + '  ·  ' + c.mac, c.mac)));
  el('pick').hidden = !pc.cards.length;
  report(!pc.saved && !pc.cards.length ? '没有识别到主网卡，请连接网络后重新打开。' : '', true);
}
for (const id of ['seat', 'store']) {
  el(id + 'Tab').onclick = () => {
    for (const tab of ['seat', 'store']) {
      el(tab).hidden = tab !== id;
      el(tab + 'Tab').setAttribute('aria-pressed', String(tab === id));
    }
    report('');
  };
}
el('create').onsubmit = (e) => {
  e.preventDefault();
  void run(async () => {
    const folder = await unwrap<string | undefined>(
      lab.create({
        origin: value('origin'),
        instance: value('instance') as SiteForm['instance'],
        storeId: Number(value('storeId')),
        operatorId: value('operator') ? Number(value('operator')) : undefined,
      }),
    );
    report(folder ? '已生成到 ' + folder + '\n将 netcafe.env 中的三项加入独立联测服务并重建应用容器。请勿覆盖服务原有配置。将 TangqiLab.private.json 交给装机管理员，勿上传或公开。' : '');
  });
};
el('pick').onclick = () =>
  run(async () => {
    const info = await unwrap<SiteForm | undefined>(lab.pick());
    report('');
    if (!info) return;
    el('selected').textContent = summary(info) + '\n请对照管理员提供的地址、实例与门店编号，确认是受信任的联测服务。';
    el('selected').hidden = el('install').hidden = false;
  });
type Probe = Awaited<ReturnType<typeof checkStation>> & { disk: boolean };
function diagnosis(p: Probe, saved = false) {
  report(
    [
      saved ? '已保存本机模拟配置，联测服务可达。' : '已连接联测服务，场地验证通过。',
      !p.registered
        ? '尚未报到。关闭本窗口后运行 Preview.cmd。'
        : !p.spaceCode
          ? '已报到。请在柚子「机位电脑与游戏库」核对并绑定台位。'
          : !p.tariff
            ? '台位 ' + p.spaceCode + ' 未检测到可用价格。请先核对娱乐价格。'
            : '台位 ' + p.spaceCode + '  ·  ' + p.tariff + '\n核对台号和价格后再用合成手牌开台。',
      p.endEnabled ? '可从机位申请下机。' : '请由员工在休闲娱乐看板结束计时。',
      p.disk ? '' : '未找到游戏目录，不影响计时演练。',
    ]
      .filter(Boolean)
      .join('\n'),
  );
}
el('install').onsubmit = (e) => {
  e.preventDefault();
  void run(async () => {
    const info = await unwrap<Probe>(lab.install({ mac: value('mac'), root: value('root') }));
    await refresh();
    diagnosis(info, true);
  });
};
el('check').onclick = () => run(async () => diagnosis(await unwrap<Probe>(lab.check())));
void run(refresh);
