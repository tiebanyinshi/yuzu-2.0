// 压测有三笔不同的账：普通请求、故意等变化的长轮询、收银台办完一整单。不能用大量快速返回的轮询冲淡失败的结账。
export function latencies(samples) {
  if (!samples.length) return null;
  const sorted = samples.toSorted((a, b) => a - b);
  const at = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

export function loadResults() {
  const times = new Map();
  const errors = new Map();
  const firstSales = [];
  const laterSales = [];
  const tillsStarted = new Set();
  const tillsDone = new Set();
  let started = 0;
  let acceptedPages = 0;
  let pending = 0;
  let waiting = 0;
  let polls = 0;
  let attempts = 0;
  let tillBusyMs = 0;
  let finished = 0;
  function failed(key) {
    errors.set(key, (errors.get(key) ?? 0) + 1);
  }
  // 同一个请求可能连报连接断开、读取失败。结算一次，不能漏记，也不能重记。
  function begin(label, longPoll = false) {
    if (longPoll) waiting++;
    else {
      started++;
      pending++;
    }
    let done = false;
    const at = performance.now();
    return (problem) => {
      if (done) return;
      done = true;
      if (longPoll) {
        waiting--;
        polls++;
      } else {
        pending--;
        if (!times.has(label)) times.set(label, []);
        times.get(label).push(performance.now() - at);
      }
      if (problem) failed(label + ' ' + problem);
    };
  }
  function beginSale(index) {
    attempts++;
    // 按每台开始的次序分组。首单失败或慢于另一台第二单，都不拿后续单顶替。
    const samples = tillsStarted.has(index) ? laterSales : firstSales;
    tillsStarted.add(index);
    const at = performance.now();
    let done = false;
    return (problem) => {
      if (done) return;
      done = true;
      finished++;
      const duration = performance.now() - at;
      tillBusyMs += duration;
      if (problem) failed('收银中断 ' + problem);
      else {
        tillsDone.add(index);
        samples.push(duration);
      }
    };
  }
  function summary(tills, users = 0) {
    const all = latencies([...times.values()].flat());
    const routes = [...times].map(([route, values]) => ({ route, ...latencies(values) })).sort((a, b) => b.p95 - a.p95);
    const ok = !!all && all.p95 <= 1000 && errors.size === 0 && pending === 0 && attempts === finished && tillsDone.size >= tills && acceptedPages === users;
    return {
      ok,
      acceptedPages,
      tillsDone: tillsDone.size,
      started,
      pending,
      all,
      routes,
      polls,
      waiting,
      attempts,
      tillBusyMs,
      unfinished: attempts - finished,
      completed: firstSales.length + laterSales.length,
      sales: latencies([...firstSales, ...laterSales]),
      firstSales: latencies(firstSales),
      laterSales: latencies(laterSales),
      errors: Object.fromEntries(errors),
    };
  }
  return { begin, beginSale, summary, pageReady: () => acceptedPages++ };
}

/** 必须拿回与来访、金额都对得上的结清记录。只收到 200、或者某一步被拒，都不算办完。 */
export function checkoutMatches(result, visit, amount) {
  return Number.isSafeInteger(result?.id) && result.id > 0 && result.status === 'completed' && result.totalAmount === amount && result.bills?.length === 1 && result.bills[0]?.visitId === visit;
}

/** 收银确认之后用另一条连接逐张对账。重复回包、错单、少写和金额不符都不能报成吞吐量。 */
export function verifySales(receipts, rows) {
  if (rows.length !== receipts.length) return false;
  const found = new Map(rows.map((row) => [row.client_key, row]));
  for (const { key, id, visit, amount } of receipts) {
    const match = found.get(key);
    if (!match || Number(match.id) !== id || match.status !== 'completed' || Number(match.visit_id) !== visit || Number(match.total_amount) !== amount || Number(match.paid_amount) !== amount)
      return false;
    found.delete(key);
  }
  return found.size === 0;
}

/** 用发出的操作编号核对，而非只查成功回包。中断时数据库里可能已有单，或仍在提交。 */
export function reconcileCheckouts(keys, receipts, rows) {
  const sent = new Set(keys);
  const acknowledged = new Set(receipts.map((r) => r.key));
  const stored = new Set(rows.map((r) => r.client_key));
  const unacknowledged = [...stored].filter((key) => !acknowledged.has(key)).length;
  const consistent = keys.length === sent.size && sent.size === acknowledged.size && keys.every((key) => acknowledged.has(key)) && verifySales(receipts, rows);
  return { submitted: keys.length, stored: stored.size, unacknowledged, consistent };
}

// 压测脚本单独连接数据库，postgres.js 默认把 bigint 当字符串。接口要求数字，不能让挂账全被 400 拒绝。
export function loadDish(row) {
  const id = Number(row?.id);
  const price = Number(row?.price);
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(price) || price < 1) throw new Error('演示库缺少可用的餐饮项目或价格不对');
  return { id, price };
}
