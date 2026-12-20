/*
 * Yuzu Room Terminal GeckoView Built-in WebExtension Content Script (v2.1.0)
 * - 无内联 <script>，100% 兼容服务端 Content-Security-Policy；
 * - 负责接收原生 USB HID 刷卡 UID 并驱动云端 RoomTerminalPage.tsx（React 19 受控输入框 #rt-badge / #rt-tag）；
 * - 负责监测云端 React 应用（#root）是否真实挂载，协助原生层识别 HTTP 502/503 网关错误页并触发 5 秒自动重连；
 * - 负责注入 1920×1080 大屏增强样式；
 * - 负责响应原生空闲巡检（避让操作弹窗与 5 秒撤销倒计时），确保云端自动热同步不打断技师操作；
 * - v2.1.0 新增：响应「一键呼叫服务」独立入口（com.yuzu.roomcall → QuickCallOverlayActivity）的 quick_call 指令，
 *   以当前同源登录态与房间绑定 Cookie 直接调用 POST /api/room-terminal/calls 通知康美部，不进入包房终端页。
 */
(function () {
  'use strict';

  if (window.__yuzuGeckoBridgeInit) {
    return;
  }
  window.__yuzuGeckoBridgeInit = true;

  var nativePort = null;
  var ttsEnabled = false;
  var mountReported = false;

  function applyFhdStyle(enable) {
    var existing = document.getElementById('yuzu-fhd-1080p-style');
    if (!enable) {
      document.documentElement.classList.remove('yuzu-panel-1080p');
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
      return;
    }
    document.documentElement.classList.add('yuzu-panel-1080p');
    if (!existing) {
      var st = document.createElement('style');
      st.id = 'yuzu-fhd-1080p-style';
      st.textContent =
        'html.yuzu-panel-1080p [data-testid="room-terminal"] header{height:60px!important;padding-left:24px!important;padding-right:24px!important;}' +
        'html.yuzu-panel-1080p [data-testid="room-terminal"]>div.grid{grid-template-columns:288px minmax(0,1fr) 308px!important;}' +
        'html.yuzu-panel-1080p [data-testid="rt-countdown"]{font-size:104px!important;}' +
        'html.yuzu-panel-1080p [data-testid="rt-extend"],html.yuzu-panel-1080p [data-testid="rt-finish"],html.yuzu-panel-1080p [data-testid="rt-pause"],html.yuzu-panel-1080p [data-testid="rt-resume"],html.yuzu-panel-1080p [data-testid="rt-more"]{height:74px!important;font-size:18px!important;}' +
        'html.yuzu-panel-1080p [data-testid="rt-start"]{max-width:640px!important;}' +
        'html.yuzu-panel-1080p [data-testid="rt-badge"],html.yuzu-panel-1080p [data-testid="rt-tag"]{height:50px!important;font-size:16px!important;}' +
        'html.yuzu-panel-1080p [data-testid="rt-start-go"]{height:60px!important;font-size:17px!important;}';
      (document.head || document.documentElement).appendChild(st);
    }
  }

  function setReactInput(el, val) {
    try {
      var target = el.wrappedJSObject || el;
      var pageWin = window.wrappedJSObject || window;
      var proto = pageWin.HTMLInputElement && pageWin.HTMLInputElement.prototype;
      var desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) {
        desc.set.call(target, val);
      } else {
        el.value = val;
      }
    } catch (_e) {
      el.value = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function receiveUsbCard(uid, devName) {
    try {
      var pageWin = window.wrappedJSObject;
      if (pageWin && typeof pageWin.onYuzuUsbCardRead === 'function') {
        var detail = typeof cloneInto === 'function'
          ? cloneInto({ deviceName: devName || '', source: 'android-usb-hid' }, pageWin)
          : { deviceName: devName || '', source: 'android-usb-hid' };
        pageWin.onYuzuUsbCardRead(uid, detail);
        return;
      }
    } catch (_e) {
      // 回退至 DOM 自动填表
    }

    var badge = document.getElementById('rt-badge');
    if (badge && !badge.disabled) {
      badge.focus();
      setReactInput(badge, uid);
      setTimeout(function () {
        var go = document.querySelector('[data-testid="rt-badge-go"]');
        if (go && !go.disabled) {
          go.click();
        }
      }, 45);
      return;
    }

    var tag = document.getElementById('rt-tag');
    if (tag && !tag.disabled) {
      tag.focus();
      setReactInput(tag, uid);
      return;
    }

    var act = document.activeElement;
    if (act && act.tagName === 'INPUT' && !act.disabled && !act.readOnly) {
      setReactInput(act, uid);
      act.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true
      }));
    }
  }

  function installTtsBridge() {
    if (!ttsEnabled) {
      return;
    }
    try {
      var pageWin = window.wrappedJSObject;
      if (!pageWin || pageWin.__yuzuNativeTtsPatched) {
        return;
      }
      var origSynth = pageWin.speechSynthesis;
      if (!origSynth || typeof exportFunction !== 'function') {
        return;
      }
      var origSpeak = origSynth.speak ? origSynth.speak.bind(origSynth) : null;
      var wrappedSpeak = exportFunction(function (utterance) {
        var txt = utterance && typeof utterance.text === 'string' ? utterance.text : String(utterance || '');
        if (txt && ttsEnabled && nativePort) {
          try {
            nativePort.postMessage({ type: 'tts_speak', text: txt });
            try {
              if (utterance && typeof utterance.onstart === 'function') utterance.onstart();
            } catch (_e1) {}
            setTimeout(function () {
              try {
                if (utterance && typeof utterance.onend === 'function') utterance.onend();
              } catch (_e2) {}
            }, 400);
            return;
          } catch (_e3) {}
        }
        if (origSpeak) {
          origSpeak(utterance);
        }
      }, pageWin);
      Object.defineProperty(origSynth, 'speak', { value: wrappedSpeak, configurable: true });
      pageWin.__yuzuNativeTtsPatched = true;
    } catch (_e) {
      // 回退浏览器默认语音
    }
  }

  function getMountSnapshot() {
    var root = document.getElementById('root');
    var hasRoot = !!root;
    var mounted = !!(root && root.children && root.children.length > 0 && root.innerHTML.trim().length > 0);
    return {
      hasRoot: hasRoot,
      mounted: mounted,
      title: String(document.title || '').slice(0, 80)
    };
  }

  function sendMountStatus(force) {
    if (!nativePort) {
      return;
    }
    var snap = getMountSnapshot();
    if (!force && snap.mounted && mountReported) {
      return;
    }
    if (snap.mounted) {
      mountReported = true;
    }
    try {
      nativePort.postMessage({
        type: 'mount_status',
        hasRoot: snap.hasRoot,
        mounted: snap.mounted,
        title: snap.title,
        href: window.location.href
      });
    } catch (_e) {}
  }

  function observeRootMount() {
    var root = document.getElementById('root');
    if (!root) {
      // 缺少 #root（例如网关 502/503 错误页）：立即上报未挂载，由原生层校验 HTTP 状态并启动 5 秒重连
      sendMountStatus(true);
      return;
    }
    if (getMountSnapshot().mounted) {
      sendMountStatus(true);
      return;
    }
    try {
      var observer = new MutationObserver(function () {
        if (getMountSnapshot().mounted) {
          observer.disconnect();
          sendMountStatus(true);
        }
      });
      observer.observe(root, { childList: true, subtree: true });
      setTimeout(function () {
        observer.disconnect();
        sendMountStatus(true);
      }, 5000);
    } catch (_e) {
      setTimeout(function () {
        sendMountStatus(true);
      }, 1500);
    }
  }

  function isUserBusy() {
    if (document.querySelector('[role="dialog"]')) {
      return true;
    }
    if (document.querySelector('[data-testid="rt-undo"]')) {
      return true;
    }
    if (document.querySelector('[data-gm-busy="1"]')) {
      return true;
    }
    var badge = document.getElementById('rt-badge');
    if (badge && !badge.disabled && badge.value && badge.value.trim().length > 0) {
      return true;
    }
    var tag = document.getElementById('rt-tag');
    if (tag && !tag.disabled && tag.value && tag.value.trim().length > 0) {
      return true;
    }
    return false;
  }

  function postQuickCallResult(payload) {
    if (!nativePort) {
      return;
    }
    try {
      nativePort.postMessage({
        type: 'quick_call_result',
        requestId: payload.requestId || 0,
        ok: !!payload.ok,
        alreadyOpen: !!payload.alreadyOpen,
        status: payload.status || 0,
        code: String(payload.code || ''),
        message: String(payload.message || '')
      });
    } catch (_e) {}
  }

  function performQuickCall(requestId, clientKey, target, note) {
    var reqKey = String(clientKey || '').trim();
    var reqTarget = target ? String(target) : 'service';
    if (!reqKey || reqTarget !== 'service') {
      postQuickCallResult({
        requestId: requestId,
        ok: false,
        alreadyOpen: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: '缺少有效的呼叫操作编号'
      });
      return;
    }
    var reqUrl = window.location.origin + '/api/room-terminal/calls';
    var reqBody = JSON.stringify({
      clientKey: reqKey,
      target: reqTarget,
      note: String(note || '')
    });
    // 优先使用 Firefox content script 的 content.fetch：严格继承页面同源上下文，确保附带 SameSite=Strict HttpOnly Cookie 与同源 Origin
    var pageFetch =
      typeof content !== 'undefined' && content && typeof content.fetch === 'function'
        ? content.fetch.bind(content)
        : window.fetch.bind(window);
    try {
      pageFetch(reqUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: reqBody
      })
        .then(function (res) {
          return res.text().then(function (txt) {
            var data = null;
            try {
              data = txt ? JSON.parse(txt) : null;
            } catch (_e) {}
            var errObj = data && data.error ? data.error : null;
            var errCode = errObj && errObj.code ? String(errObj.code) : '';
            var errMsg = errObj && errObj.message ? String(errObj.message) : '';
            var alreadyOpen = res.status === 409 && errCode === 'CALL_OPEN';
            var validSuccess = !!(res.ok && data && typeof data === 'object' && !Array.isArray(data) && !errObj && typeof data.serverTime === 'string');
            if (res.ok && !validSuccess) {
              postQuickCallResult({
                requestId: requestId,
                ok: false,
                alreadyOpen: false,
                status: 0,
                code: 'INVALID_RESPONSE',
                message: '门店系统返回异常，结果待确认'
              });
              return;
            }
            postQuickCallResult({
              requestId: requestId,
              ok: validSuccess || alreadyOpen,
              alreadyOpen: alreadyOpen,
              status: res.status,
              code: errCode,
              message: errMsg
            });
          });
        })
        .catch(function (err) {
          postQuickCallResult({
            requestId: requestId,
            ok: false,
            alreadyOpen: false,
            status: 0,
            code: 'NETWORK_ERROR',
            message: err && err.message ? String(err.message) : '网络连接失败'
          });
        });
    } catch (err) {
      postQuickCallResult({
        requestId: requestId,
        ok: false,
        alreadyOpen: false,
        status: 0,
        code: 'FETCH_EXCEPTION',
        message: err && err.message ? String(err.message) : '发起呼叫失败'
      });
    }
  }

  function connectNative() {
    try {
      nativePort = browser.runtime.connectNative('yuzuShell');
      nativePort.onMessage.addListener(function (msg) {
        if (!msg || typeof msg !== 'object') {
          return;
        }
        if (msg.type === 'config') {
          ttsEnabled = !!msg.ttsReady;
          applyFhdStyle(!!msg.enhanceFhd);
          if (ttsEnabled) {
            installTtsBridge();
          }
        } else if (msg.type === 'usb_card' && msg.uid) {
          receiveUsbCard(String(msg.uid), String(msg.deviceName || ''));
        } else if (msg.type === 'usb_status') {
          try {
            var pageWin = window.wrappedJSObject;
            if (pageWin && typeof pageWin.onYuzuUsbStatus === 'function') {
              var st = typeof cloneInto === 'function'
                ? cloneInto({ connected: !!msg.connected, deviceName: String(msg.deviceName || '') }, pageWin)
                : { connected: !!msg.connected, deviceName: String(msg.deviceName || '') };
              pageWin.onYuzuUsbStatus(st);
            }
          } catch (_e) {}
        } else if (msg.type === 'check_idle') {
          try {
            nativePort.postMessage({
              type: 'idle_status',
              busy: isUserBusy(),
              requestId: msg.requestId || 0
            });
          } catch (_e) {}
        } else if (msg.type === 'check_mount') {
          sendMountStatus(true);
        } else if (msg.type === 'quick_call') {
          performQuickCall(msg.requestId || 0, msg.clientKey || '', msg.target || 'service', msg.note || '');
        }
      });
      nativePort.onDisconnect.addListener(function () {
        nativePort = null;
      });
      var snap = getMountSnapshot();
      nativePort.postMessage({
        type: 'ready',
        href: window.location.href,
        hasRoot: snap.hasRoot,
        mounted: snap.mounted
      });
      observeRootMount();
    } catch (_e) {
      nativePort = null;
    }
  }

  connectNative();
})();
