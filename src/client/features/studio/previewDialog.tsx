// 工作台的「预览」（8.1.1 起）：照现在的草稿生成 30 分钟的预览码，平板菜单在点餐平板上打开，手机界面在手机大小的预览页上看。
// 8.4.x 从 StudioPage.tsx 搬出来（那份超过 1500 行，docs/GOVERNANCE.md）。
// 平板菜单的预览条件（设计师 2026-12-17，docs/EMENU_STUDIO_1217.md）：看哪份菜单、门店的几点、菜怎么显示、语言与字号。
// 条件写在链接上，改了二维码与链接马上跟着变，不用重新生成码。

import { useCallback, useEffect, useState } from 'react';
import {
  parseStudioClock,
  STUDIO_SURFACE_DEFS,
  studioClockText,
  studioPreviewAutoMenu,
  studioPreviewPath,
  type StudioDoc,
  type StudioMenuList,
  type StudioPreviewCode,
  type StudioPreviewTime,
  type StudioPreviewView,
  type StudioSurface,
} from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { storeMinuteOfDay } from '../../lib/storeTime';
import { formatTime } from '../../lib/utils';
import { QrCode } from '../../components/QrCode';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Input, Segmented, Select, Skeleton } from '../../components/ui';

/** 平板菜单预览从画布带过来的：菜单列表、画布上看的哪份菜单（null 为平板现在用的）、画布的语言与字号档 */
export interface PreviewEmenuContext {
  menuList: StudioMenuList | null;
  menuView: number | null;
  lang: 'zh' | 'en';
  big: boolean;
}

export function PreviewDialog({ surface, doc, emenu, onClose }: { surface: StudioSurface; doc: StudioDoc; emenu?: PreviewEmenuContext | null; onClose: () => void }) {
  const toast = useToast();
  const [code, setCode] = useState<StudioPreviewCode | null>(null);
  const [busy, setBusy] = useState(false);
  // 默认跟画布：画布上看的那份菜单（看平板现在用的 = 按时间自动）、现在、全部能点、画布的语言与字号
  const [view, setView] = useState<StudioPreviewView>(() => ({
    menu: emenu?.menuView ?? null,
    at: null,
    dishes: 'all',
    lang: emenu?.lang === 'en' ? 'en' : null,
    size: emenu ? (emenu.big ? 'big' : 'design') : null,
  }));
  const make = useCallback(async () => {
    setBusy(true);
    try {
      setCode(await api.post<StudioPreviewCode>(`/api/studio/${surface}/preview-code`, { doc }));
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }, [surface, doc, toast]);
  useEffect(() => {
    void make();
    // 打开时生成一次（之后改了再点「重新生成」）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const phone = STUDIO_SURFACE_DEFS[surface].kind === 'phone';
  // 平板菜单：点餐平板打开 /emenu?studio=<码>&条件；手机界面：在手机大小的预览页上看（登录着工作台的账号）
  const url = code ? `${window.location.origin}${phone ? `/studio-preview/${surface}/${code.code}` : studioPreviewPath(code.code, view)}` : '';
  return (
    <Dialog
      open
      title="预览（现在的草稿）"
      description={phone ? '在手机大小的页面上点一点：按钮、入口点了会写出「会打开哪一页」，不真的跳' : '像客人一样点一点：翻分类、加菜、开订单；预览里不能下单'}
      onClose={onClose}
    >
      <div className="space-y-3" data-testid="studio-preview">
        {!phone && emenu && <PreviewConditions list={emenu.menuList} view={view} onChange={setView} />}
        {!code ? (
          <Skeleton className="h-40" />
        ) : (
          <div className="flex gap-4">
            <QrCode text={url} className="size-36 shrink-0 rounded border border-line" />
            <div className="min-w-0 space-y-2 text-[12.5px] text-ink-2">
              <p>
                预览码{' '}
                <span className="font-mono text-[15px] font-bold tracking-wider text-ink" data-testid="studio-preview-code">
                  {code.code}
                </span>
                ，{formatTime(code.expiresAt)} 前有效（30 分钟）。
              </p>
              {phone ? (
                <p>
                  在手机上看：手机浏览器登录着工作台的账号，扫左边的码，或打开 <span className="break-all font-mono text-[12px]">{url}</span>。小程序里的样子以小程序线照这份版面画的为准。
                </p>
              ) : (
                <p>
                  在真平板上看：平板登录着「点餐平板」账号，扫左边的码，或打开{' '}
                  <span className="break-all font-mono text-[12px]" data-testid="studio-preview-url">
                    {url}
                  </span>
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => window.open(url, '_blank', 'noopener')} data-testid="studio-preview-open">
                  在这台电脑上打开
                </Button>
                <Button size="sm" variant="secondary" loading={busy} onClick={() => void make()}>
                  照现在的改动重新生成
                </Button>
              </div>
            </div>
          </div>
        )}
        <p className="text-[12px] text-ink-3">预览用的是生成那一刻的草稿；之后又改了，点「照现在的改动重新生成」。上面的条件改了不用重新生成。</p>
      </div>
    </Dialog>
  );
}

/** 预览条件：哪份菜单、门店的几点、菜怎么显示、语言与字号 */
function PreviewConditions({ list, view, onChange }: { list: StudioMenuList | null; view: StudioPreviewView; onChange: (v: StudioPreviewView) => void }) {
  const meals = list?.meals ?? [];
  const [mode, setMode] = useState<StudioPreviewTime>('now');
  const set = (patch: Partial<StudioPreviewView>) => onChange({ ...view, ...patch });
  const now = storeMinuteOfDay();
  const minute = view.at ?? now;
  // 「按时间自动」这个时间会用哪份：与选桌页同一个口径（两餐之间算下一餐）
  const auto = studioPreviewAutoMenu(list, minute);
  const pickTime = (value: StudioPreviewTime) => {
    setMode(value);
    if (value === 'now') return set({ at: null });
    if (value === 'custom') return set({ at: minute });
    const meal = meals.find((p) => `meal:${p.key}` === value);
    if (meal) set({ at: meal.start });
  };
  return (
    <div className="grid grid-cols-[3.5rem_1fr] items-center gap-x-2 gap-y-2 rounded-md bg-paper-2 p-3 text-[12.5px] text-ink-2" data-testid="studio-preview-conditions">
      <span>菜单</span>
      <Select
        className="h-9 text-[12.5px]"
        value={view.menu ?? ''}
        onChange={(e) => set({ menu: e.target.value === '' ? null : Number(e.target.value) })}
        title="预览里看哪一份菜单（停用的也能看）"
        data-testid="studio-preview-menu"
      >
        <option value="">按时间自动{auto ? `（这个时间用「${auto.name}」）` : ''}</option>
        {(list?.menus ?? []).map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.active ? '' : '（停用）'}
          </option>
        ))}
      </Select>
      <span>时间</span>
      <div className="flex gap-2">
        <Select
          className="h-9 min-w-0 flex-1 text-[12.5px]"
          value={mode}
          onChange={(e) => pickTime(e.target.value as StudioPreviewTime)}
          title="门店的几点（门店时区）"
          data-testid="studio-preview-time"
        >
          <option value="now">现在（{studioClockText(now)}）</option>
          {meals.map((p) => (
            <option key={p.key} value={`meal:${p.key}`}>
              {p.name} {studioClockText(p.start)}–{studioClockText(p.end)}
            </option>
          ))}
          <option value="custom">自定义钟点</option>
        </Select>
        {mode === 'custom' && (
          <Input
            type="time"
            step={60}
            fullWidth={false}
            className="h-9 w-36 text-[12.5px]"
            value={studioClockText(minute)}
            onChange={(e) => {
              const at = parseStudioClock(e.target.value);
              if (at !== null) set({ at });
            }}
            aria-label="自定义钟点"
            data-testid="studio-preview-clock"
          />
        )}
      </div>
      <span>菜品</span>
      <Segmented
        size="sm"
        className="w-full"
        value={view.dishes}
        onChange={(dishes) => set({ dishes })}
        options={[
          { value: 'all', label: '全部能点' },
          { value: 'live', label: '照这个时间' },
        ]}
        ariaLabel="菜品怎么显示"
      />
      <span />
      <p className="text-[12px] leading-snug text-ink-3" data-testid="studio-preview-dishes-hint">
        {view.dishes === 'all'
          ? '每道菜都按能点画，可以一路点到订单抽屉看完成稿（不能下单）。'
          : `按 ${studioClockText(minute)} 算：不在出餐时间的灰掉、写几点开卖，水吧果吧按供应时间；沽清、下架照现在的。`}
      </p>
      <span>显示</span>
      <div className="flex gap-2">
        <Segmented
          size="sm"
          value={view.lang ?? 'zh'}
          onChange={(lang) => set({ lang: lang === 'en' ? 'en' : null })}
          options={[
            { value: 'zh', label: '中' },
            { value: 'en', label: 'EN' },
          ]}
          ariaLabel="预览的语言"
        />
        <Segmented
          size="sm"
          value={view.size ?? 'design'}
          onChange={(size) => set({ size })}
          options={[
            { value: 'design', label: '原样' },
            { value: 'big', label: '放大' },
          ]}
          ariaLabel="字与按钮"
        />
      </div>
    </div>
  );
}
