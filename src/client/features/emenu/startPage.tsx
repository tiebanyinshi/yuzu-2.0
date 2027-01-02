// 起始页（氛围大图）：店主 2027-01-02 起（docs/EMENU_BUFFET_DRINKS.md）真的桌选好、填好手牌就直接进菜单，不经过这一屏。还剩两处用它：
// 工作台的预览（点一下进菜单）；断网点餐（它当底，上面盖着「输入信息」）。

import { useState } from 'react';
import { emenuFooterEn, type EmenuMenu } from '@shared/emenu';
import { useLang, useM } from './i18n';
import { LogoStacked } from './logo';
import { Backdrop, InfoModal, ModalButton, ModalNote } from './modals';
import { Bleed, box } from './stage';
import { LangBlock, LogoBlock, LogoRowBlock, StartCoverBlock, StartFooterBlock, StartPendingBlock, StudioVersionMark, studioAssetUrl } from './studio';
import { colorValue, coverNodeFor, EMENU_SURFACE, resolveStartCover, type StudioDoc } from '@shared/studio';
import { StudioNodes, type StudioRenderCtx } from '../../studio-render/StudioNodes';
import { lastTable, type TableSession } from './store';
import { buffetTablesOf, checkTableInput, tableFields } from './tableInfo';

/** 起始页的底：氛围大图铺满；没传图时是设计稿的浅灰底 */
export function StartBackdrop({ coverUrl }: { coverUrl: string | null }) {
  return (
    <>
      <Bleed style={{ background: 'var(--em-photo)' }} />
      {coverUrl && <img src={coverUrl} alt="" draggable={false} style={{ ...box(0, 0, 1024, 768), objectFit: 'cover' }} />}
      <div style={{ ...box(472.6, 342.8) }}>
        <LogoStacked />
      </div>
    </>
  );
}

export function StartPage({
  menu,
  doc,
  version,
  asking,
  pending,
  onStart,
  onCancel,
  onReady,
  onExit,
  onLang,
}: {
  menu: EmenuMenu;
  /** UI 工作台的版面（8.1.1）：起始页的几块放在哪、长什么样；没发布过是内置的默认版面（= 改造前的样子） */
  doc: StudioDoc;
  /** 用的已发布的第几版（右下角很小的标记；默认版面不显示） */
  version: number | null;
  /** 断网点餐：出「输入信息」 */
  asking: boolean;
  pending: boolean;
  /** 工作台预览点了欢迎页：进菜单 */
  onStart: () => void;
  onCancel: () => void;
  onReady: (session: TableSession) => void;
  onExit: () => void;
  onLang?: () => void;
}) {
  const lang = useLang();
  const m = useM();
  // 氛围大图（店主 2026-12-16）：服务员选的这份菜单在版面里设了自己的图就用它（与它的裁切），没设的用后台设置里那张
  const { url: cover, own } = resolveStartCover(doc, menu.menuId, menu.rules.coverUrl, studioAssetUrl);
  // 压在氛围图上的字：有图时用浅色（图一般偏深），没图时照设计稿的深棕
  const tone = cover ? '#f4f3f2' : 'var(--em-ink)';
  const screen = doc.screens.start ?? { background: '$photo', nodes: [] };
  const ctx: StudioRenderCtx = {
    surface: EMENU_SURFACE,
    lang,
    assetUrl: studioAssetUrl,
    components: doc.components,
    blocks: {
      'start.cover': (n) => <StartCoverBlock node={coverNodeFor(n, own)} coverUrl={cover} still={asking} />,
      'brand.logo': (n) => <LogoBlock node={n} tone={tone} />,
      'brand.logoRow': (n) => <LogoRowBlock node={n} tone={tone} />,
      'start.pending': (n) => <StartPendingBlock node={n} tone={tone} show={!asking && pending} />,
      // 长按版权行 3 秒：员工退出这台平板的登录
      'start.footer': (n) => (
        <StartFooterBlock node={n} tone={tone} text={lang === 'en' ? emenuFooterEn(menu.rules.footerText, menu.rules.footerTextEn ?? '') : menu.rules.footerText} onExit={onExit} />
      ),
      // 「中 | EN」：输入信息的弹窗开着时也能点（盖在弹窗上面的那一层，见下面）
      lang: (n) => (onLang ? <LangBlock node={n} lang={lang} onToggle={onLang} autoLight={!!cover && !asking} /> : null),
    },
  };
  return (
    <>
      <div
        role="button"
        aria-label={m.startAria}
        onClick={() => !asking && onStart()}
        className="em-settle"
        style={{ ...box(0, 0, 1024, 768), cursor: asking ? undefined : 'pointer' }}
        data-testid="emenu-start"
      >
        {/* 这一屏的底色铺到屏幕边（8.1.6 出血，QZ2）；点两边与点中间一样开始点餐 */}
        <Bleed style={{ background: colorValue(screen.background, EMENU_SURFACE.cssVar) }} />
        <StudioNodes nodes={screen.nodes} ctx={ctx} layer="content" />
        <StudioVersionMark version={version} tone={tone} />
      </div>
      {asking && <AskInfo buffetTables={buffetTablesOf(menu)} onCancel={onCancel} onReady={onReady} />}
      <StudioNodes nodes={screen.nodes} ctx={ctx} layer="top" />
    </>
  );
}

/**
 * 「输入信息」：只剩断网点餐用（选桌页上点「断网点餐」，ZB21）：选桌页取不到桌、核对不了手牌，只填自助桌的桌号与人数，
 * 酒水点不了（店主 2027-01-02 MX15）。填完直接进菜单，单存在平板上、网通了补发；取消回选桌页。
 * 填到一半网通了也照这样走完：先存再发，不用重填
 */
function AskInfo({ buffetTables, onCancel, onReady }: { buffetTables: { name: string; area: string }[]; onCancel: () => void; onReady: (session: TableSession) => void }) {
  const m = useM();
  const [values, setValues] = useState({ tag: '', table: lastTable(), guests: '' });
  const [active, setActive] = useState(values.table ? 'guests' : 'table');
  const [error, setError] = useState<string | null>(null);
  const fields = tableFields(values, true);
  const go = () => {
    const result = checkTableInput(values, { offlineTables: buffetTables });
    if ('session' in result) return onReady(result.session);
    if (!('field' in result)) return;
    setActive(result.field);
    setError(m[result.reason]);
  };
  return (
    <Backdrop blur>
      <InfoModal
        title="输入信息"
        subtitle="INPUT INFORMATION"
        fields={fields}
        active={active}
        onActive={setActive}
        onChange={(key, value) => {
          setValues((v) => ({ ...v, [key]: value }));
          setError(null);
        }}
        onEnter={() => {
          // 外接键盘的回车：还有没填的就跳到下一项，都填了就开始
          const next = fields.find((f) => !f.readOnly && !f.value && f.key !== active);
          if (next && fields.find((f) => f.key === active)?.value) setActive(next.key);
          else go();
        }}
        testId="emenu-ask"
        footer={
          <>
            <ModalButton x={21.4} y={357.2} w={116.1} onClick={onCancel} testId="emenu-ask-cancel">
              {m.cancel}
            </ModalButton>
            <ModalButton x={19.3} y={423.8} w={388.3} primary onClick={go} testId="emenu-ask-go">
              {m.startOrdering}
            </ModalButton>
            <ModalNote error={error} hint={error ? null : m.offlineHint} />
          </>
        }
      />
    </Backdrop>
  );
}
