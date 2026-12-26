// 供应商的入库资料与结算资料（ERP 供应链模块优化需求 10，店主 2026-12-10《供应商入库信息表模版》，docs/ERP_SUPPLY_1209.md 第 7 节）：
// 维护档案的人在新增 / 编辑对话框里填（与模版导入同一份），负责人打开只读视图时看摘要。收款账户不在这里（照旧另改另复核）。
import {
  CREDIT_CODE_REQUIRED,
  creditCodeProblem,
  EMPTY_SUPPLIER_PROFILE,
  isHttpUrl,
  normalizeCreditCode,
  PAY_TERMS,
  PAY_TERMS_LABELS,
  PERSON_NO_CREDIT_CODE,
  SUPPLIER_ENTITY_LABELS,
  SUPPLIER_ENTITY_TYPES,
  SUPPLIER_PROFILE_LIMITS,
  SUPPLY_MODE_LABELS,
  SUPPLY_MODES,
  type SupplierProfile,
} from '@shared/supplier-profile';
import { Field, Input, Select } from '../../components/ui';
import { ValueOptions, TextField } from './formParts';

/** 表单里的一份：账期先按文字存（输入框），保存时换成数字 */
export type ProfileForm = Omit<SupplierProfile, 'paymentDays'> & { paymentDays: string };

export const profileForm = (p: SupplierProfile | undefined): ProfileForm => {
  const v = p ?? EMPTY_SUPPLIER_PROFILE;
  return { ...v, paymentDays: v.paymentDays === null ? '' : String(v.paymentDays) };
};

/** 保存前在本机核对一遍（服务端照样核对）：有问题返回一句话，没问题返回要发的 profile */
export function profilePayload(f: ProfileForm): { error: string } | { profile: SupplierProfile } {
  const creditCode = normalizeCreditCode(f.creditCode);
  const problem = creditCodeProblem(creditCode);
  if (problem) return { error: problem };
  if (f.entityType && CREDIT_CODE_REQUIRED.includes(f.entityType) && !creditCode) return { error: '境内企业、个体工商户要填统一社会信用代码' };
  if (f.entityType === 'person' && creditCode) return { error: PERSON_NO_CREDIT_CODE };
  const days = f.paymentDays.trim();
  if (days && !/^\d{1,3}$/.test(days)) return { error: '账期写 0–365 的整数天' };
  if (days && Number(days) > 365) return { error: '账期最多 365 天' };
  const currency = f.currency.trim().toUpperCase() || 'CNY';
  if (!/^[A-Z]{3}$/.test(currency)) return { error: '结算币种写三位币种代码，如 CNY、USD' };
  return { profile: { ...f, creditCode, currency, paymentDays: days ? Number(days) : null } };
}

const L = SUPPLIER_PROFILE_LIMITS;

export function SupplierProfileFields({ value, onChange }: { value: ProfileForm; onChange: (next: ProfileForm) => void }) {
  const set = <K extends keyof ProfileForm>(key: K, v: ProfileForm[K]) => onChange({ ...value, [key]: v });
  const needCode = !!value.entityType && CREDIT_CODE_REQUIRED.includes(value.entityType);
  return (
    <>
      <fieldset className="grid min-w-0 gap-4 border-t border-line pt-3 sm:col-span-3 sm:grid-cols-3" data-testid="supplier-profile">
        <legend className="mb-1 text-[13.5px] font-bold text-ink">入库资料</legend>
        <Field label="主体类型" htmlFor="sp-entity">
          <Select id="sp-entity" value={value.entityType} onChange={(e) => set('entityType', e.target.value as ProfileForm['entityType'])} data-testid="sp-entity">
            <option value="">没填</option>
            <ValueOptions values={SUPPLIER_ENTITY_TYPES} labels={SUPPLIER_ENTITY_LABELS} />
          </Select>
        </Field>
        <Field
          label="统一社会信用代码"
          htmlFor="sp-credit"
          className="sm:col-span-2"
          hint={needCode ? '按营业执照填 18 位；同一个主体只建一家' : value.entityType === 'person' ? '个人不填（不要填身份证号）' : '境内企业、个体工商户必填；境外企业可以不填，个人不填'}
        >
          <Input id="sp-credit" value={value.creditCode} maxLength={24} onChange={(e) => set('creditCode', e.target.value)} className="num" data-testid="sp-credit" />
        </Field>
        <Field label="供货品类" htmlFor="sp-categories" className="sm:col-span-2" hint="多个用顿号分隔，按 ERP 物资品类写">
          <Input id="sp-categories" value={value.categories} maxLength={L.categories} onChange={(e) => set('categories', e.target.value)} />
        </Field>
        <Field label="供货方式" htmlFor="sp-mode">
          <Select id="sp-mode" value={value.supplyMode} onChange={(e) => set('supplyMode', e.target.value as ProfileForm['supplyMode'])}>
            <option value="">没填</option>
            <ValueOptions values={SUPPLY_MODES} labels={SUPPLY_MODE_LABELS} />
          </Select>
        </Field>
        {/* 例子整段一行：窄的一格里折行时不剩一个「店」字（#555） */}
        <TextField
          label="适用门店"
          id="sp-stores"
          value={value.stores}
          onValue={(v) => set('stores', v)}
          maxLength={L.stores}
          hint={
            <>
              多个用顿号分隔，<span className="whitespace-nowrap">如 宝安店</span>；只作记录，别的店照样能选
            </>
          }
        />
        <TextField label="主供商品或服务" id="sp-goods" value={value.mainGoods} onValue={(v) => set('mainGoods', v)} maxLength={L.mainGoods} fieldClassName="sm:col-span-2" />
        <TextField label="联系邮箱" id="sp-email" type="email" value={value.email} onValue={(v) => set('email', v)} maxLength={L.email} />
        <TextField label="所在地及地址" id="sp-address" value={value.address} onValue={(v) => set('address', v)} maxLength={L.address} fieldClassName="sm:col-span-2" />
        <TextField label="我方采购负责人" id="sp-buyer" value={value.buyer} onValue={(v) => set('buyer', v)} maxLength={L.buyer} />
        <Field label="资质附件链接" htmlFor="sp-url" className="sm:col-span-2" hint="内部能打开的链接；证照照旧在下面登记">
          <Input id="sp-url" value={value.attachmentUrl} maxLength={L.attachmentUrl} placeholder="https://" onChange={(e) => set('attachmentUrl', e.target.value)} />
        </Field>
      </fieldset>
      <fieldset className="grid min-w-0 gap-4 border-t border-line pt-3 sm:col-span-3 sm:grid-cols-3" data-testid="supplier-settle-terms">
        <legend className="mb-1 text-[13.5px] font-bold text-ink">结算资料</legend>
        <Field label="合同结算方式" htmlFor="sp-terms" hint="合同上的说法；记账看下面的挂账 / 现付">
          <Select id="sp-terms" value={value.payTerms} onChange={(e) => set('payTerms', e.target.value as ProfileForm['payTerms'])}>
            <option value="">没填</option>
            <ValueOptions values={PAY_TERMS} labels={PAY_TERMS_LABELS} />
          </Select>
        </Field>
        <Field label="账期（天）" htmlFor="sp-days" hint="只作记录，不会按它算到期应付">
          <Input id="sp-days" inputMode="numeric" value={value.paymentDays} maxLength={3} onChange={(e) => set('paymentDays', e.target.value)} className="num" />
        </Field>
        <TextField label="结算币种" id="sp-currency" value={value.currency} onValue={(v) => set('currency', v.toUpperCase())} maxLength={3} className="num" hint="只作记录，金额都按人民币算" />
        <TextField label="可开票类型" id="sp-invoice" value={value.invoiceTypes} onValue={(v) => set('invoiceTypes', v)} maxLength={L.invoiceTypes} />
        <TextField label="结算备注" id="sp-settle-note" value={value.settlementNote} onValue={(v) => set('settlementNote', v)} maxLength={L.settlementNote} fieldClassName="sm:col-span-2" />
      </fieldset>
    </>
  );
}

/** 只读视图（负责人准入前看）：填了的几项排成两列；一项都没填的不显示 */
export function SupplierProfileSummary({ profile }: { profile: SupplierProfile }) {
  const rows: [string, string][] = (
    [
      ['主体类型', profile.entityType ? SUPPLIER_ENTITY_LABELS[profile.entityType] : ''],
      ['统一社会信用代码', profile.creditCode],
      ['供货品类', profile.categories],
      ['适用门店', profile.stores],
      ['供货方式', profile.supplyMode ? SUPPLY_MODE_LABELS[profile.supplyMode] : ''],
      ['主供商品或服务', profile.mainGoods],
      ['联系邮箱', profile.email],
      ['所在地及地址', profile.address],
      ['我方采购负责人', profile.buyer],
      ['资质附件链接', profile.attachmentUrl],
      ['合同结算方式', profile.payTerms ? PAY_TERMS_LABELS[profile.payTerms] : ''],
      ['账期', profile.paymentDays === null ? '' : `${profile.paymentDays} 天`],
      ['结算币种', profile.currency === 'CNY' ? '' : profile.currency],
      ['可开票类型', profile.invoiceTypes],
      ['结算备注', profile.settlementNote],
    ] as [string, string][]
  ).filter(([, v]) => v !== '');
  if (rows.length === 0) return null;
  return (
    <dl className="grid gap-x-4 gap-y-1.5 border-t border-line pt-3 text-[13px] sm:col-span-3 sm:grid-cols-2" data-testid="supplier-profile-summary">
      {rows.map(([k, v]) => (
        <div key={k} className="flex min-w-0 gap-2">
          <dt className="shrink-0 text-ink-3">{k}</dt>
          <dd className="min-w-0 break-all text-ink">
            {k === '资质附件链接' && isHttpUrl(v) ? (
              <a href={v} target="_blank" rel="noreferrer noopener" className="text-lake underline-offset-2 hover:underline">
                {v}
              </a>
            ) : (
              v
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
