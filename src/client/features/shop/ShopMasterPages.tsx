// 采购商城 · 主数据两页（批次 D：FR-03 供应商档案页 + FR-04 集团物料主档页 + UX-07 桌面表格/移动端卡片化）。
// 复用 ERP 同一套 suppliers / supplier_licenses / materials / mall_skus 数据源，不另建审批体系、不绕过物料单位变更重审规则。

import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FileText, Search, Store as StoreIcon } from 'lucide-react';
import { SUPPLIER_ARCHIVE_PATH } from '@shared/erp';
import { formatYuan } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { formatTaxRate, SHOP_SKU_STATUS_LABELS, type ShopCatalog, type ShopSupplierDetail, type ShopSupplierRow } from '@shared/shop';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, Input, Notice, Select, Skeleton } from '../../components/ui';

const LICENSE_KIND_LABELS: Record<string, string> = {
  business: '营业执照',
  food: '食品经营许可',
  health: '卫生许可',
  other: '其他资质',
};

function supplierStatusBadge(s: Pick<ShopSupplierRow, 'active' | 'admission'>): { text: string; tone: 'pine' | 'ember' | 'clay' | 'neutral' } {
  if (!s.active) return { text: '已停用', tone: 'neutral' };
  if (s.admission === 'approved') return { text: '已准入', tone: 'pine' };
  if (s.admission === 'suspended') return { text: '准入暂停', tone: 'clay' };
  return { text: '待准入', tone: 'ember' };
}

import { useShopMasterWrite } from './useShopMasterWrite';
import { skuAdminPath, useInfoArchives } from './useInfoArchives';

// ───────────────────────── FR-03 供应商档案页 ─────────────────────────

export function ShopSuppliersPage({ catalog }: { catalog: ShopCatalog }) {
  const [kw, setKw] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'approved' | 'pending' | 'suspended' | 'inactive'>('all');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const q = useQuery({
    queryKey: ['shop', 'suppliers'],
    queryFn: () => api.get<ShopSupplierRow[]>('/api/erp/shop/suppliers'),
  });

  const rows = useMemo(() => {
    const k = kw.trim().toLowerCase();
    return (q.data ?? []).filter((s) => {
      if (statusFilter === 'approved' && (!s.active || s.admission !== 'approved')) return false;
      if (statusFilter === 'pending' && (!s.active || s.admission !== 'pending')) return false;
      if (statusFilter === 'suspended' && (!s.active || s.admission !== 'suspended')) return false;
      if (statusFilter === 'inactive' && s.active) return false;
      if (!k) return true;
      return `${s.name} ${s.code} ${s.categories.join(' ')} ${s.contact ?? ''}`.toLowerCase().includes(k);
    });
  }, [q.data, kw, statusFilter]);

  const columns: DataColumn<ShopSupplierRow>[] = [
    {
      key: 'name',
      header: '供应商',
      className: 'min-w-[180px]',
      cell: (s) => (
        <div>
          <p className="text-[13.5px] font-bold text-ink">{s.name}</p>
          <p className="text-[12.5px] text-ink-3">{s.code}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: '准入状态',
      cell: (s) => {
        const b = supplierStatusBadge(s);
        return <Badge tone={b.tone}>{b.text}</Badge>;
      },
    },
    {
      key: 'categories',
      header: '合作品类',
      className: 'max-w-[180px]',
      cell: (s) => <span className="text-[12.5px] text-ink-2">{s.categories.length ? s.categories.join('、') : '—'}</span>,
    },
    {
      key: 'skus',
      header: '在架 SKU',
      numeric: true,
      cell: (s) => (
        <span className="text-[13px]">
          {s.activeSkuCount} / {s.totalSkuCount}
        </span>
      ),
    },
    {
      key: 'lead',
      header: '默认交期',
      numeric: true,
      cell: (s) => <span className="text-[13px]">{s.avgLeadDays !== null ? `${s.avgLeadDays} 天` : '—'}</span>,
    },
    {
      key: 'priceAt',
      header: '最近改价',
      cell: (s) => <span className="text-[12.5px] whitespace-nowrap text-ink-3">{s.lastPriceChangeAt ? formatDateTime(s.lastPriceChangeAt) : '—'}</span>,
    },
    {
      key: 'contact',
      header: '联系人',
      cell: (s) => <span className="text-[12.5px] text-ink-2">{s.contact === null ? '联系采购获取' : s.contact || '—'}</span>,
    },
    {
      key: 'op',
      header: '操作',
      cell: (s) => (
        <Button size="sm" variant="secondary" onClick={() => setSelectedId(s.id)} data-testid={`shop-supplier-open-${s.id}`}>
          详情
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="shop-suppliers-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
            <Input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="搜索供应商名称 / 编码 / 品类" className="h-9 pl-9" aria-label="搜索供应商" data-testid="shop-suppliers-search" />
          </div>
          <Select aria-label="准入状态筛选" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)} fullWidth={false} className="h-9">
            <option value="all">全部状态</option>
            <option value="approved">已准入</option>
            <option value="pending">待准入</option>
            <option value="suspended">准入暂停</option>
            <option value="inactive">已停用</option>
          </Select>
        </div>
        <Link to={SUPPLIER_ARCHIVE_PATH} className="inline-flex items-center gap-1 text-[13px] font-semibold text-pine hover:underline">
          去「档案维护」办准入与证照
          <ExternalLink className="size-3.5" />
        </Link>
      </div>

      {q.error ? (
        <LoadFailed title="供应商档案没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : (
        <>
          <div className="hidden md:block">
            <DataTable
              onPage
              caption="采购商城供应商档案"
              columns={columns}
              rows={q.data ? rows : undefined}
              loading={q.isPending}
              rowKey={(s) => s.id}
              rowTestId={(s) => `shop-supplier-row-${s.id}`}
              onRowClick={(s) => setSelectedId(s.id)}
              empty="没有匹配的供应商"
              tableClassName="min-w-[860px]"
              testId="shop-suppliers-table"
            />
          </div>

          <div className="space-y-2.5 md:hidden" data-testid="shop-suppliers-mobile">
            {q.isPending ? (
              [0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full" />)
            ) : rows.length === 0 ? (
              <Card className="p-4">
                <EmptyState art="search" title="没有匹配的供应商" />
              </Card>
            ) : (
              rows.map((s) => {
                const b = supplierStatusBadge(s);
                return (
                  <Card key={s.id} className="space-y-2 p-4" data-testid={`shop-supplier-card-${s.id}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[14.5px] font-bold text-ink">{s.name}</p>
                        <p className="text-[12.5px] text-ink-3">
                          {s.code} · 在架 {s.activeSkuCount} / {s.totalSkuCount} SKU
                        </p>
                      </div>
                      <Badge tone={b.tone}>{b.text}</Badge>
                    </div>
                    <p className="text-[12.5px] text-ink-2">
                      品类：{s.categories.length ? s.categories.join('、') : '—'} · 联系人：{s.contact === null ? '联系采购获取' : s.contact || '—'}
                    </p>
                    <div className="flex justify-end">
                      <Button size="sm" variant="secondary" onClick={() => setSelectedId(s.id)}>
                        查看档案
                      </Button>
                    </div>
                  </Card>
                );
              })
            )}
          </div>
        </>
      )}

      {selectedId !== null && <SupplierDetailDialog supplierId={selectedId} canEdit={catalog.me.canEditMaster} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

function SupplierDetailDialog({ supplierId, canEdit, onClose }: { supplierId: number; canEdit: boolean; onClose: () => void }) {
  const { run, busy, blocked } = useShopMasterWrite();
  const skusTo = skuAdminPath(useInfoArchives());
  const q = useQuery({
    queryKey: ['shop', 'supplier', supplierId],
    queryFn: () => api.get<ShopSupplierDetail>(`/api/erp/shop/suppliers/${supplierId}`),
  });
  const [editing, setEditing] = useState(false);
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');

  const d = q.data;
  const startEdit = () => {
    if (!d) return;
    setContact(d.contact ?? '');
    setPhone(d.phone ?? '');
    setNote(d.note);
    setEditing(true);
  };
  const save = async (patch: { contact?: string; phone?: string; note?: string; active?: boolean }, summary: string, okMsg: string) => {
    const status = await run({ method: 'PUT', url: `/api/erp/shop/suppliers/${supplierId}`, body: patch, summary, okTitle: okMsg });
    if (status === 'ok') setEditing(false);
    else if (status === 'uncertain') {
      setEditing(false);
      onClose();
    }
  };

  const badge = d ? supplierStatusBadge(d) : null;

  return (
    <Dialog open onClose={onClose} title={d ? `${d.name}（${d.code}）` : '供应商档案'} width="max-w-2xl">
      {q.isPending ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : q.error || !d ? (
        <LoadFailed title="供应商详情没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : (
        <div className="space-y-4 text-[13px]" data-testid="shop-supplier-detail">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <StoreIcon className="size-4 text-pine" aria-hidden />
              {badge && <Badge tone={badge.tone}>{badge.text}</Badge>}
              {d.admissionByName && (
                <span className="text-[12.5px] text-ink-3">
                  {d.admissionByName} 审核 {d.admissionAt && formatDateTime(d.admissionAt)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {canEdit && !editing && (
                <Button size="sm" variant="secondary" disabled={blocked} onClick={startEdit} data-testid="shop-supplier-edit-btn">
                  编辑联系与备注
                </Button>
              )}
              {canEdit && (
                <Button
                  size="sm"
                  variant={d.active ? 'ghost' : 'primary'}
                  loading={busy}
                  disabled={blocked}
                  onClick={() => void save({ active: !d.active }, `${d.active ? '停用' : '恢复'}供应商 ${d.name}`, d.active ? '已停用供应商' : '已恢复供应商')}
                  data-testid="shop-supplier-toggle-active"
                >
                  {d.active ? '停用' : '恢复启用'}
                </Button>
              )}
            </div>
          </div>

          {d.admission !== 'approved' && (
            <Notice tone="warning" title={`准入状态：${badge?.text ?? d.admission}`}>
              {d.admissionNote || '该供应商当前未通过准入，其关联 SKU 在商城中将统一拦截不可下单。'} 发起准入或登记证照请前往{' '}
              <Link to={SUPPLIER_ARCHIVE_PATH} className="font-semibold text-pine hover:underline">
                供应商档案维护 →
              </Link>
            </Notice>
          )}

          {editing ? (
            <Card className="space-y-3 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="联系人" htmlFor="ss-contact">
                  <Input id="ss-contact" maxLength={40} value={contact} onChange={(e) => setContact(e.target.value)} />
                </Field>
                <Field label="联系电话" htmlFor="ss-phone">
                  <Input id="ss-phone" maxLength={32} value={phone} onChange={(e) => setPhone(e.target.value)} />
                </Field>
                <Field label="备注" htmlFor="ss-note" className="sm:col-span-2">
                  <Input id="ss-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
                </Field>
              </div>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy}
                  disabled={blocked}
                  onClick={() => void save({ contact, phone, note }, `更新供应商 ${d.name}`, '供应商信息已保存')}
                  data-testid="shop-supplier-save"
                >
                  保存
                </Button>
              </div>
            </Card>
          ) : (
            <dl className="grid gap-x-4 gap-y-1.5 rounded-lg border border-line p-3 sm:grid-cols-2">
              <div className="flex justify-between gap-2">
                <dt className="text-ink-3">联系人</dt>
                <dd className="font-semibold text-ink">{d.contact === null ? '联系采购获取' : d.contact || '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-3">联系电话</dt>
                <dd className="text-ink">{d.phone === null ? '联系采购获取' : d.phone || '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-3">历史采购单数</dt>
                <dd className="font-semibold text-ink">{d.history.orderCount} 单</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-3">历史采购金额</dt>
                <dd className="font-semibold text-clay">{formatYuan(d.history.totalAmountCents)}</dd>
              </div>
              <div className="flex justify-between gap-2 sm:col-span-2">
                <dt className="text-ink-3">备注</dt>
                <dd className="text-ink-2">{d.note || '—'}</dd>
              </div>
            </dl>
          )}

          {/* 资质证照 */}
          <div className="space-y-2">
            <h4 className="text-[13.5px] font-bold text-ink">资质证照（{d.licenses.length}）</h4>
            {d.licenses.length === 0 ? (
              <p className="text-[12.5px] text-ink-3">暂未登记证照，可在「信息管理 → 供应商档案 → 档案维护」补充营业执照与资质。</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {d.licenses.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">
                        <FileText className="mr-1 inline size-3.5 text-ink-3" />
                        {l.name || LICENSE_KIND_LABELS[l.kind] || l.kind} · {l.licenseNo}
                      </p>
                      <p className="text-[12.5px] text-ink-3">
                        有效期：{l.validUntil ?? '长期'} · {l.addedByName} 登记
                      </p>
                    </div>
                    {l.mediaUrl && (
                      <a href={l.mediaUrl} target="_blank" rel="noreferrer noopener" className="text-[12.5px] font-semibold text-pine hover:underline">
                        查看凭证 ↗
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 关联 SKU 与报价 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-[13.5px] font-bold text-ink">关联 SKU 与报价（{d.skus.length}）</h4>
              <Link to={skusTo} onClick={onClose} className="text-[12.5px] font-semibold text-pine hover:underline">
                前往 SKU 维护 →
              </Link>
            </div>
            {d.skus.length === 0 ? (
              <p className="text-[12.5px] text-ink-3">该供应商尚未挂载商城 SKU。</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {d.skus.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">
                        {k.materialName}（{k.skuCode}）
                      </p>
                      <p className="text-[12.5px] text-ink-3">
                        含税 {formatYuan(k.grossCents)}/{k.unit}（税 {formatTaxRate(k.taxRateBp)}）· 起订 {formatQty(k.moqMilli)} {k.unit} · 交期 {k.leadDays} 天 · 有效至 {k.validUntil}
                      </p>
                    </div>
                    <Badge tone={k.status === 'approved' ? 'pine' : k.status === 'pending' ? 'ember' : 'neutral'}>{SHOP_SKU_STATUS_LABELS[k.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
