import { useState } from 'react';
import { Button, Notice } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';

// 只读装机工具生成的摘要行。场地私钥文件不能在这里导入或发送到服务端。
export function DemoPair({ refresh }: { refresh: () => Promise<unknown> }) {
  const { staff, store, instance } = useSession();
  const [file, select] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [message, say] = useState('');
  if (instance !== 'demo' || staff.role !== 'owner') return <Notice tone="warning">请由演示店主完成首次场地配对。</Notice>;
  async function pair() {
    if (!file || busy) return;
    setBusy(true);
    say('');
    try {
      if (file.name !== 'netcafe.env' || file.size > 4096) throw new Error('请选择装机工具生成的 netcafe.env 文件。');
      const lines = (await file.text()).split(/\r?\n/);
      const hashes = lines.filter((l) => l.startsWith('NETCAFE_SITE_SHA256='));
      const ids = lines.filter((l) => l.startsWith('NETCAFE_STORE_ID='));
      const siteHash = hashes[0]?.match(/^NETCAFE_SITE_SHA256=([a-f0-9]{64})$/)?.[1];
      if (!siteHash || hashes.length !== 1 || ids.length !== 1 || ids[0] !== 'NETCAFE_STORE_ID=' + store.id) throw new Error('请核对场地文件中的摘要和门店编号。');
      await api.post('/api/admin/netcafe/demo-pair', { storeId: store.id, siteHash });
      select(undefined);
    } catch (error) {
      say(errorMessage(error));
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 rounded-lg border border-line p-4">
      <h2 className="font-semibold">
        首次配对 · {store.name}（门店 {store.id}）
      </h2>
      <p className="text-sm text-ink-2">选择装机工具生成的 netcafe.env。只登记场地摘要，配对后不能在网页更换。请保管好装机用的私有文件。</p>
      <div className="flex flex-wrap items-center gap-4">
        <input
          type="file"
          aria-label="场地摘要文件"
          accept=".env"
          disabled={busy}
          onChange={(e) => {
            select(e.target.files?.[0]);
            say('');
          }}
        />
        <Button disabled={!file || busy} loading={busy} onClick={() => void pair()}>
          确认配对
        </Button>
      </div>
      {message && <Notice tone="warning">{message} 可刷新核对，或用原文件重试。</Notice>}
    </section>
  );
}
