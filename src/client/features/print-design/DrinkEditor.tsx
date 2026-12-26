import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp } from 'lucide-react';
import type { DiningAdmin } from '@shared/dining';
import { DRINK_IMPORT_TEMPLATE_FILE, drinkMeasures, drinkTones, measureKeys, type DrinkDetails, type DrinkCard, type DrinkImportRecord } from '@shared/drink-card';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useSession } from '../../lib/session';
import { defaultDrinkOrigin } from './drinkOrigin';
import { usePublication } from './PublicationGate';
import { DrinkView } from './DrinkPublicPage';
import { DRINK_IMPORT_URL, DrinkImportDialog } from './DrinkImportDialog';
import { Options } from '../../components/ui';
type Props = { storeId: number; dirty: { current: boolean } };
const names = (xs: string[]) => `（${xs.slice(0, 8).join('、')}${xs.length > 8 ? '……' : ''}）`;
/** 导入以后的一句话：新发布、更新了哪几款，几款不变，跳过几行 */
const importNotice = ({ last }: DrinkImportRecord) =>
  last
    ? `已导入并发布「${last.fileName}」：${[
        last.published.length ? `新发布 ${last.published.length} 款${names(last.published)}` : '',
        last.updated.length ? `更新已公开的 ${last.updated.length} 款${names(last.updated)}` : '',
        last.unchanged ? `${last.unchanged} 款不变` : '',
        last.skipped ? `跳过有问题的 ${last.skipped} 行` : '',
      ]
        .filter(Boolean)
        .join('，')}`
    : '';
export function DrinkEditor({ storeId, dirty }: Props) {
  const list = useQuery({ queryKey: ['print-drinks', storeId], queryFn: () => api.get<DiningAdmin>('/api/admin/dining') });
  const client = useQueryClient();
  const [picked, select] = useState<number>();
  const [importing, showImport] = useState(false);
  // 导入以后重新读当前这一款（丢掉编辑页里的旧资料）
  const [round, reload] = useState(0);
  const [notice, say] = useState('');
  const items = list.data?.items.filter((i) => i.slot.outlet === 'water' && !i.technicianRequired) ?? [];
  const id = picked ?? items[0]?.id;
  if (!id) return <p>{list.error ? errorMessage(list.error) : list.isPending ? '读取中…' : '请先在餐饮设置添加在售水吧饮品。'}</p>;
  return (
    <div className="tp-body">
      <div className="tp-row tp-actions">
        关联饮品
        <select
          aria-label="关联饮品"
          value={id}
          onChange={(e) => {
            if (!dirty.current || window.confirm('放弃当前饮品尚未保存的修改？')) {
              dirty.current = false;
              select(Number(e.target.value));
            }
          }}
        >
          <Options of={items} />
        </select>
        每款饮品共用一个码，顾客无需登录。
        <span className="tp-tools">
          <a className="tp-link" href={DRINK_IMPORT_URL + '/template'} download={DRINK_IMPORT_TEMPLATE_FILE} data-testid="drink-template">
            <Download />
            下载导入模板
          </a>
          <button
            data-testid="drink-import-open"
            onClick={() => {
              // 导入成功后重新读这一款，编辑页里没保存的修改会丢：先问；取消导入的话修改还在
              if (!dirty.current || window.confirm('导入后会重新读取饮品资料，当前饮品尚未保存的修改将放弃。继续？')) {
                say('');
                showImport(true);
              }
            }}
          >
            <FileUp />
            批量导入
          </button>
        </span>
      </div>
      {notice && (
        <p className="tp-notice" role="status" data-testid="drink-import-notice">
          {notice}
        </p>
      )}
      <DrinkImportDialog
        open={importing}
        storeId={storeId}
        onClose={() => showImport(false)}
        onDone={(record) => {
          showImport(false);
          dirty.current = false;
          say(importNotice(record));
          client.removeQueries({ queryKey: ['print-drink', storeId] });
          reload((n) => n + 1);
        }}
      />
      <Card key={id + '-' + round} id={id} storeId={storeId} dirty={dirty} />
    </div>
  );
}
function Card({ id, storeId, dirty }: Props & { id: number }) {
  const send = usePublication();
  const { instance } = useSession();
  const url = '/api/admin/dining/drinks/' + id;
  const queryKey = ['print-drink', storeId, id];
  const client = useQueryClient();
  const q = useQuery({ queryKey, queryFn: () => api.get<DrinkCard>(url), refetchOnWindowFocus: false });
  const [draft, set] = useState<DrinkCard>();
  const [message, say] = useState('');
  const { busy, submit: run } = useSubmit((e) => say(errorMessage(e)));
  const current = draft ?? q.data;
  if (!current) return <p>{q.error ? errorMessage(q.error) : '读取中…'}</p>;
  const { details: d, link, version } = current;
  const defaultOrigin = defaultDrinkOrigin(instance, window.location.origin);
  // 编辑时允许清空重填，切换饮品时按该款已保存的地址重新初始化。
  const origin = draft?.origin ?? (current.origin.trim() || defaultOrigin);
  function edit(patch: Partial<DrinkDetails>, domain = origin) {
    dirty.current = true;
    say('');
    set({ version, origin: domain, link, details: { ...d, ...patch } });
  }
  async function submit(publish: boolean) {
    const domain = (origin.trim() || defaultOrigin).replace(/\/$/, '');
    const confirmPublish = link && !link.startsWith(domain + '/') ? '更改域名会让已印出的二维码失效。确认更改并发布？' : '将所填资料公开给扫码顾客？';
    if ((link || publish) && !window.confirm(publish ? confirmPublish : '撤下这款饮品的资料？已印出的链接也会失效。')) return;
    await run(async () => {
      const next = await send<DrinkCard>(url, d.name + ' · ' + (publish ? '发布' : link ? '撤下' : '保存'), { storeId, version, publish, details: d, origin: domain });
      client.setQueryData(queryKey, next);
      set(next);
      dirty.current = false;
      say(publish ? '已发布，可用下方链接核对' : '资料已保存，未公开');
    });
  }
  return (
    <div className="tp-cards">
      <fieldset disabled={busy}>
        <h3>饮品介绍 · {link ? '已公开' : '仅本店可见'}</h3>
        <div className="tp-pair">
          <label>
            展示名
            <input value={d.name} onChange={(e) => edit({ name: e.target.value })} />
          </label>
          <label>
            杯身配色
            <select value={d.tone} onChange={(e) => edit({ tone: e.target.value as DrinkDetails['tone'] })}>
              <Options of={Object.entries(drinkTones)} value={([value]) => value} label={([, label]) => label} />
            </select>
          </label>
        </div>
        <label>
          简介
          <textarea value={d.intro} maxLength={320} onChange={(e) => edit({ intro: e.target.value })} />
        </label>
        <h3>原料与说明</h3>
        {d.ingredients.map((v, i) => (
          <div className="tp-row" key={i}>
            {(['name', 'detail'] as const).map((key) => (
              <input
                key={key}
                aria-label={key === 'name' ? '原料名称' : '原料说明'}
                placeholder={key === 'name' ? '原料名称' : '说明'}
                value={v[key]}
                onChange={(e) => edit({ ingredients: d.ingredients.map((item, n) => (n === i ? { ...v, [key]: e.target.value } : item)) })}
              />
            ))}
            <button onClick={() => edit({ ingredients: d.ingredients.filter((_, n) => n !== i) })}>移除</button>
          </div>
        ))}
        <button disabled={d.ingredients.length >= 16} onClick={() => edit({ ingredients: [...d.ingredients, { name: '', detail: '' }] })}>
          ＋ 添加原料
        </button>
        <h3>营养及过敏原</h3>
        <small>只填已核实的资料，未填写的项目不会展示。</small>
        <label>
          对应规格及数据依据
          <input value={d.portion} onChange={(e) => edit({ portion: e.target.value })} />
        </label>
        <div className="tp-pair">
          {measureKeys.map((k) => (
            <label key={k}>
              {drinkMeasures[k].join(' / ')}
              <input type="number" min="0" value={d.measures[k] ?? ''} onChange={(e) => edit({ measures: { ...d.measures, [k]: e.target.value === '' ? undefined : Number(e.target.value) } })} />
            </label>
          ))}
        </div>
        <label>
          过敏原提示
          <input value={d.allergens} onChange={(e) => edit({ allergens: e.target.value })} />
        </label>
        <label>
          检测报告链接
          <input value={d.report} onChange={(e) => edit({ report: e.target.value })} />
        </label>
        <label>
          顾客扫码域名（HTTPS）
          <input placeholder={defaultOrigin || 'https://…'} value={origin} onChange={(e) => edit({}, e.target.value)} />
        </label>
        <small>{defaultOrigin ? '默认使用本服域名，可手动修改。' : '填写顾客可访问的 HTTPS 域名。'}点击「发布扫码页」后自动生成链接。</small>
        <div className="tp-row">
          <button onClick={() => void submit(false)}>{link ? '撤下并保存' : '保存资料'}</button>
          <button className="tp-primary" onClick={() => void submit(true)}>
            发布扫码页
          </button>
          <span role="status">{message}</span>
        </div>
        {link && (
          <a target="_blank" rel="noreferrer" href={link}>
            {link}
          </a>
        )}
      </fieldset>
      <div>
        <DrinkView details={d} />
      </div>
    </div>
  );
}
