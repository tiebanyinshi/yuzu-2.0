// 后台「商品库」（店主 2026-12-11，docs/PRODUCT_LIBRARY.md）：全部消费类目统一建档——每样东西一个 SKU 编码、一个类目。
// 四个页签：商品清单（搜、筛、批量归类）、类目、编码规则、改动记录。打开页面先同步一次（把各处新建、改名的商品对进来），
// 平时各处保存以后服务端马上同步，每分钟的任务兜底。名称、价格、上下架仍在原来的页面改，清单里每行有「去维护」；
// 「导入」用导出的「商品清单」成批建商品、改商品（消费项目还能改名称、价格、上下架，ImportDialog.tsx）。

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, RefreshCw } from 'lucide-react';
import type { ProductImportResult, ProductSyncResult } from '@shared/product-library';
import { api, errorMessage } from '../../lib/api';
import { invalidateDomain } from '../../lib/queryDomains';
import { SubPane } from '../../components/SubNav';
import { useToast } from '../../components/Toast';
import { Button } from '../../components/ui';
import { CategoryPane } from '../product-library/CategoryPane';
import { ChangesPane } from '../product-library/ChangesPane';
import { ImportDialog } from '../product-library/ImportDialog';
import { LIBRARY_API, useLibrary } from '../product-library/lib';
import { ProductListPane } from '../product-library/ProductListPane';
import { RulesPane } from '../product-library/RulesPane';
import { AdminPage } from './AdminShell';

const TABS = [
  { key: 'list', label: '商品清单' },
  { key: 'categories', label: '类目' },
  { key: 'rules', label: '编码规则' },
  { key: 'changes', label: '改动记录' },
];

export function ProductLibraryTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const library = useLibrary();
  const [syncing, setSyncing] = useState(false);
  const sync = async (quiet: boolean) => {
    setSyncing(true);
    try {
      const r = await api.post<ProductSyncResult>(`${LIBRARY_API}/sync`);
      const changed = r.coded + r.pending + r.recoded + r.gone > 0;
      if (changed) await invalidateDomain(qc, 'library');
      if (!quiet || changed) {
        const parts = [
          r.coded ? `新建档 ${r.coded} 样` : '',
          r.pending ? `待建档 ${r.pending} 样` : '',
          r.recoded ? `跟着价目表换码 ${r.recoded} 样` : '',
          r.gone ? `档案已删 ${r.gone} 样` : '',
        ].filter(Boolean);
        toast({ tone: changed ? 'success' : 'info', title: changed ? '商品库已同步' : '已经是最新的', body: parts.join('，') || undefined });
      }
    } catch (e) {
      // 打开页面时那一次同步失败不打断：清单照样能看，服务端每分钟还会再同步
      if (!quiet) toast({ tone: 'error', title: '同步没有成功', body: errorMessage(e) });
    } finally {
      setSyncing(false);
    }
  };
  const [importing, setImporting] = useState(false);
  const imported = (r: ProductImportResult) => {
    setImporting(false);
    // 导入会新建、改名、改价、启停收银项目和菜品，不只是商品库自己
    void invalidateDomain(qc, ['prices', 'library']);
    const parts = [
      r.created ? `新建 ${r.created} 样` : '',
      r.updated ? `修改 ${r.updated} 样` : '',
      r.coded ? `新发编码 ${r.coded} 个` : '',
      r.recoded ? `换编码 ${r.recoded} 样` : '',
      r.skipped ? `跳过 ${r.skipped} 行` : '',
    ].filter(Boolean);
    toast({ tone: 'success', title: '商品已导入', body: parts.join('，') || undefined });
  };
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void sync(true);
    // 只在打开页面时同步一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <AdminPage
      section="products"
      wide
      tabs={TABS}
      description="全部能卖、能记到账单上的东西在这里统一建档：每样一个 SKU 编码、一个类目。各处新建的商品保存后自动登记进来。"
      actions={
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
          <Button size="sm" icon={<RefreshCw className="size-4" />} onClick={() => sync(false)} loading={syncing} data-testid="product-sync">
            同步
          </Button>
          <Button size="sm" icon={<FileUp className="size-4" />} onClick={() => setImporting(true)} data-testid="product-import-open">
            导入
          </Button>
          <a
            href={`${LIBRARY_API}/export`}
            download="商品库.xlsx"
            className="tap relative inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="product-export"
          >
            <Download className="size-4" />
            导出编码规则与清单
          </a>
        </div>
      }
    >
      <SubPane tab="list">
        <ProductListPane library={library.data} loading={library.isPending} failed={library.isError && !library.data} onRetry={() => library.refetch()} retrying={library.isFetching} />
      </SubPane>
      <SubPane tab="categories" lazy>
        <CategoryPane library={library.data} />
      </SubPane>
      <SubPane tab="rules" lazy>
        <RulesPane library={library.data} />
      </SubPane>
      <SubPane tab="changes" lazy>
        <ChangesPane />
      </SubPane>
      <ImportDialog open={importing} onClose={() => setImporting(false)} onDone={imported} onMaybeApplied={() => void invalidateDomain(qc, ['prices', 'library'])} />
    </AdminPage>
  );
}
