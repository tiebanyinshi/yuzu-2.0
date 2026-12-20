// UI 工作台编辑器里平板菜单的功能块（8.1.1）：画的就是平板上的那些组件（所见即所得），数据用真实的菜单（后台「电子菜单」排的），
// 按钮不接事件（编辑器的画布上点一下是选中，不是点菜）。

import type { ReactNode } from 'react';
import { DEFAULT_EMENU_RULES, emenuFooterEn, type EmenuCategoryView, type EmenuMenu, type EmenuPageView } from '@shared/emenu';
import { coverNodeFor, EMENU_HEADER_H, pageKeyOf, pagePinOf, resolveStartCover, type StudioBlockNode, type StudioDoc, type StudioNode } from '@shared/studio';
import { Header } from '../emenu/header';
import type { Lang } from '../emenu/i18n';
import { PageCanvas } from '../emenu/pages';
import { EmenuTemplatesProvider } from '../emenu/templates';
import { box } from '../emenu/stage';
import { dotsScale } from '../emenu/dots';
import { LangBlock, LogoBlock, LogoRowBlock, PageWithImages, StartCoverBlock, StartFooterBlock, StartPendingBlock, studioAssetUrl } from '../emenu/studio';

const noop = () => undefined;

export interface FlatEmenuPage {
  category: EmenuCategoryView;
  page: EmenuPageView;
  pageNo: number;
}
export const flatPages = (menu: EmenuMenu | null): FlatEmenuPage[] => (menu?.categories ?? []).flatMap((category) => category.pages.map((page, pageNo) => ({ category, page, pageNo })));

/** 画布上没有内容可画时的一块浅色提示（只在编辑器里） */
function Placeholder({ w, h, text, top = 8 }: { w: number; h: number; text: string; top?: number }) {
  // 字写在左上角（不压着中间的字标、海报）；菜单页的写在顶栏下面（top），不被顶栏盖住
  return (
    <div style={{ ...box(0, 0, w, h), border: '1px dashed rgb(0 0 0 / 0.22)' }} data-testid="studio-placeholder">
      <span style={{ position: 'absolute', left: 10, top, right: 10, color: 'rgb(0 0 0 / 0.42)', fontSize: 11, lineHeight: '15px' }}>{text}</span>
    </div>
  );
}

/** 编辑器画布上平板菜单的功能块 */
export function emenuEditorBlocks(
  menu: EmenuMenu | null,
  opts: {
    lang: Lang;
    pageIndex: number;
    templates?: StudioDoc['templates'];
    dishStates?: StudioDoc['dishStates'];
    pages?: StudioDoc['pages'];
    /** 新增的版式（2026-12-15）：用它的页照它画 */
    layouts?: StudioDoc['layouts'];
    /** 菜单页空着、但后台其实排了（不在这个时段）时的说明（8.4.x）；不给是「还没有排菜」 */
    emptyHint?: string;
    /** 菜单页这一屏的节点（8.4.x 图片导入）：嵌在画布上这一页里的图画在这一页里面（与平板一样） */
    menuNodes?: readonly StudioNode[];
    /** 每份菜单的氛围大图（2026-12-16）：画布上看的这份菜单设了自己的就画它 */
    menuCovers?: StudioDoc['menuCovers'];
  },
): Record<string, (n: StudioBlockNode) => ReactNode> {
  const { url: cover, own } = resolveStartCover({ menuCovers: opts.menuCovers }, menu?.menuId, menu?.rules.coverUrl ?? null, studioAssetUrl);
  const tone = cover ? '#f4f3f2' : 'var(--em-ink)';
  const flat = flatPages(menu);
  const at = flat[Math.min(Math.max(opts.pageIndex, 0), Math.max(flat.length - 1, 0))];
  return {
    'start.cover': (n) =>
      cover ? (
        <StartCoverBlock node={coverNodeFor(n, own)} coverUrl={cover} />
      ) : (
        <Placeholder w={n.w} h={n.h} text="氛围大图（选中这一块，在右边给画布上这份菜单换一张；不换用后台「电子菜单 → 设置」里的那张，没传时平板上这里是底色）" />
      ),
    'brand.logo': (n) => <LogoBlock node={n} tone={tone} />,
    'brand.logoRow': (n) => <LogoRowBlock node={n} tone={tone} />,
    // 编辑器里一直显示，好摆位置（平板上只在有一单结果待确认时出现）
    'start.pending': (n) => <StartPendingBlock node={n} tone={tone} show />,
    'start.footer': (n) => {
      const zh = menu?.rules.footerText ?? DEFAULT_EMENU_RULES.footerText;
      return <StartFooterBlock node={n} tone={tone} text={opts.lang === 'en' ? emenuFooterEn(zh, menu?.rules.footerTextEn ?? '') : zh} />;
    },
    lang: (n) => <LangBlock node={n} lang={opts.lang} onToggle={noop} autoLight={!!cover} />,
    'menu.pages': (n) =>
      at ? (
        <EmenuTemplatesProvider templates={opts.templates} dishStates={opts.dishStates} pages={opts.pages} layouts={opts.layouts}>
          <PageWithImages
            screenNodes={opts.menuNodes ?? []}
            pageKey={pageKeyOf(at.category.id, at.pageNo)}
            layoutPin={pagePinOf({ pages: opts.pages, layouts: opts.layouts }, pageKeyOf(at.category.id, at.pageNo), at.page.layout)}
            lang={opts.lang}
            editor
          >
            <PageCanvas page={at.page} ctx={{ categoryName: at.category.name, categoryNameEn: at.category.nameEn, open: true, pageKey: pageKeyOf(at.category.id, at.pageNo) }} />
          </PageWithImages>
        </EmenuTemplatesProvider>
      ) : (
        <Placeholder w={n.w} h={n.h} text={opts.emptyHint ?? '菜单页（后台「电子菜单 → 分类与版面」里还没有排菜：排好以后点上面的「重新同步」）'} top={EMENU_HEADER_H + 16} />
      ),
    // 顶栏（8.1.6）：设计师改过的位置照版面画（与平板同一个组件）
    'menu.header': () => (
      <EmenuTemplatesProvider templates={opts.templates}>
        <Header
          categories={menu?.categories ?? []}
          activeId={at?.category.id ?? null}
          onCategory={noop}
          tagCode="A8060"
          count={2}
          bump={0}
          pending={false}
          onSearch={noop}
          onOrder={noop}
          onTag={noop}
          onLang={menu?.rules.langSwitch === false ? undefined : noop}
        />
      </EmenuTemplatesProvider>
    ),
    // 翻页圆点（8.4.x）：拉高这一块，圆点按比例跟着大（与平板一样）
    'menu.dots': (n) => (
      <div style={{ ...box(0, 0, n.w, 14), display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 7, ...dotsScale(n.h) }}>
        {[0, 1, 2].map((i) => (
          <span key={i} style={{ width: i === 0 ? 12 : 4, height: 4, borderRadius: 2, background: i === 0 ? 'var(--em-tan)' : 'var(--em-photo)' }} />
        ))}
      </div>
    ),
  };
}
