import { useState } from 'react';
import { matchTable, type EmenuGuest, type EmenuMenu, emenuFooterEn } from '@shared/emenu';
import { ApiError } from '../../lib/api';
import { bothText, errorEn, useLang, useM, type Lang, type Messages } from './i18n';
import { LogoStacked } from './logo';
import { Backdrop, InfoModal, ModalButton, ModalNote } from './modals';
import { Bleed, box } from './stage';
import { LangBlock, LogoBlock, LogoRowBlock, StartCoverBlock, StartFooterBlock, StartPendingBlock, StudioVersionMark, studioAssetUrl } from './studio';
import { colorValue, coverNodeFor, EMENU_SURFACE, resolveStartCover, type StudioDoc } from '@shared/studio';
import { StudioNodes, type StudioRenderCtx } from '../../studio-render/StudioNodes';
import { lastTable, type TableSession } from './store';
import { buffetTablesOf, checkTableInput, reasonOf, resolveInfo, tableFields } from './tableInfo';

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
  offline,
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
  asking: boolean;
  pending: boolean;
  /** 断网了（餐厅第 3b 批）：只填桌号，自助餐区的桌照样能点 */
  offline: boolean;
  /** 点了欢迎页：服务员开好台交来的直接进菜单（MU43）；断网点餐出「输入信息」 */
  onStart: () => void;
  onCancel: () => void;
  onReady: (session: TableSession, guest: EmenuGuest) => void;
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
      {asking && <AskInfo buffetTables={buffetTablesOf(menu)} offline={offline} onCancel={onCancel} onReady={onReady} />}
      <StudioNodes nodes={screen.nodes} ctx={ctx} layer="top" />
    </>
  );
}

/**
 * 给客人看的出错提示（输入手牌、桌号那一步）：切到英文时按拒绝码换成英文；没有对应英文的英文写「门店系统拒绝了」、下面是门店系统给的中文
 */
const guestMessage = (error: unknown, m: Messages, lang: Lang) => (error instanceof ApiError ? (lang === 'en' ? (errorEn(error.code) ?? bothText(reasonOf(error), 'en')) : error.message) : m.network);

/** 断网时开始点的这一桌：「已下单」等网通了再取 */
const offlineGuest = (tableName: string): EmenuGuest => ({ visitId: 0, tagCode: '', checkedInAt: new Date().toISOString(), ordered: [], orderedTotal: 0, table: { name: tableName, sessionNo: null } });

/**
 * 设计稿「起始页——输入手牌号、桌号、人数」。店主 2026-12-16（MU43）起服务员开台时填人数（收费区的桌连手牌），
 * 客人拿到的欢迎页点一下就进菜单；这一屏只剩断网点餐（选桌页上点「断网点餐」，只填桌号、人数点自助桌，ZB21）
 */
function AskInfo({
  buffetTables,
  offline,
  onCancel,
  onReady,
}: {
  /** 现在生效的自助餐区里的桌（餐厅第 3 批）：这些桌手牌可以不填；空的是都要填 */
  buffetTables: { name: string; area: string }[];
  /** 断网了（餐厅第 3b 批，ZB21）：手牌那一格灰掉，只填桌号，只有自助餐区的桌能点 */
  offline: boolean;
  onCancel: () => void;
  onReady: (session: TableSession, guest: EmenuGuest) => void;
}) {
  const lang = useLang();
  const m = useM();
  const [values, setValues] = useState({ tag: '', table: lastTable(), guests: '' });
  // 填的桌号是自助餐区的一张桌：提示手牌可以不填
  const tagOptional = buffetTables.length > 0 && !!values.table && matchTable(buffetTables, values.table).length === 1;
  const [active, setActive] = useState(offline ? 'table' : 'tag');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ error?: string; hint?: string; pick?: 'tag' | 'table'; candidates?: string[] } | null>(null);

  const fields = tableFields(values, offline);
  const go = async (v = values) => {
    if (busy) return;
    const result = checkTableInput(v, { tagOptional: buffetTables.length > 0, offlineTables: offline ? buffetTables : null });
    if ('field' in result) {
      setActive(result.field);
      setNote({ error: m[result.reason] });
      return;
    }
    if ('session' in result) {
      onReady(result.session, offlineGuest(result.session.tableName));
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const r = await resolveInfo(v.tag, v.table, m);
      if ('needTag' in r) {
        setActive('tag');
        setNote({ error: m.needTagHere });
      } else if ('pick' in r) {
        setActive(r.pick);
        setNote({ hint: r.text, pick: r.pick, candidates: r.candidates });
      } else {
        onReady({ visitId: r.guest.visitId, tagCode: r.guest.tagCode, tableName: r.tableName, guests: result.guests }, r.guest);
      }
    } catch (error) {
      setNote({ error: guestMessage(error, m, lang) });
      if (error instanceof ApiError) setActive(error.code.startsWith('TABLE') ? 'table' : 'tag');
    } finally {
      setBusy(false);
    }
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
          setNote(null);
        }}
        onEnter={() => {
          // 扫码枪、外接键盘的回车：还有没填的就跳到下一项，都填了就开始
          const next = fields.find((f) => !f.value && f.key !== active);
          if (next && fields.find((f) => f.key === active)?.value) setActive(next.key);
          else void go();
        }}
        disabled={busy}
        testId="emenu-ask"
        footer={
          <>
            <ModalButton x={21.4} y={357.2} w={116.1} onClick={onCancel} disabled={busy} testId="emenu-ask-cancel">
              {m.cancel}
            </ModalButton>
            <ModalButton x={19.3} y={423.8} w={388.3} primary onClick={() => void go()} disabled={busy} testId="emenu-ask-go">
              {m.startOrdering}
            </ModalButton>
            <ModalNote
              error={note?.error}
              hint={note ? note.hint : offline ? m.offlineHint : tagOptional ? m.tagOptionalHint : m.askHint}
              candidates={note?.candidates}
              onPick={(c) => {
                const next = { ...values, [note!.pick!]: c };
                setValues(next);
                void go(next);
              }}
            />
          </>
        }
      />
    </Backdrop>
  );
}
