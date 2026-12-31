# 功能地图 · 收银结账、会员充值、仓库入库与 ERP SKU

按任务选一段。每段第一条命令验证事务和账实，第二条验证页面操作。用例使用合成数据，金额用分，库存数量用千分之一库存单位。

- **集成**　在仓库根目录运行 `npm ci`。先核实 `TEST_DATABASE_URL` 指向独占的本机合成测试库（库名含 `test`，会清库，账号能建库）。分库方式见[测试说明](TESTING.md)。
- **页面**　装好 Playwright Chromium，按 [verify 说明](VERIFICATION.md) 配好本机 `VERIFY_DATABASE_URL`。在另一终端运行一次 `npm run verify -- --serve`，在当前终端设置 `verify_port=端口号`，把端口号换成刚打印的数字。用完回到服务终端按 Ctrl-C 删掉一次性库。只查用例名可给 Playwright 命令加 `--list`。

**三种操作都要防止重复入账。** 发送前保存并读回操作编号和原请求，保存失败就不发。断网、超时或收到 5xx 时，先按原编号查回。即使没查到或重提被拒，原请求仍可能生效。只可按原内容、原编号重提。要改填时，由有权限的人在服务端确认原编号已作废。若查到已生效单据，核对原单，勿再收款或入库。见[写入约定](../AGENTS.md)和[锁顺序](LOCKING.md)。

## 收银结账

1. **单牌现金结清**　收银员先开班，需 `frontdesk.read` 和 `frontdesk.checkout`。在前台 → [收银台](../src/client/features/frontline/CashierDeskPage.tsx)（`/crm/cashier`）输入在店、未结清且已选票种的手牌号，核价 → F12 → 人民币现金收齐 → 核对汇总 → 确认结清。
2. **核价和入账**　[接口](../src/server/modules/frontdesk/routes.ts)从 `GET /api/frontdesk/checkout-preview?ids=…` 到 `POST /api/frontdesk/checkouts`。[checkout](../src/server/modules/frontdesk/checkout.ts) 核班次、锁来访和账单、重算应收。若价格已变，重新核价。丢回包用 `clientKey` [查回](../src/client/features/frontdesk/pending.tsx) `GET /api/frontdesk/ops/:key?type=checkout`。
3. **对账**　[页面](../e2e/frontline-cashier.spec.ts)显示「已结清」，手牌释放。从结账记录找到 JZ 单号，查[结账详情](../src/server/modules/frontdesk/checkout-read.ts) `GET /api/frontdesk/checkouts/:id`，应只有一笔现金，金额等于核价结果。[集成用例](../tests/checkout.test.ts)用同号提交两次再查回，三次拿到同一单号。写快照失败时，`checkouts` 不留该单，手牌仍占用，原号可再办。

```sh
TEST_DATABASE_URL=${TEST_DATABASE_URL:?} npx vitest run tests/checkout.test.ts -t '同一操作编号重提返回同一张结账单|普通现金单取号后保存快照失败'
E2E_BASE_URL=http://127.0.0.1:${verify_port:?} npx playwright test e2e/frontline-cashier.spec.ts --project=门店电脑 -g '人民币现金收刚好'
```

## 会员充值

1. **现金充值**　已开班的店员需 `member.read` 和 `recharge.create`。[会员工作台](../src/client/features/workbench/WorkbenchPage.tsx)（`/crm`）搜到启用的会员 → [充值](../src/client/features/flows/RechargeFlow.tsx) → 选符合首充或续充最低要求的套餐和现金 → 核对实收、赠金 → 勾选「我已核实」→ 确认入账。
2. **入账和查回**　`POST /api/recharges` → [recharge](../src/server/modules/wallet.ts) 核班次和会员，写充值单 → [applyBalance](../src/server/modules/wallet-core.ts) 同事务改余额、记流水。用 `idempotencyKey` [查回](../src/client/features/flows/useOperation.ts) `GET /api/operations/:key?type=recharge`。同号改金额会报 409。
3. **对账**　按 CZ 单号找到 `recharges`，用 `recharge_id` 对 `ledger_entries`。本金增加实收，赠金单列。[同号提交两次](../tests/concurrency.test.ts) 100 元只记一条流水，本金 10000、赠金 0。[模拟入账后返回 503](../e2e/review-fixes.spec.ts) 用合成套餐充 300 元，关闭面板后自动查回，待确认提示消失，充值流水只增一条，本金加 30000，赠金不变。

```sh
TEST_DATABASE_URL=${TEST_DATABASE_URL:?} npx vitest run tests/concurrency.test.ts -t '幂等：重复点击与超时重试'
E2E_BASE_URL=http://127.0.0.1:${verify_port:?} npx playwright test e2e/review-fixes.spec.ts --project=门店电脑 -g '入账后响应丢失：关闭面板后自动查回原单'
```

## 仓库入库与 ERP SKU

1. **按采购单收进总仓**　在 ERP 信息管理 → [SKU 维护](../src/client/features/inventory/InfoPage.tsx) → 物品资料（`/erp/info`）核对在用、纳管的物料。缺档由具备 `inventory.master` 的人[建档](../src/server/modules/inventory/material-save.ts)。库管需 `inventory.read` 和 `inventory.operate`，从[库存](../src/client/features/inventory/StockTab.tsx) → [收货入库](../src/client/features/inventory/DocFormPage.tsx)（`/inventory/new/receipt`）选供应商和已确认、未收完的采购单。
2. **核货再提交**　[扫码或输编号](../src/client/features/inventory/inboundChoice.ts)，同名或重码时按规格手选。核包装换算、仓库、送达、合格实收和待判，按要求补照片，确认收货。
3. **入账和查回**　[提交](../src/client/features/inventory/useDocSubmission.tsx) `POST /api/inventory/docs`（`docType=receipt`）→ [createDoc](../src/server/modules/inventory/docs.ts) → [核对条码、物料 materialId 与采购行 poLineId](../src/server/modules/inventory/doc-prepare.ts) → [confirmDoc](../src/server/modules/inventory/doc-confirm.ts) 同事务记单和库存流水。中断后用 `clientKey` 查 `GET /api/inventory/docs/by-key/:key`，按采购单和仓拆单时逐张核对。
4. **对库存**　[同名选料](../tests/warehouse-sku.test.ts)核品牌、规格和条码。[错码](../tests/inbound.test.ts)整单拒绝，单数和库存不变。[一箱 12 瓶](../tests/warehouse-inbound.test.ts)实收 8、待判 4，只入 8。配方要扣 9 瓶时先阻断，补收 4 再扣，`stock_moves.qty_delta_milli` 依次为 8000、4000、−9000，`materials.stock_milli` 余 3000。[页面收货](../e2e/inventory-inbound.spec.ts)核「收货入库已生效」、单据和货架库存。[模拟重提冲突](../e2e/inventory-receipt-recovery.spec.ts)核两次请求体相同，刷新仍待查回。

```sh
TEST_DATABASE_URL=${TEST_DATABASE_URL:?} npx vitest run tests/warehouse-sku.test.ts tests/inbound.test.ts tests/warehouse-inbound.test.ts -t '入库按编号、品牌|P03 批量入库|采购 1 箱 12 瓶'
E2E_BASE_URL=http://127.0.0.1:${verify_port:?} npx playwright test e2e/inventory-inbound.spec.ts e2e/inventory-receipt-recovery.spec.ts --project=门店电脑 -g '扫码加行、批量填货架位置|中断后刷新仍先查回'
```
