/* 汤崎「包房钟控」轻量化高兼容云端热页逻辑（纯 ES5，兼容 Android 5.0–14 System WebView，遵循 strict CSP） */
(function (win, doc) {
  'use strict';

  win.__TANGQI_ROOM_PANEL_WEB__ = '1';

  var STORAGE_PENDING_EXTEND = 'tangqi_panel_pending_extend_v1';
  var STORAGE_PENDING_CALL = 'tangqi_panel_pending_call_v1';
  var STORAGE_ADOPT_KEY = 'tangqi_panel_adopt_key_v1';
  var POLL_BOUND_MS = 5000;
  var POLL_PAIRING_MS = 4000;
  var PING_POLL_MS = 60000;
  var OFFLINE_PILL_DELAY_MS = 60000;
  var TZ_SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;

  var state = {
    view: null,
    deviceState: null,
    offline: false,
    denied: false,
    offlineSinceMs: 0,
    lastError: '',
    selectedSessionId: -1,
    actionBusy: false,
    pollInFlight: false,
    lastPollAtMs: 0,
    lastPingAtMs: 0,
    serverClockOffsetMs: 0,
    clockCalibrated: false,
    // 待上钟表单草稿
    startFormSessionId: -1,
    startBadgeDraft: '',
    verifiedTech: null,
    startTagDraft: '',
    startError: '',
    // 5 秒撤销倒计时
    undoKind: '',
    undoSession: null,
    undoExtendOpt: null,
    undoSecondsLeft: 0,
    undoTimerId: null,
    // 弹窗状态
    modalKind: '', // '' | 'extend' | 'finish' | 'action_error'
    modalSession: null,
    modalPickedIdx: 0,
    modalError: null,
    // 云端与原生配置
    callButtonLabel: '一键呼叫服务',
    remindMinutes: 5,
    cloudVersion: '',
    configVersion: '',
    storeTimezone: 'Asia/Shanghai',
    lastRenderedSig: '',
    noticeTimerId: null,
    // DOM 实时刷新引用
    renderedSessionIdForLive: -1,
    liveCountdownEl: null,
    liveSubClockEl: null,
    liveUndoTextEl: null,
    livePairCountdownEl: null,
    activeBadgeInputEl: null,
    activeTagInputEl: null
  };

  var elRoomTitle = doc.getElementById('room-title');
  var elOfflinePill = doc.getElementById('offline-pill');
  var elServerClock = doc.getElementById('server-clock');
  var elBtnRefresh = doc.getElementById('btn-refresh');
  var elBtnBack = doc.getElementById('btn-back');
  var elPendingBanner = doc.getElementById('pending-banner');
  var elPendingText = doc.getElementById('pending-text');
  var elBtnPendingRetry = doc.getElementById('btn-pending-retry');
  var elNoticeBar = doc.getElementById('notice-bar');
  var elBodyContainer = doc.getElementById('body-container');
  var elModalBackdrop = doc.getElementById('modal-backdrop');
  var elModalTitle = doc.getElementById('modal-title');
  var elModalBody = doc.getElementById('modal-body');
  var elModalActions = doc.getElementById('modal-actions');

  function hasNative() {
    return !!(win.TangqiNative && typeof win.TangqiNative === 'object');
  }

  function hasNativeMethod(methodName) {
    return hasNative() && typeof win.TangqiNative[methodName] === 'function';
  }

  /** 按实际传入参数个数精准调用 Android @JavascriptInterface 方法，避免尾随 undefined 导致 Chromium Java Bridge 参数个数不匹配静默失败 */
  function callNative(methodName) {
    if (!hasNativeMethod(methodName)) return null;
    try {
      var bridge = win.TangqiNative;
      var argc = arguments.length - 1;
      if (argc === 0) return bridge[methodName]();
      if (argc === 1) return bridge[methodName](arguments[1]);
      if (argc === 2) return bridge[methodName](arguments[1], arguments[2]);
      if (argc === 3) return bridge[methodName](arguments[1], arguments[2], arguments[3]);
      if (argc === 4) return bridge[methodName](arguments[1], arguments[2], arguments[3], arguments[4]);
      return bridge[methodName](arguments[1], arguments[2], arguments[3], arguments[4], arguments[5]);
    } catch (e) {
      // 忽略桥接异常，保持网页功能可用
    }
    return null;
  }

  function monoNowMs() {
    if (win.performance && typeof win.performance.now === 'function') {
      return Math.floor(win.performance.now());
    }
    return new Date().getTime();
  }

  function serverNowMs() {
    if (!state.clockCalibrated) {
      return new Date().getTime();
    }
    return monoNowMs() + state.serverClockOffsetMs;
  }

  function calibrateClock(isoStr) {
    var ms = parseIsoUtcMs(isoStr);
    if (ms > 0) {
      state.serverClockOffsetMs = ms - monoNowMs();
      state.clockCalibrated = true;
    }
  }

  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  /** 纯 ES5 解析 ISO-8601 时间（UTC 或 +/-HH:MM 偏移），不依赖设备本地时区 */
  function parseIsoUtcMs(iso) {
    if (!iso || typeof iso !== 'string') return -1;
    var s = iso.replace(/^\s+|\s+$/g, '');
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/.exec(s);
    if (!m) return -1;
    var year = parseInt(m[1], 10);
    var month = parseInt(m[2], 10) - 1;
    var day = parseInt(m[3], 10);
    var hour = parseInt(m[4], 10);
    var min = parseInt(m[5], 10);
    var sec = parseInt(m[6], 10);
    var ms = 0;
    if (m[7]) {
      ms = parseInt((m[7] + '000').substring(0, 3), 10);
    }
    var utcMs = Date.UTC(year, month, day, hour, min, sec, ms);
    if (isNaN(utcMs)) return -1;
    var tz = m[8];
    if (tz !== 'Z') {
      var sign = tz.charAt(0) === '-' ? -1 : 1;
      var digits = tz.substring(1).replace(':', '');
      var offH = parseInt(digits.substring(0, 2), 10);
      var offM = parseInt(digits.substring(2, 4), 10);
      utcMs -= sign * (offH * 60 + offM) * 60000;
    }
    return utcMs;
  }

  /** 显式按门店时区（来自 /api/ping timezone，默认 Asia/Shanghai）格式化时钟，老 WebView 自动兜底 UTC+8，绝不依赖本机系统时区 */
  function formatStoreTime(utcMs, withSeconds) {
    if (!utcMs || utcMs <= 0) return withSeconds ? '--:--:--' : '--:--';
    var tz = state.storeTimezone || 'Asia/Shanghai';
    if (win.Intl && typeof win.Intl.DateTimeFormat === 'function') {
      try {
        var opts = { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit' };
        if (withSeconds) opts.second = '2-digit';
        var formatted = new win.Intl.DateTimeFormat('en-GB', opts).format(new Date(utcMs));
        if (/^\d{2}:\d{2}(:\d{2})?$/.test(formatted)) {
          return formatted.replace(/^24:/, '00:');
        }
      } catch (e) {
        // 老 Android WebView 无完整 ICU 时区数据时回退下方 Asia/Shanghai UTC+8 计算
      }
    }
    var d = new Date(utcMs + TZ_SHANGHAI_OFFSET_MS);
    var hh = pad2(d.getUTCHours());
    var mm = pad2(d.getUTCMinutes());
    if (!withSeconds) return hh + ':' + mm;
    return hh + ':' + mm + ':' + pad2(d.getUTCSeconds());
  }

  function formatCountdown(remainMs) {
    var over = remainMs < 0;
    var totalSec = Math.floor(Math.abs(remainMs) / 1000);
    var mins = Math.floor(totalSec / 60);
    var secs = totalSec % 60;
    var body = pad2(mins) + ':' + pad2(secs);
    return over ? '+' + body : body;
  }

  function formatYuan(cents) {
    var neg = cents < 0;
    var abs = Math.abs(cents);
    var yuan = Math.floor(abs / 100);
    var rem = abs % 100;
    var body = rem === 0 ? '¥' + yuan : '¥' + yuan + '.' + pad2(rem);
    return neg ? '-' + body : body;
  }

  function formatPairCode(code) {
    if (!code) return '';
    var c = ('' + code).replace(/^\s+|\s+$/g, '').toUpperCase();
    if (c.length === 6) {
      return c.substring(0, 3) + ' ' + c.substring(3);
    }
    return c;
  }

  function pairCodeMinutesLeft(expiresAtMs, nowMs) {
    if (expiresAtMs <= 0 || nowMs <= 0) return 0;
    var diff = expiresAtMs - nowMs;
    if (diff <= 0) return 0;
    return Math.floor((diff + 59999) / 60000);
  }

  function shouldEnrollPairCode(stName, expiresAtMs, nowMs) {
    if (!stName || stName === 'none' || stName === 'ended') return true;
    return stName === 'pending' && expiresAtMs > 0 && nowMs > 0 && expiresAtMs <= nowMs;
  }

  function normalizeCardUidIfMatch(raw) {
    if (!raw) return '';
    var cleaned = ('' + raw).replace(/[\s:-]/g, '');
    if (/^[0-9A-Fa-f]{8,64}$/.test(cleaned)) {
      return cleaned.toUpperCase();
    }
    return '';
  }

  function normalizeTagCode(raw) {
    if (!raw) return '';
    var str = '' + raw;
    var out = '';
    var i;
    for (i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code === 0x3000) code = 32;
      else if (code >= 0xFF01 && code <= 0xFF5E) code -= 0xFEE0;
      var ch = String.fromCharCode(code);
      if (!/\s/.test(ch)) {
        out += ch.toUpperCase();
      }
    }
    return out;
  }

  function generateUuidV4() {
    var bytes = [];
    var i;
    if (win.crypto && typeof win.crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(16);
      win.crypto.getRandomValues(arr);
      for (i = 0; i < 16; i++) bytes.push(arr[i]);
    } else {
      for (i = 0; i < 16; i++) bytes.push(Math.floor(Math.random() * 256));
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = '';
    for (i = 0; i < 16; i++) {
      var h = bytes[i].toString(16);
      hex += h.length === 1 ? '0' + h : h;
    }
    return (
      hex.substring(0, 8) + '-' +
      hex.substring(8, 12) + '-' +
      hex.substring(12, 16) + '-' +
      hex.substring(16, 20) + '-' +
      hex.substring(20, 32)
    );
  }

  function currentOrigin() {
    if (win.location && win.location.origin) return win.location.origin;
    if (win.location && win.location.protocol && win.location.host) {
      return win.location.protocol + '//' + win.location.host;
    }
    return '';
  }

  // ─────────────────── 「结果待确认」本地落盘与读回核对 ───────────────────

  function storageKeyForPending(kind) {
    return kind === 'extend' ? STORAGE_PENDING_EXTEND : STORAGE_PENDING_CALL;
  }

  function isAllowedPendingPath(kind, path) {
    if (typeof path !== 'string') return false;
    if (kind === 'extend') return /^\/api\/room-terminal\/sessions\/\d+\/extend$/.test(path);
    if (kind === 'call') return path === '/api/room-terminal/calls';
    return false;
  }

  function isValidUuid(str) {
    return typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);
  }

  function parseValidatedPendingOp(kind, raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      var obj = JSON.parse(raw);
      if (!obj || obj.kind !== kind || !isValidUuid(obj.key) || !isAllowedPendingPath(kind, obj.path) || !obj.bodyJson) {
        return null;
      }
      if (obj.origin && obj.origin !== currentOrigin()) return null;
      var parsedBody = JSON.parse(obj.bodyJson);
      if (!parsedBody || typeof parsedBody !== 'object' || parsedBody.clientKey !== obj.key) {
        return null;
      }
      return obj;
    } catch (e) {
      return null;
    }
  }

  /** 在 Android 外壳内统一读写原生 PendingOpStore，实现云端热页与原生兜底引擎单一持久源共享，杜绝切换引擎重复挂账 */
  function usesSharedNativePendingStore() {
    return hasNativeMethod('loadPendingOpJson')
      && hasNativeMethod('savePendingOpJson')
      && hasNativeMethod('clearPendingOpIfMatch');
  }

  function loadPendingOp(kind) {
    if (usesSharedNativePendingStore()) {
      var nativeRaw = callNative('loadPendingOpJson', kind);
      return parseValidatedPendingOp(kind, nativeRaw);
    }
    try {
      return parseValidatedPendingOp(kind, win.localStorage.getItem(storageKeyForPending(kind)));
    } catch (e) {
      return null;
    }
  }

  function saveAndVerifyPendingOp(kind, key, path, bodyObj, summary) {
    var bodyJson = JSON.stringify(bodyObj);
    if (usesSharedNativePendingStore()) {
      var savedRaw = callNative('savePendingOpJson', kind, key, path, bodyJson, summary || '');
      var saved = parseValidatedPendingOp(kind, savedRaw);
      if (!saved || saved.key !== key || saved.path !== path || saved.bodyJson !== bodyJson) {
        return null;
      }
      var readBackNative = loadPendingOp(kind);
      if (!readBackNative || readBackNative.key !== key || readBackNative.path !== path || readBackNative.bodyJson !== bodyJson) {
        return null;
      }
      syncNativeBusyFlag();
      return readBackNative;
    }
    var rec = {
      kind: kind,
      key: key,
      origin: currentOrigin(),
      path: path,
      bodyJson: bodyJson,
      summary: summary || '',
      createdAtMs: new Date().getTime()
    };
    var storeKey = storageKeyForPending(kind);
    try {
      var encoded = JSON.stringify(rec);
      win.localStorage.setItem(storeKey, encoded);
      var readBack = parseValidatedPendingOp(kind, win.localStorage.getItem(storeKey));
      if (!readBack || readBack.key !== key || readBack.path !== path || readBack.bodyJson !== bodyJson) {
        return null;
      }
      syncNativeBusyFlag();
      return readBack;
    } catch (e) {
      return null;
    }
  }

  function clearPendingOpIfMatch(kind, key) {
    if (usesSharedNativePendingStore()) {
      callNative('clearPendingOpIfMatch', kind, key);
    }
    try {
      var cur = parseValidatedPendingOp(kind, win.localStorage.getItem(storageKeyForPending(kind)));
      if (cur && cur.key === key) {
        win.localStorage.removeItem(storageKeyForPending(kind));
      }
    } catch (e) {
      // 忽略
    }
    syncNativeBusyFlag();
  }

  function firstPendingOp() {
    return loadPendingOp('extend') || loadPendingOp('call');
  }

  function getOrCreateAdoptClientKey() {
    if (hasNativeMethod('getOrCreateAdoptClientKey')) {
      var nativeKey = callNative('getOrCreateAdoptClientKey');
      return isValidUuid(nativeKey) ? nativeKey : '';
    }
    try {
      var existing = win.localStorage.getItem(STORAGE_ADOPT_KEY);
      if (isValidUuid(existing)) return existing;
      var created = generateUuidV4();
      win.localStorage.setItem(STORAGE_ADOPT_KEY, created);
      var readBack = win.localStorage.getItem(STORAGE_ADOPT_KEY);
      return readBack === created ? created : '';
    } catch (e) {
      return '';
    }
  }

  function clearAdoptClientKey() {
    if (hasNativeMethod('clearAdoptClientKey')) {
      callNative('clearAdoptClientKey');
    }
    try {
      win.localStorage.removeItem(STORAGE_ADOPT_KEY);
    } catch (e) {
      // 忽略
    }
  }

  function syncNativeBusyFlag() {
    var busy = !!(state.undoKind || firstPendingOp());
    callNative('setWebUndoOrPending', busy);
  }

  // ─────────────────── 同源 XHR JSON 客户端（兼容 Android 5+） ───────────────────

  function isUncertainStatus(status) {
    return status <= 0 || status === 408 || status === 429 || status >= 500;
  }

  function apiRequest(method, path, bodyJson, callback) {
    var xhr = new XMLHttpRequest();
    var done = false;
    function finish(res) {
      if (done) return;
      done = true;
      callback(res);
    }
    try {
      xhr.open(method, path, true);
      xhr.timeout = 10000;
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (method !== 'GET' && method !== 'HEAD') {
        xhr.setRequestHeader('Content-Type', 'application/json; charset=UTF-8');
      }
    } catch (e) {
      finish({ status: 0, json: null, errorCode: 'NETWORK_ERROR', errorMessage: '无法发起网络请求', networkError: true });
      return;
    }

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var status = xhr.status || 0;
      if (status === 0) {
        finish({ status: 0, json: null, errorCode: 'NETWORK_ERROR', errorMessage: '网络连接失败，请检查门店 Wi-Fi 或网线', networkError: true });
        return;
      }
      var json = null;
      if (xhr.responseText) {
        try {
          json = JSON.parse(xhr.responseText);
        } catch (e) {
          json = null;
        }
      }
      if (status >= 200 && status < 300 && json) {
        if (json.serverTime) calibrateClock(json.serverTime);
        else if (json.time) calibrateClock(json.time);
      }
      var errCode = '';
      var errMsg = '';
      if (json && json.error) {
        errCode = json.error.code || '';
        errMsg = json.error.message || '';
      }
      finish({
        status: status,
        json: json,
        errorCode: errCode,
        errorMessage: errMsg,
        networkError: false
      });
    };

    xhr.ontimeout = function () {
      finish({ status: 0, json: null, errorCode: 'TIMEOUT', errorMessage: '请求超时，请检查门店网络', networkError: true });
    };
    xhr.onerror = function () {
      finish({ status: 0, json: null, errorCode: 'NETWORK_ERROR', errorMessage: '网络连接中断，请检查门店 Wi-Fi 或网线', networkError: true });
    };

    try {
      xhr.send(bodyJson != null ? bodyJson : null);
    } catch (e) {
      finish({ status: 0, json: null, errorCode: 'NETWORK_ERROR', errorMessage: '发送请求失败', networkError: true });
    }
  }

  function isOkRes(res) {
    return !res.networkError && res.status >= 200 && res.status < 300 && !!res.json && !res.errorCode;
  }

  function isUncertainRes(res) {
    return res.networkError || isUncertainStatus(res.status) || (res.status >= 200 && res.status < 300 && !res.json);
  }

  function displayResError(res, fallback) {
    if (res.errorMessage) return res.errorMessage;
    if (res.networkError) return '网络连接失败，请检查门店 Wi-Fi 或网线';
    if (res.status >= 500) return '门店服务器正在重启或维护（HTTP ' + res.status + '）';
    if (res.status === 401) return '设备尚未配对，请在后台输入 6 位设备码绑定房间';
    if (res.status === 403) return '背后的终端号账号已停用或无「包房终端」权限，请联系店长处理';
    return fallback;
  }

  /** 门店系统回了「没登录 / 没这个权限」（401、403），不是断网 */
  function isDeniedRes(res) {
    return !res.networkError && (res.status === 401 || res.status === 403);
  }

  /**
   * 这一次没同步成：顶上那一格、配对页都照原因写——没有权限，还是断网、门店系统没回应
   * （试营业前排查，2026-12-31：没权限的账号打开也写「连接中断」「暂时连不上门店系统」，店员去查网线）
   */
  function markSyncFailed(res, fallback) {
    state.offline = true;
    state.denied = isDeniedRes(res);
    if (state.denied) {
      state.offlineSinceMs = 0;
    } else if (!state.offlineSinceMs) {
      state.offlineSinceMs = monoNowMs();
    }
    state.lastError = res.errorCode === 'FORBIDDEN' ? '这个账号没有「包房终端」权限，请联系店长处理，或换包房终端的账号登录' : displayResError(res, fallback);
    state.pollInFlight = false;
    renderIfChanged();
  }

  function clearSyncErrorState() {
    state.offline = false;
    state.denied = false;
    state.offlineSinceMs = 0;
    state.lastError = '';
  }

  /**
   * 顶栏状态药丸显示条件（店主 2027-01-02）：
   * - 无权限（401/403）或冷启动尚未拿到任何房号/配对页时立即提示；
   * - 已绑房正常运行中遇到网络波动，持续满 60 秒不通才亮起，短时抖动静默重试不打扰。
   */
  function shouldShowOfflinePill() {
    if (!state.offline) return false;
    if (state.denied) return true;
    if (!(state.view && state.view.bound)) return true;
    return state.offlineSinceMs > 0 && monoNowMs() - state.offlineSinceMs >= OFFLINE_PILL_DELAY_MS;
  }

  // ─────────────────── 数据解析（对齐 TerminalModels.java） ───────────────────

  function parseTerminalView(o) {
    if (!o) return null;
    var room = o.room || null;
    var term = o.terminal || null;
    var bound = !!(term && room);
    var sessions = [];
    var rawSessions = o.sessions || [];
    var i, j;
    for (i = 0; i < rawSessions.length; i++) {
      var s = rawSessions[i];
      if (!s) continue;
      var opts = [];
      var rawOpts = s.extendOptions || [];
      for (j = 0; j < rawOpts.length; j++) {
        var opt = rawOpts[j];
        if (!opt) continue;
        opts.push({
          mode: opt.mode || 'single',
          minutes: opt.minutes || 60,
          unitPrice: typeof opt.unitPrice === 'number' ? opt.unitPrice : 0
        });
      }
      var unitPrice = typeof s.unitPrice === 'number' ? s.unitPrice : -1;
      var perClockMinutes = s.perClockMinutes > 0 ? s.perClockMinutes : 60;
      if (opts.length === 0 && unitPrice > 0) {
        opts.push({ mode: 'single', minutes: perClockMinutes, unitPrice: unitPrice });
      }
      sessions.push({
        id: s.id || 0,
        sessionNo: s.sessionNo || '',
        technicianId: s.technicianId || 0,
        techNo: s.techNo || '',
        techName: s.techName || '',
        tagHint: s.tagHint || '',
        itemName: s.itemName || '',
        callType: s.callType || 'rotation',
        clocks: s.clocks || 1,
        minutes: s.minutes || perClockMinutes,
        status: s.status || 'waiting',
        startedAtMs: parseIsoUtcMs(s.startedAt),
        pausedAtMs: parseIsoUtcMs(s.pausedAt),
        pausedSeconds: s.pausedSeconds || 0,
        plannedEndMs: parseIsoUtcMs(s.plannedEnd),
        unitPrice: unitPrice,
        perClockMinutes: perClockMinutes,
        extendOptions: opts
      });
    }
    var calls = [];
    var rawCalls = o.calls || [];
    for (i = 0; i < rawCalls.length; i++) {
      var c = rawCalls[i];
      if (!c) continue;
      calls.push({
        id: c.id || 0,
        target: c.target || 'service',
        note: c.note || '',
        status: c.status || 'pending',
        createdAtMs: parseIsoUtcMs(c.createdAt),
        ackedByName: c.ackedByName || ''
      });
    }
    return {
      serverTimeMs: parseIsoUtcMs(o.serverTime),
      bound: bound,
      orderActive: !!o.orderActive,
      roomId: room ? room.id || 0 : 0,
      roomCode: room ? room.code || '' : '',
      roomLabel: room ? room.label || '' : '',
      floorCode: room ? room.floorCode || '' : '',
      sessions: sessions,
      calls: calls
    };
  }

  function parseDeviceState(o) {
    if (!o) {
      return { state: 'none', mode: 'panel', code: '', expiresAtMs: -1, serverTimeMs: -1, label: '', reason: '' };
    }
    return {
      state: o.state || 'none',
      mode: o.mode || 'panel',
      code: o.code || '',
      expiresAtMs: parseIsoUtcMs(o.expiresAt),
      serverTimeMs: parseIsoUtcMs(o.serverTime),
      label: o.label || '',
      reason: o.reason || ''
    };
  }

  function callTypeLabel(callType) {
    if (callType === 'designated') return '点钟';
    if (callType === 'call') return '扩钟';
    return '轮钟';
  }

  function extendModeLabel(mode) {
    return mode === 'double' ? '加双钟' : '加单钟';
  }

  function findPendingCall(calls) {
    if (!calls) return null;
    var i;
    for (i = 0; i < calls.length; i++) {
      if (calls[i].status === 'pending') {
        return calls[i];
      }
    }
    return null;
  }

  function collectOrderCalls(calls) {
    var out = [];
    if (!calls) return out;
    var i;
    for (i = 0; i < calls.length; i++) {
      var st = calls[i].status;
      if (st === 'pending' || st === 'acked' || st === 'done') {
        out.push(calls[i]);
      }
    }
    return out;
  }

  function callStatusLabel(c) {
    if (!c) return '';
    if (c.status === 'pending') return '等待康美响应';
    if (c.status === 'acked' || c.status === 'done') return c.ackedByName ? '已由 ' + c.ackedByName + ' 响应' : '康美已响应';
    if (c.status === 'cancelled') return '已取消';
    return c.status;
  }

  function pickCurrentSession(sessions) {
    if (!sessions || sessions.length === 0) return null;
    var i;
    for (i = 0; i < sessions.length; i++) {
      if (sessions[i].id === state.selectedSessionId) return sessions[i];
    }
    for (i = 0; i < sessions.length; i++) {
      if (sessions[i].status === 'serving') return sessions[i];
    }
    return sessions[0];
  }

  // ─────────────────── 提示横幅与轮询同步 ───────────────────

  function showNotice(text, level) {
    if (!elNoticeBar) return;
    elNoticeBar.textContent = text;
    elNoticeBar.className = 'notice-bar notice-' + (level || 'info');
    if (state.noticeTimerId) {
      win.clearTimeout(state.noticeTimerId);
    }
    state.noticeTimerId = win.setTimeout(function () {
      elNoticeBar.className = 'notice-bar hidden';
      state.noticeTimerId = null;
    }, 4000);
  }

  function syncPingVersion() {
    state.lastPingAtMs = monoNowMs();
    apiRequest('GET', '/api/ping', null, function (res) {
      if (isOkRes(res) && res.json) {
        if (res.json.timezone && typeof res.json.timezone === 'string') {
          state.storeTimezone = res.json.timezone;
        }
        if (res.json.version && state.cloudVersion !== res.json.version) {
          state.cloudVersion = res.json.version;
          renderIfChanged();
        }
      }
    });
  }

  function syncTerminal() {
    if (state.pollInFlight) return;
    state.pollInFlight = true;
    state.lastPollAtMs = monoNowMs();

    apiRequest('GET', '/api/room-terminal', null, function (res) {
      if (isOkRes(res)) {
        var v = parseTerminalView(res.json);
        if (v && v.bound) {
          var becameBound = !(state.view && state.view.bound);
          state.view = v;
          state.deviceState = { state: 'bound', mode: 'panel', code: '', expiresAtMs: -1, serverTimeMs: v.serverTimeMs, label: v.roomLabel, reason: '' };
          clearSyncErrorState();
          state.pollInFlight = false;
          if (becameBound) {
            callNative('syncDeviceCookie');
          }
          renderIfChanged();
          return;
        }
        state.view = null;
        syncPairingState();
        return;
      }
      var needPairing = !res.networkError && (
        res.status === 401 ||
        (res.status === 409 && res.errorCode === 'TERMINAL_NOT_BOUND') ||
        (res.status === 403 && res.errorCode === 'TERMINAL_ACCOUNT_OFF')
      );
      if (needPairing) {
        state.view = null;
        syncPairingState();
        return;
      }
      markSyncFailed(res, '同步门店系统失败');
    });
  }

  function syncPairingState() {
    apiRequest('GET', '/api/room-terminal/panel-device', null, function (res) {
      if (!isOkRes(res)) {
        markSyncFailed(res, '连接门店系统获取 6 位设备码失败');
        return;
      }
      var st = parseDeviceState(res.json);
      if (st.state === 'legacy') {
        var adoptKey = getOrCreateAdoptClientKey();
        if (!adoptKey) {
          state.offline = true;
          state.denied = false;
          state.lastError = '无法写入本机迁移编号，已保留原绑定状态';
          state.pollInFlight = false;
          renderIfChanged();
          return;
        }
        apiRequest('POST', '/api/room-terminal/panel-device/adopt', JSON.stringify({ clientKey: adoptKey }), function (adoptRes) {
          if (isOkRes(adoptRes)) {
            var adopted = parseDeviceState(adoptRes.json);
            if (adopted.state === 'bound') {
              clearAdoptClientKey();
              callNative('syncDeviceCookie');
              fetchBoundViewAfterPair(adopted);
              return;
            }
            state.offline = true;
            state.denied = false;
            state.lastError = '正在平滑升级设备凭证，将自动重试';
            state.pollInFlight = false;
            renderIfChanged();
            return;
          }
          if (isUncertainRes(adoptRes)) {
            markSyncFailed(adoptRes, '正在平滑升级设备凭证，将自动重试');
            return;
          }
          clearAdoptClientKey();
          enrollNewPairCode();
        });
        return;
      }

      var nowMs = st.serverTimeMs > 0 ? st.serverTimeMs : serverNowMs();
      if (shouldEnrollPairCode(st.state, st.expiresAtMs, nowMs)) {
        enrollNewPairCode();
        return;
      }
      if (st.state === 'bound') {
        callNative('syncDeviceCookie');
        fetchBoundViewAfterPair(st);
        return;
      }
      state.deviceState = st;
      state.view = null;
      clearSyncErrorState();
      state.pollInFlight = false;
      renderIfChanged();
    });
  }

  function enrollNewPairCode() {
    apiRequest('POST', '/api/room-terminal/panel-device/enroll', '{}', function (res) {
      if (!isOkRes(res)) {
        markSyncFailed(res, '领取 6 位设备码失败');
        return;
      }
      var st = parseDeviceState(res.json);
      state.deviceState = st;
      state.view = null;
      clearSyncErrorState();
      callNative('syncDeviceCookie');
      state.pollInFlight = false;
      renderIfChanged();
    });
  }

  function fetchBoundViewAfterPair(st) {
    state.deviceState = st;
    apiRequest('GET', '/api/room-terminal', null, function (viewRes) {
      if (!isOkRes(viewRes)) {
        markSyncFailed(viewRes, '已绑定房间，正在同步本房钟单…');
        return;
      }
      state.view = parseTerminalView(viewRes.json);
      clearSyncErrorState();
      state.pollInFlight = false;
      renderIfChanged();
    });
  }

  // ─────────────────── DOM 构建工具（纯安全文本，防 XSS） ───────────────────

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  // ─────────────────── 渲染调度 ───────────────────

  function computeUiSignature() {
    var pExt = loadPendingOp('extend');
    var pCall = loadPendingOp('call');
    var parts = [
      state.callButtonLabel,
      state.cloudVersion,
      state.configVersion,
      state.actionBusy ? '1' : '0',
      '' + state.selectedSessionId,
      state.verifiedTech ? '' + state.verifiedTech.id : '0',
      state.startError,
      state.undoKind,
      pExt ? pExt.key : '',
      pCall ? pCall.key : '',
      state.offline ? (state.denied ? '2' : '1') : '0',
      state.lastError
    ];
    if (state.deviceState) {
      parts.push(state.deviceState.state + ':' + state.deviceState.code + ':' + state.deviceState.expiresAtMs);
    }
    if (state.view) {
      parts.push((state.view.bound ? 'B' : 'U') + ':' + (state.view.orderActive ? '1' : '0') + ':' + state.view.roomId + ':' + state.view.roomLabel);
      var i;
      for (i = 0; i < state.view.sessions.length; i++) {
        var s = state.view.sessions[i];
        parts.push(s.id + ':' + s.status + ':' + s.clocks + ':' + s.minutes + ':' + s.plannedEndMs + ':' + s.pausedAtMs);
      }
      for (i = 0; i < state.view.calls.length; i++) {
        var c = state.view.calls[i];
        parts.push('C' + c.id + ':' + c.status + ':' + c.ackedByName);
      }
    }
    return parts.join('|');
  }

  function renderIfChanged() {
    var sig = computeUiSignature();
    updateTopBar();
    updatePendingBanner();
    if (sig === state.lastRenderedSig) {
      updateLiveClocks();
      return;
    }
    state.lastRenderedSig = sig;
    renderBodyNow();
    updateLiveClocks();
  }

  function forceRender() {
    state.lastRenderedSig = '';
    renderIfChanged();
  }

  function updateTopBar() {
    if (state.view && state.view.bound) {
      elRoomTitle.textContent = state.view.roomLabel || '包房钟控';
    } else {
      elRoomTitle.textContent = '包房钟控 · 汤崎';
    }
    if (shouldShowOfflinePill()) {
      elOfflinePill.textContent = state.denied ? '没有权限' : '连接中断';
      elOfflinePill.className = 'offline-pill';
    } else {
      elOfflinePill.className = 'offline-pill hidden';
    }
  }

  function updatePendingBanner() {
    var op = firstPendingOp();
    if (!op) {
      elPendingBanner.className = 'banner banner-warn hidden';
      return;
    }
    elPendingBanner.className = 'banner banner-warn';
    elPendingText.textContent = '结果待确认：「' + op.summary + '」未收到门店系统回包，请原样重新提交核对（不重复记账）';
    elBtnPendingRetry.disabled = state.actionBusy;
  }

  function renderBodyNow() {
    state.liveCountdownEl = null;
    state.liveSubClockEl = null;
    state.liveUndoTextEl = null;
    state.livePairCountdownEl = null;
    state.activeBadgeInputEl = null;
    state.activeTagInputEl = null;
    state.renderedSessionIdForLive = -1;

    clearNode(elBodyContainer);

    if (!state.view && !state.deviceState && !state.offline) {
      var wrap = el('div', 'center-screen');
      wrap.appendChild(el('div', 'connecting-text', '正在连接门店系统并核对设备绑定…'));
      elBodyContainer.appendChild(wrap);
      return;
    }

    if (state.view && state.view.bound) {
      elBodyContainer.appendChild(buildMainGrid(state.view));
      return;
    }

    elBodyContainer.appendChild(buildPairCodeScreen());
  }

  // ─────────────────── 界面 1：6 位设备码配对页 ───────────────────

  function buildPairCodeScreen() {
    var wrap = el('div', 'center-screen');
    var card = el('div', 'pair-card');
    var st = state.deviceState;

    if (st && st.state === 'account_off') {
      card.appendChild(el('div', 'pair-title pair-title-err', '这台面板暂时不能使用'));
      card.appendChild(el('div', 'pair-desc', '这台面板背后的门店「包房终端」账号已停用或缺少权限，请联系店长在后台恢复后自动恢复使用。'));
      var actOff = el('div', 'pair-actions');
      var btnOff = el('button', 'btn-primary', '重新检测状态');
      btnOff.type = 'button';
      btnOff.addEventListener('click', function () {
        syncTerminal();
      });
      actOff.appendChild(btnOff);
      card.appendChild(actOff);
    } else if (state.offline && (!st || st.state !== 'pending' || !st.code)) {
      card.appendChild(el('div', 'pair-title pair-title-warn', state.denied ? '没有权限' : '暂时连不上门店系统'));
      card.appendChild(el('div', 'pair-desc', (state.lastError || '网络未连接或服务器正在重启') + '（' + currentOrigin() + '）'));
      var actNet = el('div', 'pair-actions');
      var btnNet = el('button', 'btn-primary', state.denied ? '再试一次' : '立即重试连接');
      btnNet.type = 'button';
      btnNet.addEventListener('click', function () {
        syncTerminal();
      });
      actNet.appendChild(btnNet);
      card.appendChild(actNet);
    } else if (st && st.state === 'pending' && st.code) {
      card.appendChild(el('div', 'pair-title', '包房钟控 · 6 位设备码后台绑定房间'));
      card.appendChild(el('div', 'pair-desc', '免账号登录：请管理员在电脑或手机打开后台「包房终端」页，输入下方 6 位设备码并选择本机房间，绑好后几秒内自动进入。'));

      var codeBox = el('div', 'code-box');
      codeBox.appendChild(el('div', 'code-label', '6 位设备码'));
      codeBox.appendChild(el('div', 'code-value', formatPairCode(st.code)));
      card.appendChild(codeBox);

      var minsLeft = pairCodeMinutesLeft(st.expiresAtMs, serverNowMs());
      var meta = el('div', 'pair-meta', '绑好后自动进入 · 约 ' + minsLeft + ' 分钟后自动换新码 · ' + currentOrigin());
      state.livePairCountdownEl = meta;
      card.appendChild(meta);

      var actPair = el('div', 'pair-actions');
      var btnCheck = el('button', 'btn-primary', '立即检查绑定状态');
      btnCheck.type = 'button';
      btnCheck.addEventListener('click', function () {
        showNotice('正在查询后台绑定状态…', 'info');
        syncTerminal();
      });
      actPair.appendChild(btnCheck);
      card.appendChild(actPair);
    } else {
      card.appendChild(el('div', 'connecting-text', '正在向门店系统申请 6 位设备码…'));
    }

    card.appendChild(el('div', 'pair-tip', '提示：左上角区域连续点击 5 下可打开设备诊断、切换服务器地址或重新领码。'));
    wrap.appendChild(card);
    return wrap;
  }

  // ─────────────────── 界面 2：三栏包房钟控主屏 ───────────────────

  function buildMainGrid(view) {
    var current = pickCurrentSession(view.sessions);
    if (current) {
      state.selectedSessionId = current.id;
      if (state.startFormSessionId !== current.id) {
        state.startFormSessionId = current.id;
        state.startBadgeDraft = '';
        state.verifiedTech = null;
        state.startTagDraft = '';
        state.startError = '';
      }
    } else {
      state.selectedSessionId = -1;
    }

    var grid = el('div', 'main-grid');
    grid.appendChild(buildLeftRail(view, current));
    grid.appendChild(buildCenterPane(current));
    grid.appendChild(buildRightRail(view));
    return grid;
  }

  function buildLeftRail(view, current) {
    var rail = el('aside', 'left-rail');
    rail.appendChild(el('div', 'rail-title', '本房的钟 · ' + view.sessions.length));

    var list = el('div', 'session-list');
    if (view.sessions.length === 0) {
      list.appendChild(el('div', 'session-empty', '暂无派钟。康美养生或钟房派单至本房后，将在 5 秒内自动显示。'));
    } else {
      var i;
      for (i = 0; i < view.sessions.length; i++) {
        (function (s) {
          var sel = !!(current && s.id === current.id);
          var btn = el('button', 'session-card' + (sel ? ' session-card-selected' : ''));
          btn.type = 'button';

          var top = el('div', 'session-card-top');
          top.appendChild(el('span', 'session-tech', s.techNo + '号 ' + s.techName));

          var isServing = s.status === 'serving';
          var isPaused = s.pausedAtMs > 0;
          var badgeText = isServing ? (isPaused ? '已暂停' : '上钟中') : '待上钟';
          var badgeCls = isServing ? (isPaused ? 'badge-paused' : 'badge-serving') : 'badge-waiting';
          top.appendChild(el('span', 'session-badge ' + badgeCls, badgeText));
          btn.appendChild(top);

          btn.appendChild(el('div', 'session-sub', s.itemName + ' · ' + s.minutes + '分 · ' + callTypeLabel(s.callType)));
          btn.addEventListener('click', function () {
            state.selectedSessionId = s.id;
            forceRender();
          });
          list.appendChild(btn);
        })(view.sessions[i]);
      }
    }
    rail.appendChild(list);
    return rail;
  }

  function buildCenterPane(current) {
    var pane = el('section', 'center-pane');
    if (!current) {
      var empty = el('div', 'empty-center');
      empty.appendChild(el('div', 'empty-title', '汤崎 · 包房钟控'));
      empty.appendChild(el('div', 'empty-hint', '本房当前空闲，康美养生或钟房派钟后自动呈现。技师到房后可在此核对上钟、加钟、下钟并播报语音提醒。'));
      pane.appendChild(empty);
      return pane;
    }
    if (current.status !== 'serving') {
      buildWaitingPane(pane, current);
      return pane;
    }
    buildServingPane(pane, current);
    return pane;
  }

  function buildWaitingPane(pane, s) {
    pane.appendChild(el('div', 'session-meta', '钟单 ' + s.sessionNo + ' · ' + callTypeLabel(s.callType) + ' · 待到房核对上钟'));
    pane.appendChild(el('div', 'session-heading session-heading-gold', s.itemName + ' · ' + s.minutes + ' 分钟'));
    pane.appendChild(el('div', 'assign-line', '指派技师：' + s.techNo + ' 号 ' + s.techName));

    pane.appendChild(el('div', 'step-label', '① 刷工牌或输入技师工号'));
    var row1 = el('div', 'input-row');
    var inputBadge = doc.createElement('input');
    inputBadge.type = 'text';
    inputBadge.className = 'field-input';
    inputBadge.placeholder = '刷工牌或输入工号（如 ' + s.techNo + '）';
    inputBadge.value = state.startBadgeDraft;
    inputBadge.disabled = !!(state.verifiedTech || state.actionBusy);
    inputBadge.addEventListener('input', function () {
      state.startBadgeDraft = inputBadge.value;
    });
    inputBadge.addEventListener('keydown', function (ev) {
      if (ev.keyCode === 13) {
        ev.preventDefault();
        state.startBadgeDraft = inputBadge.value.replace(/^\s+|\s+$/g, '');
        verifyTechnicianForStart(s, state.startBadgeDraft);
      }
    });
    state.activeBadgeInputEl = inputBadge;
    row1.appendChild(inputBadge);

    if (state.verifiedTech) {
      row1.appendChild(el('span', 'verified-tech', '✓ ' + state.verifiedTech.techNo + '号 ' + state.verifiedTech.name));
      var btnRe = el('button', 'btn-secondary', '重刷');
      btnRe.type = 'button';
      btnRe.addEventListener('click', function () {
        state.verifiedTech = null;
        state.startBadgeDraft = '';
        state.startError = '';
        forceRender();
      });
      row1.appendChild(btnRe);
    } else {
      var btnId = el('button', 'btn-secondary', '认技师');
      btnId.type = 'button';
      btnId.disabled = state.actionBusy;
      btnId.addEventListener('click', function () {
        state.startBadgeDraft = inputBadge.value.replace(/^\s+|\s+$/g, '');
        verifyTechnicianForStart(s, state.startBadgeDraft);
      });
      row1.appendChild(btnId);
    }
    pane.appendChild(row1);

    pane.appendChild(el('div', 'step-label', '② 当面询问客人手牌号并填写（不自动带入，对不上不计时）'));
    var inputTag = doc.createElement('input');
    inputTag.type = 'text';
    inputTag.className = 'field-input full-width';
    inputTag.placeholder = '请输入客人手牌号';
    inputTag.value = state.startTagDraft;
    inputTag.disabled = !state.verifiedTech || state.actionBusy;
    inputTag.addEventListener('input', function () {
      state.startTagDraft = inputTag.value;
    });
    inputTag.addEventListener('keydown', function (ev) {
      if (ev.keyCode === 13 && state.verifiedTech) {
        ev.preventDefault();
        state.startTagDraft = inputTag.value.replace(/^\s+|\s+$/g, '');
        executeStart(s, state.verifiedTech, state.startTagDraft);
      }
    });
    state.activeTagInputEl = inputTag;
    pane.appendChild(inputTag);

    if (state.startError) {
      pane.appendChild(el('div', 'form-error', state.startError));
    }

    var btnStart = el('button', 'btn-primary start-submit-btn', state.actionBusy ? '正在核对上钟…' : '核对无误 · 上钟并播报');
    btnStart.type = 'button';
    btnStart.disabled = !state.verifiedTech || state.actionBusy;
    btnStart.addEventListener('click', function () {
      if (!state.verifiedTech) return;
      state.startTagDraft = inputTag.value.replace(/^\s+|\s+$/g, '');
      executeStart(s, state.verifiedTech, state.startTagDraft);
    });
    pane.appendChild(btnStart);
  }

  function buildServingPane(pane, s) {
    state.renderedSessionIdForLive = s.id;

    if (state.undoKind && state.undoSession && state.undoSession.id === s.id) {
      var undoBar = el('div', 'undo-bar');
      var undoText = el('div', 'undo-text', formatUndoBannerText());
      state.liveUndoTextEl = undoText;
      undoBar.appendChild(undoText);

      var btnUndo = el('button', 'btn-secondary undo-btn', '立即撤销');
      btnUndo.type = 'button';
      btnUndo.addEventListener('click', function () {
        var k = state.undoKind;
        clearUndoState();
        showNotice(k === 'extend' ? '已撤销加钟，未记账' : '已撤销下钟，继续计时', 'ok');
        forceRender();
      });
      undoBar.appendChild(btnUndo);
      pane.appendChild(undoBar);
    }

    pane.appendChild(el('div', 'session-meta', '钟单 ' + s.sessionNo + ' · ' + callTypeLabel(s.callType) + ' · 客人手牌 ' + s.tagHint + ' · 共 ' + s.clocks + ' 钟'));
    pane.appendChild(el('div', 'session-heading', s.techNo + ' 号 ' + s.techName + ' · ' + s.itemName));

    var stage = el('div', 'clock-stage');
    var num = el('div', 'countdown-num', '--:--');
    var sub = el('div', 'countdown-sub', '');
    state.liveCountdownEl = num;
    state.liveSubClockEl = sub;
    stage.appendChild(num);
    stage.appendChild(sub);
    pane.appendChild(stage);

    var pExt = loadPendingOp('extend');
    var busyLock = !!(state.undoKind || state.actionBusy);

    var actions = el('div', 'serving-actions');
    var btnExtend = el('button', 'btn-primary serving-btn serving-btn-first', '+ 加钟');
    btnExtend.type = 'button';
    btnExtend.disabled = busyLock || !!pExt || s.unitPrice <= 0;
    btnExtend.addEventListener('click', function () {
      openExtendModal(s);
    });
    actions.appendChild(btnExtend);

    var btnFinish = el('button', 'btn-secondary serving-btn', '下钟');
    btnFinish.type = 'button';
    btnFinish.disabled = busyLock;
    btnFinish.addEventListener('click', function () {
      openFinishModal(s);
    });
    actions.appendChild(btnFinish);

    pane.appendChild(actions);
  }

  function buildRightRail(view) {
    var rail = el('aside', 'right-rail');
    var pendingCall = findPendingCall(view.calls);
    var orderCalls = collectOrderCalls(view.calls);
    var latestCall = pendingCall || (orderCalls.length > 0 ? orderCalls[0] : null);

    var btnCall = el('button', 'call-btn' + (pendingCall ? ' call-btn-active' : ''), pendingCall ? '正在呼叫康美…' : state.callButtonLabel);
    btnCall.type = 'button';
    btnCall.disabled = !!pendingCall || state.actionBusy;
    btnCall.addEventListener('click', function () {
      executeQuickCall();
    });
    rail.appendChild(btnCall);

    var cardCls = 'call-card';
    if (pendingCall) cardCls += ' call-card-active';
    else if (latestCall) cardCls += ' call-card-done';
    var card = el('div', cardCls);

    var head = el('div', 'call-card-head');
    head.appendChild(el('div', 'call-card-title', '康美服务呼叫状态'));
    if (orderCalls.length > 0) {
      head.appendChild(el('span', 'call-count-badge', (view.orderActive ? '本单 ' : '已呼 ') + orderCalls.length + ' 次'));
    }
    card.appendChild(head);

    if (latestCall) {
      var isPending = latestCall.status === 'pending';
      var bodyCls = 'call-card-body ' + (isPending ? 'call-card-body-active' : 'call-card-body-done');
      card.appendChild(el('div', bodyCls, '● ' + callStatusLabel(latestCall) + ' · ' + formatStoreTime(latestCall.createdAtMs, false) + ' 已推送康美弹窗'));
      if (isPending) {
        var btnCancel = el('button', 'btn-secondary cancel-call-btn', '取消呼叫');
        btnCancel.type = 'button';
        btnCancel.disabled = state.actionBusy;
        btnCancel.addEventListener('click', function () {
          executeCancelCall(latestCall.id);
        });
        card.appendChild(btnCancel);
      } else {
        card.appendChild(el('div', 'call-done-pill', '完成'));
      }

      if (orderCalls.length > 1) {
        var histList = el('div', 'call-history-list');
        var hi;
        for (hi = 0; hi < orderCalls.length; hi++) {
          var hItem = orderCalls[hi];
          if (hItem.id === latestCall.id) continue;
          var seq = orderCalls.length - hi;
          var row = el('div', 'call-history-item');
          var metaText = '第' + seq + '次 · ' + formatStoreTime(hItem.createdAtMs, false);
          if (hItem.ackedByName) metaText += ' · ' + hItem.ackedByName;
          row.appendChild(el('span', 'call-history-meta', metaText));
          row.appendChild(el('span', 'call-history-tag', hItem.status === 'pending' ? '呼叫中' : '完成'));
          histList.appendChild(row);
        }
        card.appendChild(histList);
      }
    } else {
      card.appendChild(el('div', 'call-card-body', '点击上方按钮，0.5 秒内弹窗并响铃通知康美与前台。'));
    }
    rail.appendChild(card);

    var verParts = ['云端热页'];
    if (state.cloudVersion) verParts.push('v' + state.cloudVersion);
    if (state.configVersion) verParts.push(state.configVersion);
    rail.appendChild(el('div', 'sync-footer', verParts.join(' · ') + '\n60秒空闲自动静默同步'));

    return rail;
  }

  // ─────────────────── 每秒实时时钟与倒计时更新 ───────────────────

  function updateLiveClocks() {
    var nowMs = serverNowMs();
    if (elServerClock) {
      elServerClock.textContent = formatStoreTime(nowMs, true);
    }
    if (state.livePairCountdownEl && state.deviceState && state.deviceState.state === 'pending') {
      var minsLeft = pairCodeMinutesLeft(state.deviceState.expiresAtMs, nowMs);
      state.livePairCountdownEl.textContent = '绑好后自动进入 · 约 ' + minsLeft + ' 分钟后自动换新码 · ' + currentOrigin();
    }
    if (!state.liveCountdownEl || !state.view) return;

    var target = null;
    var i;
    for (i = 0; i < state.view.sessions.length; i++) {
      if (state.view.sessions[i].id === state.renderedSessionIdForLive) {
        target = state.view.sessions[i];
        break;
      }
    }
    if (!target || target.status !== 'serving' || target.plannedEndMs <= 0) return;

    var isPaused = target.pausedAtMs > 0;
    var baseNow = isPaused && state.view.serverTimeMs > 0 ? state.view.serverTimeMs : nowMs;
    var remainMs = target.plannedEndMs - baseNow;
    state.liveCountdownEl.textContent = formatCountdown(remainMs);
    if (remainMs < 0) {
      state.liveCountdownEl.className = 'countdown-num countdown-over';
    } else if (isPaused || remainMs <= state.remindMinutes * 60000) {
      state.liveCountdownEl.className = 'countdown-num countdown-warn';
    } else {
      state.liveCountdownEl.className = 'countdown-num';
    }

    if (state.liveSubClockEl) {
      var line = isPaused
        ? '已暂停（暂停时长不计提成）'
        : (remainMs < 0 ? '已到下钟时间' : '预计 ' + formatStoreTime(target.plannedEndMs, false) + ' 下钟');
      line += ' · 共 ' + target.minutes + ' 分钟';
      if (target.pausedSeconds > 0) {
        line += ' · 已停 ' + Math.round(target.pausedSeconds / 60) + ' 分';
      }
      state.liveSubClockEl.textContent = line;
    }
  }

  // ─────────────────── 弹窗（加钟 / 下钟）与 5 秒撤销倒计时 ───────────────────

  function closeModal() {
    state.modalKind = '';
    state.modalSession = null;
    state.modalPickedIdx = 0;
    state.modalError = null;
    elModalBackdrop.className = 'modal-backdrop hidden';
  }

  function openActionErrorModal(title, message, primaryLabel, primaryAction) {
    state.modalKind = 'action_error';
    state.modalSession = null;
    state.modalError = {
      title: title || '操作未成功',
      message: message || '请核对状态后重试',
      primaryLabel: primaryLabel || '',
      primaryAction: primaryAction || null
    };
    renderModal();
  }

  function openExtendModal(s) {
    if (!s.extendOptions || s.extendOptions.length === 0) {
      openActionErrorModal('无法加钟', '当前钟单无法加钟，请联系钟房处理。', '', null);
      return;
    }
    state.modalKind = 'extend';
    state.modalSession = s;
    state.modalPickedIdx = 0;
    renderModal();
  }

  function openFinishModal(s) {
    state.modalKind = 'finish';
    state.modalSession = s;
    renderModal();
  }

  function renderModal() {
    if (!state.modalKind || (state.modalKind !== 'action_error' && !state.modalSession) || (state.modalKind === 'action_error' && !state.modalError)) {
      closeModal();
      return;
    }
    var s = state.modalSession;
    clearNode(elModalBody);
    clearNode(elModalActions);
    elModalTitle.className = 'modal-title';

    if (state.modalKind === 'action_error') {
      var err = state.modalError;
      elModalTitle.className = 'modal-title modal-title-err';
      elModalTitle.textContent = err.title;
      elModalBody.appendChild(el('div', '', err.message));

      if (err.primaryLabel && typeof err.primaryAction === 'function') {
        var btnAct = el('button', 'btn-primary', err.primaryLabel);
        btnAct.type = 'button';
        btnAct.addEventListener('click', function () {
          var fn = err.primaryAction;
          closeModal();
          fn();
        });
        elModalActions.appendChild(btnAct);
      }

      var btnKnown = el('button', err.primaryLabel ? 'btn-secondary' : 'btn-primary', '我知道了');
      btnKnown.type = 'button';
      btnKnown.addEventListener('click', closeModal);
      elModalActions.appendChild(btnKnown);

      elModalBackdrop.className = 'modal-backdrop';
      return;
    }

    if (state.modalKind === 'extend') {
      elModalTitle.textContent = '确认加钟 · ' + s.techNo + '号 ' + s.itemName;
      var i;
      for (i = 0; i < s.extendOptions.length; i++) {
        (function (idx, opt) {
          var optBtn = el('button', 'modal-option' + (idx === state.modalPickedIdx ? ' modal-option-selected' : ''));
          optBtn.type = 'button';
          optBtn.appendChild(el('span', '', extendModeLabel(opt.mode) + ' · +' + opt.minutes + ' 分钟'));
          optBtn.appendChild(el('span', '', formatYuan(opt.unitPrice)));
          optBtn.addEventListener('click', function () {
            state.modalPickedIdx = idx;
            renderModal();
          });
          elModalBody.appendChild(optBtn);
        })(i, s.extendOptions[i]);
      }
      elModalBody.appendChild(el('div', 'modal-note', '挂账到客人手牌 ' + s.tagHint + '，同一技师继续服务。确认后 5 秒内可撤销，撤销不记账。'));

      var btnCancelExt = el('button', 'btn-secondary', '取消');
      btnCancelExt.type = 'button';
      btnCancelExt.addEventListener('click', closeModal);
      elModalActions.appendChild(btnCancelExt);

      var btnOkExt = el('button', 'btn-primary', '确认加钟（5秒内可撤销）');
      btnOkExt.type = 'button';
      btnOkExt.addEventListener('click', function () {
        var picked = s.extendOptions[state.modalPickedIdx] || s.extendOptions[0];
        closeModal();
        startUndoCountdown('extend', s, picked);
      });
      elModalActions.appendChild(btnOkExt);
    } else if (state.modalKind === 'finish') {
      elModalTitle.textContent = '确认下钟';
      var nowMs = serverNowMs();
      var servedMin = s.startedAtMs > 0 ? Math.max(0, Math.round((nowMs - s.startedAtMs - s.pausedSeconds * 1000) / 60000)) : 0;
      elModalBody.appendChild(el('div', '', s.techNo + ' 号 ' + s.techName + ' · ' + s.itemName));
      elModalBody.appendChild(el('div', 'modal-note', '已上钟约 ' + servedMin + ' 分钟（共 ' + s.minutes + ' 分钟）。确认后 5 秒内可撤销，下钟后立即同步钟房与技师业绩。'));

      var btnNotYet = el('button', 'btn-secondary', '还没做完');
      btnNotYet.type = 'button';
      btnNotYet.addEventListener('click', closeModal);
      elModalActions.appendChild(btnNotYet);

      var btnOkFin = el('button', 'btn-primary', '确认下钟（5秒内可撤销）');
      btnOkFin.type = 'button';
      btnOkFin.addEventListener('click', function () {
        closeModal();
        startUndoCountdown('finish', s, null);
      });
      elModalActions.appendChild(btnOkFin);
    }

    elModalBackdrop.className = 'modal-backdrop';
  }

  function formatUndoBannerText() {
    if (state.undoKind === 'extend' && state.undoExtendOpt && state.undoSession) {
      return state.undoSecondsLeft + ' 秒后提交' + extendModeLabel(state.undoExtendOpt.mode) + '（+' + state.undoExtendOpt.minutes + '分 ' + formatYuan(state.undoExtendOpt.unitPrice) + '）';
    }
    if (state.undoKind === 'finish' && state.undoSession) {
      return state.undoSecondsLeft + ' 秒后下钟：' + state.undoSession.techNo + '号 ' + state.undoSession.techName + ' · ' + state.undoSession.itemName;
    }
    return '';
  }

  function clearUndoState() {
    if (state.undoTimerId) {
      win.clearTimeout(state.undoTimerId);
      state.undoTimerId = null;
    }
    state.undoKind = '';
    state.undoSession = null;
    state.undoExtendOpt = null;
    state.undoSecondsLeft = 0;
    syncNativeBusyFlag();
  }

  function startUndoCountdown(kind, s, opt) {
    clearUndoState();
    state.undoKind = kind;
    state.undoSession = s;
    state.undoExtendOpt = opt;
    state.undoSecondsLeft = 5;
    syncNativeBusyFlag();
    forceRender();
    scheduleUndoTick();
  }

  function scheduleUndoTick() {
    state.undoTimerId = win.setTimeout(function () {
      if (!state.undoKind || !state.undoSession) return;
      state.undoSecondsLeft -= 1;
      if (state.undoSecondsLeft <= 0) {
        var k = state.undoKind;
        var s = state.undoSession;
        var opt = state.undoExtendOpt;
        clearUndoState();
        if (k === 'extend' && opt) {
          executeExtend(s, opt);
        } else if (k === 'finish') {
          executeFinish(s);
        }
        return;
      }
      if (state.liveUndoTextEl) {
        state.liveUndoTextEl.textContent = formatUndoBannerText();
      } else {
        forceRender();
      }
      scheduleUndoTick();
    }, 1000);
  }

  // ─────────────────── 云端业务写操作（带结果待确认防重） ───────────────────

  function verifyTechnicianForStart(s, rawInput) {
    var clean = rawInput ? ('' + rawInput).replace(/^\s+|\s+$/g, '') : '';
    if (!clean) {
      state.startError = '请刷工牌或输入技师工号';
      forceRender();
      return;
    }
    state.actionBusy = true;
    state.startError = '';
    forceRender();

    var uid = normalizeCardUidIfMatch(clean);
    function handleTechResult(res) {
      state.actionBusy = false;
      if (isOkRes(res)) {
        var t = { id: res.json.id || 0, techNo: res.json.techNo || '', name: res.json.name || '' };
        if (t.id !== s.technicianId) {
          state.startError = '刷到/输入的是 ' + t.techNo + ' 号 ' + t.name + '，本单派给 ' + s.techNo + ' 号 ' + s.techName + '。换技师请找钟房改派';
        } else {
          state.verifiedTech = t;
          state.startError = '';
        }
      } else {
        var lookupMsg = displayResError(res, '未找到该工牌或工号对应的技师');
        state.startError = lookupMsg;
        if (isUncertainRes(res)) {
          openActionErrorModal('认技师未成功', lookupMsg + '。请稍后重新刷工牌或点「认技师」。', '', null);
        }
      }
      forceRender();
    }

    if (uid) {
      apiRequest('GET', '/api/room-terminal/technician?uid=' + encodeURIComponent(uid), null, function (byUid) {
        if (isOkRes(byUid) || byUid.status !== 404) {
          handleTechResult(byUid);
          return;
        }
        apiRequest('GET', '/api/room-terminal/technician?code=' + encodeURIComponent(clean), null, handleTechResult);
      });
    } else {
      apiRequest('GET', '/api/room-terminal/technician?code=' + encodeURIComponent(clean), null, handleTechResult);
    }
  }

  function executeStart(s, tech, rawTag) {
    var cleanTag = normalizeTagCode(rawTag);
    if (!cleanTag) {
      state.startError = '请填写客人手牌号';
      forceRender();
      return;
    }
    state.actionBusy = true;
    state.startError = '';
    forceRender();

    var body = JSON.stringify({ technicianId: tech.id, tagCode: cleanTag });
    apiRequest('POST', '/api/room-terminal/sessions/' + s.id + '/start', body, function (res) {
      state.actionBusy = false;
      if (isOkRes(res)) {
        state.view = parseTerminalView(res.json);
        clearSyncErrorState();
        state.verifiedTech = null;
        state.startBadgeDraft = '';
        state.startTagDraft = '';
        state.startError = '';
        callNative('announceStart', tech.techNo, s.itemName, s.minutes);
        callNative('onTerminalMutated');
        showNotice(tech.techNo + ' 号已上钟：' + s.itemName + ' ' + s.minutes + ' 分钟', 'ok');
      } else {
        var startUncertain = isUncertainRes(res);
        var startFailMsg = startUncertain
          ? '上钟未收到门店系统回包，可能已经开始计时。请先点「立即刷新核对」确认，再决定是否重新上钟。'
          : displayResError(res, '上钟核对失败');
        state.startError = startFailMsg;
        openActionErrorModal(
          startUncertain ? '上钟结果未确认' : '上钟未成功',
          startFailMsg,
          startUncertain ? '立即刷新核对' : '',
          startUncertain ? function () { syncTerminal(); } : null
        );
      }
      forceRender();
    });
  }

  function executeExtend(s, opt) {
    if (loadPendingOp('extend')) {
      var prevExt = loadPendingOp('extend');
      openActionErrorModal(
        '上一笔加钟结果待确认',
        '上一笔加钟尚未确认是否生效，请先原样重新提交核对（不会重复记账）。',
        prevExt ? '原样重新提交核对' : '',
        prevExt ? function () { submitPendingOp(prevExt, null); } : null
      );
      forceRender();
      return;
    }
    var summary = s.techNo + '号 ' + extendModeLabel(opt.mode) + ' +' + opt.minutes + '分 ' + formatYuan(opt.unitPrice);
    var key = generateUuidV4();
    var bodyObj = { clientKey: key, expectedTotal: opt.unitPrice };
    if (opt.mode) bodyObj.extendMode = opt.mode;
    var op = saveAndVerifyPendingOp('extend', key, '/api/room-terminal/sessions/' + s.id + '/extend', bodyObj, summary);
    if (!op) {
      openActionErrorModal('加钟未发出', '本机无法保存加钟操作编号，这一次没有发出请求，请检查存储后重试。', '', null);
      forceRender();
      return;
    }
    submitPendingOp(op, function () {
      callNative('announceExtend', opt.mode, s.techNo, s.itemName, opt.minutes);
    });
  }

  function executeFinish(s) {
    state.actionBusy = true;
    forceRender();
    apiRequest('POST', '/api/room-terminal/sessions/' + s.id + '/finish', '{}', function (res) {
      state.actionBusy = false;
      if (isOkRes(res)) {
        state.view = parseTerminalView(res.json);
        clearSyncErrorState();
        callNative('announceFinish', s.techNo, s.itemName);
        callNative('onTerminalMutated');
        showNotice(s.techNo + ' 号已下钟，钟房与业绩已同步', 'ok');
      } else {
        var finUncertain = isUncertainRes(res);
        var finMsg = finUncertain
          ? '下钟未收到门店系统回包，可能已经下钟。请先点「立即刷新核对」；若还在计时再点一次下钟（不会重复下钟）。'
          : displayResError(res, '下钟失败');
        openActionErrorModal(
          finUncertain ? '下钟结果未确认' : '下钟未成功',
          finMsg,
          finUncertain ? '立即刷新核对' : '',
          finUncertain ? function () { syncTerminal(); } : null
        );
      }
      forceRender();
    });
  }

  function executeQuickCall() {
    var existing = loadPendingOp('call');
    var op = existing;
    if (!op) {
      var key = generateUuidV4();
      op = saveAndVerifyPendingOp('call', key, '/api/room-terminal/calls', { clientKey: key, target: 'service', note: '' }, '一键呼叫服务');
    }
    if (!op) {
      openActionErrorModal('呼叫未发出', '本机无法保存呼叫编号，这一次没有发起呼叫，请稍后重试。', '', null);
      return;
    }
    submitPendingOp(op, null);
  }

  function executeCancelCall(callId) {
    state.actionBusy = true;
    forceRender();
    apiRequest('POST', '/api/room-terminal/calls/' + callId + '/cancel', '{}', function (res) {
      state.actionBusy = false;
      if (isOkRes(res)) {
        state.view = parseTerminalView(res.json);
        clearSyncErrorState();
        callNative('onTerminalMutated');
        showNotice('已取消呼叫', 'ok');
      } else if (res.status === 409 && res.errorCode === 'CALL_CLOSED') {
        syncTerminal();
        showNotice(displayResError(res, '康美已响应，无需取消'), 'info');
      } else {
        openActionErrorModal('取消呼叫未成功', displayResError(res, '取消呼叫失败，请稍后重试。'), '', null);
      }
      forceRender();
    });
  }

  function submitPendingOp(op, onSuccessExtra) {
    state.actionBusy = true;
    forceRender();
    apiRequest('POST', op.path, op.bodyJson, function (res) {
      state.actionBusy = false;
      var callAlreadyOpen = op.kind === 'call' && res.status === 409 && res.errorCode === 'CALL_OPEN';
      if (isOkRes(res) || callAlreadyOpen) {
        clearPendingOpIfMatch(op.kind, op.key);
        if (isOkRes(res)) {
          state.view = parseTerminalView(res.json);
          clearSyncErrorState();
        } else {
          syncTerminal();
        }
        callNative('onTerminalMutated');
        if (onSuccessExtra) onSuccessExtra();
        showNotice(callAlreadyOpen ? '已呼叫服务（进行中）' : '已生效：' + op.summary, 'ok');
      } else if (!isUncertainRes(res)) {
        var authIssue = res.status === 401 || res.status === 403 || (res.status === 409 && res.errorCode === 'TERMINAL_NOT_BOUND');
        if (!authIssue) {
          clearPendingOpIfMatch(op.kind, op.key);
        } else {
          syncTerminal();
        }
        openActionErrorModal(
          op.kind === 'extend' ? '加钟未成功' : '呼叫服务未成功',
          displayResError(res, '操作被门店系统拒绝'),
          '',
          null
        );
      } else {
        openActionErrorModal(
          op.kind === 'extend' ? '加钟结果未确认' : '呼叫结果未确认',
          '「' + op.summary + '」未收到门店系统回包，可能已经生效。已保留在上方「结果待确认」，请点「原样重新提交核对」（同一编号绝不重复记账）。',
          '原样重新提交核对',
          function () { submitPendingOp(op, onSuccessExtra); }
        );
      }
      forceRender();
    });
  }

  // ─────────────────── 原生外壳桥接钩子（60秒静默热刷 / USB 读卡 / 配置下发） ───────────────────

  function applyConfigFromJson(cfgJson) {
    if (!cfgJson) return;
    try {
      var cfg = typeof cfgJson === 'string' ? JSON.parse(cfgJson) : cfgJson;
      if (!cfg) return;
      if (cfg.callButtonLabel) state.callButtonLabel = '' + cfg.callButtonLabel;
      if (cfg.remindMinutes >= 1 && cfg.remindMinutes <= 30) state.remindMinutes = cfg.remindMinutes;
      if (cfg.cloudVersion) state.cloudVersion = '' + cfg.cloudVersion;
      if (cfg.configVersion) state.configVersion = '' + cfg.configVersion;
      renderIfChanged();
    } catch (e) {
      // 忽略无效 JSON
    }
  }

  /** 供原生外壳 60 秒静默热更新前调用：有弹窗/撤销倒计时/写操作/待确认/输入中时返回 true 延后刷新 */
  win.__tangqiPanelBusy = function () {
    if (state.modalKind || state.undoKind || state.actionBusy || firstPendingOp() || state.verifiedTech) {
      return true;
    }
    if (state.startBadgeDraft || state.startTagDraft) {
      return true;
    }
    var active = doc.activeElement;
    if (active && active.tagName && active.tagName.toUpperCase() === 'INPUT') {
      return true;
    }
    return false;
  };

  /** 供原生 USB 读卡器将刷到的卡号路由至待上钟工号或手牌输入框 */
  win.__onNativeCardScanned = function (uid) {
    if (!uid) return;
    if (state.view && state.view.bound) {
      var cur = pickCurrentSession(state.view.sessions);
      if (cur && cur.status !== 'serving' && !state.verifiedTech && !state.actionBusy) {
        state.startBadgeDraft = uid;
        if (state.activeBadgeInputEl) state.activeBadgeInputEl.value = uid;
        verifyTechnicianForStart(cur, uid);
        return;
      }
      if (state.activeTagInputEl && !state.activeTagInputEl.disabled) {
        state.startTagDraft = uid;
        state.activeTagInputEl.value = uid;
        return;
      }
    }
    showNotice('已读取刷卡：' + uid, 'info');
  };

  win.__tangqiApplyConfig = function (cfgJson) {
    applyConfigFromJson(cfgJson);
  };

  // ─────────────────── 事件绑定与定时主循环 ───────────────────

  elBtnRefresh.addEventListener('click', function () {
    showNotice('正在同步康美与钟房最新状态…', 'info');
    syncTerminal();
    syncPingVersion();
  });

  elBtnBack.addEventListener('click', function () {
    if (hasNative()) {
      callNative('returnToXiaowei');
    } else {
      showNotice('当前在浏览器预览模式（实机将退回小为桌面，后台语音照常守护）', 'info');
    }
  });

  elBtnPendingRetry.addEventListener('click', function () {
    var op = firstPendingOp();
    if (op && !state.actionBusy) {
      submitPendingOp(op, null);
    }
  });

  elModalBackdrop.addEventListener('click', function (ev) {
    if (ev.target === elModalBackdrop && state.modalKind !== 'action_error') {
      closeModal();
    }
  });

  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', function () {
      if (!doc.hidden) {
        syncTerminal();
        syncPingVersion();
      }
    });
  }
  if (typeof win.addEventListener === 'function') {
    win.addEventListener('online', function () {
      syncTerminal();
      syncPingVersion();
    });
  }

  // 初始化读取原生外壳配置并启动 1s 时钟 + 4s/5s 业务同步 + 60s 版本同步
  applyConfigFromJson(callNative('getPanelConfigJson'));
  syncNativeBusyFlag();
  syncTerminal();
  syncPingVersion();

  win.setInterval(function () {
    updateLiveClocks();
    updateTopBar();
    if (doc.hidden) return;
    if (win.navigator && win.navigator.onLine === false) return;
    var now = monoNowMs();
    var isBound = !!(state.view && state.view.bound);
    var pollInterval = isBound ? POLL_BOUND_MS : POLL_PAIRING_MS;
    if (now - state.lastPollAtMs >= pollInterval) {
      syncTerminal();
    }
    if (now - state.lastPingAtMs >= PING_POLL_MS) {
      syncPingVersion();
    }
  }, 1000);
})(window, document);
