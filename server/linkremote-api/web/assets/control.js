/**
 * LinkRemote Web Controller Engine
 * - Full NaCl E2E encryption matching src/client.rs byte-for-byte
 * - Same-account passwordless ticket auth via /remote/api/same-account-auth/issue
 * - High-quality WebCodecs (H.264 -> VP9 -> VP8) decoding
 * - Mobile-first touch & trackpad gestures + Chinese IME Unicode input
 * - Keepalive RTT monitoring & auto-reconnect
 */

import {
  BoolOption,
  ControlKey,
  ImageQuality,
  MOUSE_BUTTON,
  MOUSE_TYPE,
  decodeIdPk,
  decodeMessage,
  decodeRendezvousMessage,
  PreferCodec,
  encodeClipboardText,
  encodeKeyEvent,
  encodeLoginRequest,
  encodeMiscOption,
  encodeMiscRefreshVideo,
  encodeMiscSwitchDisplay,
  encodeMouseEvent,
  encodeOptionMessage,
  encodePublicKey,
  encodePunchHoleRequest,
  encodeRequestRelay,
  encodeTestDelay,
} from './protocol.js';
import { VideoRenderer, detectSupportedCodecs } from './codec.js';

const RS_PUB_KEY_B64 = 'POeMIX6duM6t5p1AiisDAtnNl1Kgu0k2iuseDwLFeDA=';
const SAME_ACCOUNT_PREFIX = new TextEncoder().encode('LR_SAME_ACCT_V1:');
const APP_VERSION = '1.0.52';

const $ = (sel) => document.querySelector(sel);

const els = {
  connectScreen: $('#connect-screen'),
  connectForm: $('#connect-form'),
  connectBtn: $('#connect-btn'),
  connectStatus: $('#connect-status'),
  peerId: $('#peer-id'),
  peerPassword: $('#peer-password'),
  qualitySelect: $('#quality-select'),
  fpsSelect: $('#fps-select'),
  codecBadge: $('#codec-badge'),
  sessionScreen: $('#session-screen'),
  viewport: $('#viewport'),
  canvas: $('#remote-canvas'),
  overlay: $('#session-overlay'),
  toast: $('#session-toast'),
  toolbar: $('#toolbar'),
  tbToggle: $('#tb-toggle'),
  tbStat: $('#tb-stat'),
  shortcutBar: $('#shortcut-bar'),
  btnMode: $('#btn-mode'),
  btnKeyboard: $('#btn-keyboard'),
  btnShortcuts: $('#btn-shortcuts'),
  btnFit: $('#btn-fit'),
  btnDisplay: $('#btn-display'),
  btnQuality: $('#btn-quality'),
  btnClipboard: $('#btn-clipboard'),
  btnFullscreen: $('#btn-fullscreen'),
  btnRefresh: $('#btn-refresh'),
  btnDisconnect: $('#btn-disconnect'),
  btnBack: $('#btn-back'),
  hubRefreshBtn: $('#hub-refresh-btn'),
  hubAuthBtn: $('#hub-auth-btn'),
  ctaLoginBtn: $('#cta-login-btn'),
  onlinePill: $('#online-pill'),
  devicesSubtitle: $('#devices-subtitle'),
  hubSearch: $('#hub-search'),
  hubLoginCta: $('#hub-login-cta'),
  deviceGrid: $('#device-grid'),
  loginDialog: $('#login-dialog'),
  loginForm: $('#login-form'),
  loginEmail: $('#login-email'),
  loginPassword: $('#login-password'),
  loginError: $('#login-error'),
  loginCancel: $('#login-cancel'),
  loginSubmit: $('#login-submit'),
  profileDialog: $('#profile-dialog'),
  profileForm: $('#profile-form'),
  profileEmail: $('#profile-email'),
  profileAvatarPreview: $('#profile-avatar-preview'),
  profileAvatarFile: $('#profile-avatar-file'),
  profileAvatarClear: $('#profile-avatar-clear'),
  profileName: $('#profile-name'),
  profileError: $('#profile-error'),
  profileLogout: $('#profile-logout'),
  profileCancel: $('#profile-cancel'),
  profileSave: $('#profile-save'),
  changePwdForm: $('#change-pwd-form'),
  oldPwd: $('#old-pwd'),
  newPwd: $('#new-pwd'),
  newPwdConfirm: $('#new-pwd-confirm'),
  pwdMsg: $('#pwd-msg'),
  pwdSave: $('#pwd-save'),
  sessionsList: $('#sessions-list'),
  sessionsMsg: $('#sessions-msg'),
  sessionsRefresh: $('#sessions-refresh'),
  regForm: $('#register-form'),
  regEmail: $('#reg-email'),
  regCode: $('#reg-code'),
  regPwd: $('#reg-password'),
  regError: $('#reg-error'),
  regSubmit: $('#reg-submit'),
  resetForm: $('#reset-form'),
  resetEmail: $('#reset-email'),
  resetCode: $('#reset-code'),
  resetPwd: $('#reset-password'),
  resetError: $('#reset-error'),
  resetSubmit: $('#reset-submit'),
  appModal: $('#app-modal'),
  appModalForm: $('#app-modal-form'),
  appModalTitle: $('#app-modal-title'),
  appModalMessage: $('#app-modal-message'),
  appModalInputWrap: $('#app-modal-input-wrap'),
  appModalInput: $('#app-modal-input'),
  appModalCancel: $('#app-modal-cancel'),
  appModalOk: $('#app-modal-ok'),
  imeInput: $('#ime-input'),
  passwordDialog: $('#password-dialog'),
  passwordForm: $('#password-form'),
  passwordReason: $('#password-reason'),
  dialogPassword: $('#dialog-password'),
  passwordCancel: $('#password-cancel'),
  clipboardDialog: $('#clipboard-dialog'),
  clipboardText: $('#clipboard-text'),
  clipboardClose: $('#clipboard-close'),
  clipboardSend: $('#clipboard-send'),
};

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

async function sha256Bytes(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return new Uint8Array(digest);
}

function makeNonce(seq) {
  const nonce = new Uint8Array(24);
  const view = new DataView(nonce.buffer);
  view.setBigUint64(0, BigInt(seq), true);
  return nonce;
}

function wsUrl(path) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${path}`;
}

function apiPrefix() {
  // Server session cookie is scoped to Path=/remote; always call /remote/api/*.
  return '/remote';
}

function toast(msg, ms = 2200) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

/** Sleek themed confirm/prompt dialog replacing native window.confirm/prompt. */
function openAppModal({ title, message, okText = '确定', danger = false, inputType = null, inputValue = '', placeholder = '', maxLength = 64 }) {
  return new Promise((resolve) => {
    els.appModalTitle.textContent = title || '确认操作';
    els.appModalMessage.textContent = message || '';
    els.appModalOk.textContent = okText;
    els.appModalOk.classList.toggle('btn-danger', danger);
    els.appModalOk.classList.toggle('btn-primary', !danger);
    const hasInput = Boolean(inputType);
    els.appModalInputWrap.hidden = !hasInput;
    if (hasInput) {
      els.appModalInput.type = inputType;
      els.appModalInput.value = inputValue;
      els.appModalInput.placeholder = placeholder;
      els.appModalInput.maxLength = maxLength;
    }

    const cleanup = (val) => {
      els.appModalForm.onsubmit = null;
      els.appModalCancel.onclick = null;
      els.appModal.oncancel = null;
      if (els.appModal.open) els.appModal.close();
      resolve(val);
    };
    els.appModalForm.onsubmit = (e) => {
      e.preventDefault();
      cleanup(hasInput ? els.appModalInput.value : true);
    };
    els.appModalCancel.onclick = () => cleanup(hasInput ? null : false);
    els.appModal.oncancel = (e) => {
      e.preventDefault();
      cleanup(hasInput ? null : false);
    };
    els.appModal.showModal();
    if (hasInput) {
      els.appModalInput.focus();
      els.appModalInput.select?.();
    } else {
      els.appModalCancel.focus();
    }
  });
}

function setConnectStatus(msg, isError = false) {
  if (!msg) {
    els.connectStatus.hidden = true;
    return;
  }
  els.connectStatus.textContent = msg;
  els.connectStatus.classList.toggle('error', isError);
  els.connectStatus.hidden = false;
}

const QUALITY_LABELS = {
  [ImageQuality.Best]: '超清',
  [ImageQuality.Balanced]: '均衡',
  [ImageQuality.Low]: '流畅',
};

const QUALITY_ORDER = [ImageQuality.Best, ImageQuality.Balanced, ImageQuality.Low];

class WebRemoteController {
  constructor() {
    this.codecSupport = null;
    this.rsPubKey = b64ToBytes(RS_PUB_KEY_B64);
    this.peerId = '';
    this.password = '';
    this.quality = ImageQuality.Best;
    this.fps = 30;
    this.userDisconnected = false;
    this.reconnecting = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;

    this.relayWs = null;
    this.renderer = null;
    this.secretKey = null;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.encrypted = false;
    this.lastHash = null;
    this.triedSameAccount = false;
    this.loggedIn = false;
    this.keepaliveTimer = null;
    this.codecFallbackTimer = null;
    this.codecFallbackStage = 0;
    this.lastDiagnostic = '';
    this.lastDelayMs = 0;
    this.stats = { fps: 0, width: 0, height: 0, codec: '' };

    this.displays = [];
    this.currentDisplay = 0;
    this.displayOriginX = 0;
    this.displayOriginY = 0;
    this.displayWidth = 1920;
    this.displayHeight = 1080;

    // Input & viewport state
    this.user = null;
    this.pendingAvatar = null;
    this.devices = [];
    this.hubPollTimer = null;
    this.mode = 'touch'; // 'touch' | 'trackpad'
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.fitMode = true;
    this.cursorX = 0;
    this.cursorY = 0;
    this.isComposing = false;
    this.activePointers = new Map();
    this.lastPinchDist = 0;
    this.lastTwoMid = null;
    this.twoFingerMoved = false;
    this.longPressTimer = null;
    this.longPressFired = false;
    this.pointerStartPos = null;
    this.pointerMoved = false;
    this.mouseDownSent = false;
    this.lastTapTime = 0;
    this.lastTapPos = null;
    this.lastTrackpadPos = null;

    this._init();
  }

  async _init() {
    const params = new URLSearchParams(location.search);
    const idParam = (params.get('id') || '').replace(/\s+/g, '');
    if (idParam) els.peerId.value = idParam;

    this.codecSupport = await detectSupportedCodecs();
    if (!this.codecSupport.webcodecs) {
      els.codecBadge.textContent = '浏览器不支持 WebCodecs';
      els.codecBadge.classList.add('warn');
      setConnectStatus('当前浏览器内核较旧，不支持 WebCodecs 高清解码。请使用 iOS 16.4+ Safari、鸿蒙 NEXT 系统浏览器、新版 Edge/Chrome。', true);
    } else {
      const list = ['h264', 'vp9', 'vp8'].filter((k) => this.codecSupport[k]).map((k) => k.toUpperCase());
      els.codecBadge.textContent = list.length ? `硬件解码: ${list.join('/')}` : '无可用解码器';
      if (!list.length) els.codecBadge.classList.add('warn');
    }

    this._bindUI();
    this._bindViewportEvents();
    this._bindKeyboardEvents();
    window.addEventListener('resize', () => {
      if (this.fitMode) this._applyFitTransform();
    });

    await this._loadHubSession();
    this.hubPollTimer = setInterval(() => {
      if (this.user && !this.loggedIn && els.sessionScreen.hidden) {
        this._loadHubDevices(true);
      }
    }, 20000);

    if (idParam && params.get('auto') === '1' && this.codecSupport.webcodecs) {
      this.startConnect(idParam, '');
    }
  }

  _bindUI() {
    els.connectForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = els.peerId.value.replace(/\s+/g, '').trim();
      if (!id) {
        setConnectStatus('请输入目标设备 ID', true);
        return;
      }
      const selfDev = this.devices.find((d) => d.is_self === true && String(d.id || '').replace(/\s+/g, '') === id);
      if (selfDev) {
        setConnectStatus('不能连接本机，以免出现无限嵌套画面', true);
        return;
      }
      this.quality = Number(els.qualitySelect.value) || ImageQuality.Best;
      this.fps = Number(els.fpsSelect.value) || 30;
      this.startConnect(id, els.peerPassword.value);
    });

    els.tbToggle.addEventListener('click', () => {
      const hidden = !els.toolbar.hidden;
      els.toolbar.hidden = hidden;
      els.shortcutBar.hidden = hidden || !els.btnShortcuts.classList.contains('active');
    });

    els.btnMode.addEventListener('click', () => {
      this.mode = this.mode === 'touch' ? 'trackpad' : 'touch';
      els.btnMode.textContent = this.mode === 'touch' ? '触控' : '鼠标板';
      els.btnMode.classList.toggle('active', true);
      toast(this.mode === 'touch' ? '已切换：直接触控模式' : '已切换：虚拟鼠标板模式');
    });

    els.btnKeyboard.addEventListener('click', () => {
      els.imeInput.focus();
      toast('键盘已就绪（支持中文输入）');
    });

    els.btnShortcuts.addEventListener('click', () => {
      const show = els.shortcutBar.hidden;
      els.shortcutBar.hidden = !show;
      els.btnShortcuts.classList.toggle('active', show);
    });

    els.btnFit.addEventListener('click', () => {
      this.fitMode = !this.fitMode;
      if (this.fitMode) {
        this._applyFitTransform();
        els.btnFit.textContent = '适应';
        toast('适应窗口');
      } else {
        this.scale = 1;
        this.offsetX = Math.max(0, (els.viewport.clientWidth - this.displayWidth) / 2);
        this.offsetY = Math.max(0, (els.viewport.clientHeight - this.displayHeight) / 2);
        this._applyTransform();
        els.btnFit.textContent = '原始';
        toast('原始 1:1 比例');
      }
    });

    els.btnDisplay.addEventListener('click', () => {
      if (this.displays.length <= 1) return;
      const next = (this.currentDisplay + 1) % this.displays.length;
      this.currentDisplay = next;
      const d = this.displays[next];
      this.displayOriginX = d.x || 0;
      this.displayOriginY = d.y || 0;
      this.displayWidth = d.width || this.displayWidth;
      this.displayHeight = d.height || this.displayHeight;
      els.btnDisplay.textContent = `屏幕 ${next + 1}`;
      this.sendProto(encodeMiscSwitchDisplay(next, d.width, d.height));
      this.renderer?.reset();
      toast(`已切换到屏幕 ${next + 1}`);
    });

    els.btnQuality.addEventListener('click', () => {
      const idx = QUALITY_ORDER.indexOf(this.quality);
      this.quality = QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length];
      els.btnQuality.textContent = QUALITY_LABELS[this.quality];
      this._sendOptionUpdate();
      toast(`画质已切换：${QUALITY_LABELS[this.quality]}`);
    });

    els.btnClipboard.addEventListener('click', () => {
      els.clipboardDialog.showModal();
      els.clipboardText.focus();
    });
    els.clipboardClose.addEventListener('click', () => els.clipboardDialog.close());
    els.clipboardSend.addEventListener('click', () => {
      const text = els.clipboardText.value;
      if (text) {
        this.sendProto(encodeClipboardText(text));
        toast('已发送到远程剪贴板');
      }
      els.clipboardDialog.close();
    });

    els.btnFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    els.btnRefresh.addEventListener('click', () => {
      this.sendProto(encodeMiscRefreshVideo());
      this.renderer?.reset();
      toast('已请求刷新高清画面');
    });

    els.btnDisconnect.addEventListener('click', () => {
      this.disconnect(true);
    });
    els.btnBack.addEventListener('click', () => {
      this.disconnect(true);
      if (this.user) this._loadHubDevices(true);
    });

    const openLogin = () => {
      els.loginError.hidden = true;
      els.loginPassword.value = '';
      els.loginDialog.showModal();
      els.loginEmail.focus();
    };
    els.ctaLoginBtn.addEventListener('click', openLogin);
    els.hubAuthBtn.addEventListener('click', () => {
      if (!this.user) {
        openLogin();
        return;
      }
      this.pendingAvatar = this.user.avatar || '';
      els.profileEmail.textContent = this.user.email || '';
      els.profileName.value = this.user.display_name || '';
      els.profileError.hidden = true;
      this._renderAvatarBox(els.profileAvatarPreview, this.pendingAvatar, this.user.display_name || this.user.email || 'U');
      els.profileDialog.showModal();
    });
    els.profileCancel.addEventListener('click', () => els.profileDialog.close());
    els.profileAvatarClear.addEventListener('click', () => {
      this.pendingAvatar = '';
      this._renderAvatarBox(els.profileAvatarPreview, '', els.profileName.value || this.user?.email || 'U');
    });
    els.profileAvatarFile.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = 128;
          c.height = 128;
          const ctx = c.getContext('2d');
          const side = Math.min(img.width, img.height);
          const sx = (img.width - side) / 2;
          const sy = (img.height - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, 128, 128);
          this.pendingAvatar = c.toDataURL('image/jpeg', 0.85);
          this._renderAvatarBox(els.profileAvatarPreview, this.pendingAvatar, '');
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
    els.profileForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.profileError.hidden = true;
      els.profileSave.disabled = true;
      try {
        const resp = await fetch(`${apiPrefix()}/api/profile`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            display_name: els.profileName.value.trim(),
            avatar: this.pendingAvatar ?? '',
          }),
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || body.error) {
          els.profileError.textContent = body.error || '保存失败';
          els.profileError.hidden = false;
          return;
        }
        this.user = body.user || this.user;
        els.profileDialog.close();
        this._renderHub();
        setConnectStatus('账号资料已更新');
      } catch (_) {
        els.profileError.textContent = '网络异常，请重试';
        els.profileError.hidden = false;
      } finally {
        els.profileSave.disabled = false;
      }
    });
    els.profileLogout.addEventListener('click', async () => {
      try {
        await fetch(`${apiPrefix()}/api/web/logout`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      } catch (_) {}
      els.profileDialog.close();
      this.user = null;
      this.devices = [];
      this._renderHub();
    });

    // Dialog close helpers
    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => document.getElementById(btn.dataset.closeDialog)?.close());
    });

    // Auth modal tabs (login / register / reset)
    document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.authTab;
        document.querySelectorAll('[data-auth-tab]').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('[data-auth-pane]').forEach((p) => { p.hidden = p.dataset.authPane !== target; });
      });
    });

    // Profile modal tabs (info / security / sessions)
    document.querySelectorAll('[data-profile-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.profileTab;
        document.querySelectorAll('[data-profile-tab]').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('[data-profile-pane]').forEach((p) => { p.hidden = p.dataset.profilePane !== target; });
        if (target === 'sessions') this._loadSessions();
      });
    });

    // Send verification code (register / reset)
    document.querySelectorAll('[data-send-code]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const purpose = btn.dataset.sendCode;
        const email = (purpose === 'register' ? els.regEmail.value : els.resetEmail.value).trim();
        const errEl = purpose === 'register' ? els.regError : els.resetError;
        errEl.hidden = true;
        if (!email) { errEl.textContent = '请先输入邮箱'; errEl.hidden = false; return; }
        btn.disabled = true;
        try {
          const resp = await fetch(`${apiPrefix()}/api/send-code`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, purpose }),
          });
          const body = await resp.json().catch(() => ({}));
          if (!resp.ok || body.error) { errEl.textContent = body.error || '发送失败'; errEl.hidden = false; btn.disabled = false; return; }
          let left = 60;
          btn.textContent = `${left}s`;
          const timer = setInterval(() => {
            left -= 1;
            if (left <= 0) { clearInterval(timer); btn.textContent = '发验证码'; btn.disabled = false; }
            else { btn.textContent = `${left}s`; }
          }, 1000);
        } catch (_) {
          errEl.textContent = '网络异常'; errEl.hidden = false; btn.disabled = false;
        }
      });
    });

    els.regForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.regError.hidden = true;
      els.regSubmit.disabled = true;
      try {
        const resp = await fetch(`${apiPrefix()}/api/web/register`, {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: els.regEmail.value.trim(), code: els.regCode.value.trim(), password: els.regPwd.value }),
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || body.error) { els.regError.textContent = body.error || '注册失败'; els.regError.hidden = false; return; }
        els.loginDialog.close();
        await this._loadHubSession();
      } catch (_) {
        els.regError.textContent = '网络异常'; els.regError.hidden = false;
      } finally { els.regSubmit.disabled = false; }
    });

    els.resetForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.resetError.hidden = true;
      els.resetSubmit.disabled = true;
      try {
        const resp = await fetch(`${apiPrefix()}/api/reset-password`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: els.resetEmail.value.trim(), code: els.resetCode.value.trim(), password: els.resetPwd.value }),
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || body.error) { els.resetError.textContent = body.error || '重置失败'; els.resetError.hidden = false; return; }
        document.querySelector('[data-auth-tab="login"]')?.click();
        els.loginEmail.value = els.resetEmail.value.trim();
        els.loginError.textContent = '密码已重置，请使用新密码登录';
        els.loginError.hidden = false;
      } catch (_) {
        els.resetError.textContent = '网络异常'; els.resetError.hidden = false;
      } finally { els.resetSubmit.disabled = false; }
    });

    els.changePwdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.pwdMsg.hidden = true;
      els.pwdMsg.classList.remove('error');
      if (els.newPwd.value !== els.newPwdConfirm.value) {
        els.pwdMsg.textContent = '两次输入的新密码不一致';
        els.pwdMsg.classList.add('error');
        els.pwdMsg.hidden = false;
        return;
      }
      els.pwdSave.disabled = true;
      try {
        const resp = await fetch(`${apiPrefix()}/api/change-password`, {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ old_password: els.oldPwd.value, new_password: els.newPwd.value }),
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || body.error) {
          els.pwdMsg.textContent = body.error || '修改失败';
          els.pwdMsg.classList.add('error');
        } else {
          els.changePwdForm.reset();
          els.pwdMsg.textContent = body.message || '密码已修改';
        }
        els.pwdMsg.hidden = false;
      } catch (_) {
        els.pwdMsg.textContent = '网络异常';
        els.pwdMsg.classList.add('error');
        els.pwdMsg.hidden = false;
      } finally { els.pwdSave.disabled = false; }
    });

    els.sessionsRefresh.addEventListener('click', () => this._loadSessions());
    els.loginCancel.addEventListener('click', () => els.loginDialog.close());
    els.loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.loginError.hidden = true;
      els.loginSubmit.disabled = true;
      try {
        const resp = await fetch(`${apiPrefix()}/api/web/login`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: els.loginEmail.value.trim(),
            password: els.loginPassword.value,
          }),
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || body.error) {
          els.loginError.textContent = body.error || `登录失败 (${resp.status})`;
          els.loginError.hidden = false;
          return;
        }
        els.loginDialog.close();
        await this._loadHubSession();
      } catch (_) {
        els.loginError.textContent = '网络异常，请重试';
        els.loginError.hidden = false;
      } finally {
        els.loginSubmit.disabled = false;
      }
    });
    els.hubRefreshBtn.addEventListener('click', () => this._loadHubDevices(false));
    els.hubSearch.addEventListener('input', () => this._renderHub());

    els.shortcutBar.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const key = btn.dataset.key;
      const combo = btn.dataset.combo;
      if (key) {
        const ck = key === 'Esc' ? ControlKey.Escape : key === 'Win' ? ControlKey.Meta : ControlKey[key];
        if (ck) {
          this.sendProto(encodeKeyEvent({ press: true, controlKey: ck }));
          toast(`已发送 ${btn.textContent}`);
        }
      } else if (combo === 'Alt+Tab') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Tab, modifiers: [ControlKey.Alt] }));
        toast('已发送 Alt+Tab');
      } else if (combo && combo.startsWith('Ctrl+')) {
        const ch = combo.slice(5).toLowerCase();
        this.sendProto(encodeKeyEvent({ press: true, unicode: ch.charCodeAt(0), modifiers: [ControlKey.Control] }));
        toast(`已发送 ${combo}`);
      }
    });

    els.passwordCancel.addEventListener('click', () => {
      els.passwordDialog.close();
      this.disconnect(true);
    });
    els.passwordForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pwd = els.dialogPassword.value;
      els.dialogPassword.value = '';
      els.passwordDialog.close();
      this.password = pwd;
      if (this.lastHash && this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
        await this._sendPasswordLogin(pwd, this.lastHash);
      } else {
        this.startConnect(this.peerId, pwd);
      }
    });
  }

  _bindViewportEvents() {
    const vp = els.viewport;
    vp.addEventListener('contextmenu', (e) => e.preventDefault());

    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
      const deltaY = Math.round(-e.deltaY);
      const deltaX = Math.round(-e.deltaX);
      if (deltaY !== 0 || deltaX !== 0) {
        this.sendMouse(MOUSE_TYPE.WHEEL, 0, Math.sign(deltaX) * 120 || 0, Math.sign(deltaY) * 120 || 0);
      } else {
        this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
      }
    }, { passive: false });

    vp.addEventListener('pointerdown', (e) => {
      if (!this.loggedIn) return;
      if (e.target.closest('.toolbar, .shortcut-bar, .tb-toggle')) return;
      vp.setPointerCapture?.(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Right-click / middle-click on desktop mouse
      if (e.pointerType === 'mouse') {
        const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
        const btn = e.button === 2 ? MOUSE_BUTTON.RIGHT : e.button === 1 ? MOUSE_BUTTON.WHEEL : MOUSE_BUTTON.LEFT;
        this.sendMouse(MOUSE_TYPE.DOWN, btn, rx, ry);
        this.mouseDownSent = true;
        return;
      }

      if (this.activePointers.size === 2) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
        this.lastPinchDist = this._pinchDist();
        this.lastTwoMid = this._pinchMid();
        this.twoFingerMoved = false;
        return;
      }

      if (this.activePointers.size === 1) {
        this.pointerStartPos = { x: e.clientX, y: e.clientY };
        this.lastTrackpadPos = { x: e.clientX, y: e.clientY };
        this.pointerMoved = false;
        this.longPressFired = false;

        if (this.mode === 'touch') {
          const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
          this.longPressTimer = setTimeout(() => {
            if (!this.pointerMoved && this.activePointers.size === 1) {
              this.longPressFired = true;
              this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.RIGHT, rx, ry);
              this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.RIGHT, rx, ry);
              toast('右键点击', 800);
            }
          }, 520);
        }
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!this.loggedIn) return;
      if (e.pointerType === 'mouse') {
        const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
        this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
        return;
      }
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 2) {
        const dist = this._pinchDist();
        const mid = this._pinchMid();
        if (this.lastTwoMid) {
          const dx = mid.x - this.lastTwoMid.x;
          const dy = mid.y - this.lastTwoMid.y;
          if (Math.hypot(dx, dy) > 4) this.twoFingerMoved = true;

          // Pinch zoom
          if (this.lastPinchDist > 10 && Math.abs(dist - this.lastPinchDist) > 4) {
            this.fitMode = false;
            const factor = dist / this.lastPinchDist;
            const newScale = Math.max(0.3, Math.min(4.0, this.scale * factor));
            const ratio = newScale / this.scale;
            this.offsetX = mid.x - (mid.x - this.offsetX) * ratio;
            this.offsetY = mid.y - (mid.y - this.offsetY) * ratio;
            this.scale = newScale;
            this._applyTransform();
            els.btnFit.textContent = '原始';
          } else if (Math.abs(dy) > 10) {
            // Two-finger vertical scroll
            this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, dy > 0 ? 120 : -120);
          }
        }
        this.lastPinchDist = dist;
        this.lastTwoMid = mid;
        return;
      }

      if (this.activePointers.size === 1 && this.pointerStartPos) {
        const moved = Math.hypot(e.clientX - this.pointerStartPos.x, e.clientY - this.pointerStartPos.y);
        if (moved > 8) {
          this.pointerMoved = true;
          clearTimeout(this.longPressTimer);
          this.longPressTimer = null;
        }
        if (this.mode === 'trackpad' && this.lastTrackpadPos) {
          const dx = (e.clientX - this.lastTrackpadPos.x) * 1.6;
          const dy = (e.clientY - this.lastTrackpadPos.y) * 1.6;
          this.cursorX = Math.max(this.displayOriginX, Math.min(this.displayOriginX + this.displayWidth - 1, this.cursorX + dx));
          this.cursorY = Math.max(this.displayOriginY, Math.min(this.displayOriginY + this.displayHeight - 1, this.cursorY + dy));
          this.sendMouse(MOUSE_TYPE.MOVE, 0, Math.round(this.cursorX), Math.round(this.cursorY));
          this.lastTrackpadPos = { x: e.clientX, y: e.clientY };
        } else if (this.mode === 'touch' && this.pointerMoved) {
          // If zoomed in, pan viewport; otherwise drag left mouse
          if (this.scale > this._fitScale() * 1.05 && !this.mouseDownSent) {
            const dx = e.clientX - this.lastTrackpadPos.x;
            const dy = e.clientY - this.lastTrackpadPos.y;
            this.offsetX += dx;
            this.offsetY += dy;
            this._applyTransform();
            this.lastTrackpadPos = { x: e.clientX, y: e.clientY };
          } else {
            const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
            if (!this.mouseDownSent) {
              this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.LEFT, rx, ry);
              this.mouseDownSent = true;
            } else {
              this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
            }
          }
        }
      }
    });

    const endPointer = (e) => {
      if (!this.loggedIn) return;
      if (e.pointerType === 'mouse') {
        const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
        const btn = e.button === 2 ? MOUSE_BUTTON.RIGHT : e.button === 1 ? MOUSE_BUTTON.WHEEL : MOUSE_BUTTON.LEFT;
        if (this.mouseDownSent) {
          this.sendMouse(MOUSE_TYPE.UP, btn, rx, ry);
          this.mouseDownSent = false;
        }
        return;
      }

      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;

      if (this.activePointers.size === 2 && !this.twoFingerMoved) {
        const mid = this._pinchMid();
        const { rx, ry } = this._clientToRemote(mid.x, mid.y);
        this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.RIGHT, rx, ry);
        this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.RIGHT, rx, ry);
        toast('双指右键', 800);
      } else if (this.activePointers.size === 1) {
        if (this.mouseDownSent) {
          const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
          this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.LEFT, rx, ry);
          this.mouseDownSent = false;
        } else if (!this.pointerMoved && !this.longPressFired) {
          const target = this.mode === 'trackpad'
            ? { rx: Math.round(this.cursorX), ry: Math.round(this.cursorY) }
            : this._clientToRemote(e.clientX, e.clientY);
          const now = Date.now();
          this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.LEFT, target.rx, target.ry);
          this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.LEFT, target.rx, target.ry);
          // Double tap sends second click automatically
          if (this.lastTapPos && now - this.lastTapTime < 280 && Math.hypot(e.clientX - this.lastTapPos.x, e.clientY - this.lastTapPos.y) < 30) {
            this.lastTapTime = 0;
            this.lastTapPos = null;
          } else {
            this.lastTapTime = now;
            this.lastTapPos = { x: e.clientX, y: e.clientY };
          }
        }
      }

      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.lastPinchDist = 0;
        this.lastTwoMid = null;
      }
    };

    vp.addEventListener('pointerup', endPointer);
    vp.addEventListener('pointercancel', endPointer);
  }

  _bindKeyboardEvents() {
    const ime = els.imeInput;

    ime.addEventListener('compositionstart', () => { this.isComposing = true; });
    ime.addEventListener('compositionend', (e) => {
      this.isComposing = false;
      const text = e.data || ime.value;
      if (text) this._sendUnicodeText(text);
      ime.value = '';
    });
    ime.addEventListener('input', (e) => {
      if (this.isComposing) return;
      if (e.inputType === 'deleteContentBackward') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Backspace }));
      } else if (e.inputType === 'insertLineBreak') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Return }));
      } else {
        const text = ime.value || e.data || '';
        if (text) this._sendUnicodeText(text);
      }
      ime.value = '';
    });

    const specialMap = {
      Escape: ControlKey.Escape,
      Backspace: ControlKey.Backspace,
      Enter: ControlKey.Return,
      Tab: ControlKey.Tab,
      Delete: ControlKey.Delete,
      ArrowUp: ControlKey.UpArrow,
      ArrowDown: ControlKey.DownArrow,
      ArrowLeft: ControlKey.LeftArrow,
      ArrowRight: ControlKey.RightArrow,
      Home: ControlKey.Home,
      End: ControlKey.End,
      PageUp: ControlKey.PageUp,
      PageDown: ControlKey.PageDown,
    };

    document.addEventListener('keydown', (e) => {
      if (!this.loggedIn) return;
      if (document.activeElement === els.clipboardText || document.activeElement === els.dialogPassword) return;
      if (this.isComposing || e.isComposing) return;

      const modifiers = [];
      if (e.ctrlKey) modifiers.push(ControlKey.Control);
      if (e.altKey) modifiers.push(ControlKey.Alt);
      if (e.shiftKey) modifiers.push(ControlKey.Shift);
      if (e.metaKey) modifiers.push(ControlKey.Meta);

      if (specialMap[e.key]) {
        e.preventDefault();
        this.sendProto(encodeKeyEvent({ press: true, controlKey: specialMap[e.key], modifiers }));
        return;
      }

      if (document.activeElement !== ime && e.key.length === 1) {
        e.preventDefault();
        this.sendProto(encodeKeyEvent({ press: true, unicode: e.key.codePointAt(0), modifiers }));
      }
    });
  }

  _sendUnicodeText(text) {
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp === 10 || cp === 13) {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Return }));
      } else {
        this.sendProto(encodeKeyEvent({ press: true, unicode: cp }));
      }
    }
  }

  _pinchDist() {
    const pts = [...this.activePointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  _pinchMid() {
    const pts = [...this.activePointers.values()];
    if (pts.length < 2) return { x: 0, y: 0 };
    return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  }

  _fitScale() {
    const vw = els.viewport.clientWidth || window.innerWidth;
    const vh = els.viewport.clientHeight || window.innerHeight;
    return Math.min(vw / (this.displayWidth || 1920), vh / (this.displayHeight || 1080));
  }

  _applyFitTransform() {
    const vw = els.viewport.clientWidth || window.innerWidth;
    const vh = els.viewport.clientHeight || window.innerHeight;
    this.scale = this._fitScale();
    this.offsetX = (vw - this.displayWidth * this.scale) / 2;
    this.offsetY = (vh - this.displayHeight * this.scale) / 2;
    this._applyTransform();
  }

  _applyTransform() {
    els.canvas.style.width = `${this.displayWidth}px`;
    els.canvas.style.height = `${this.displayHeight}px`;
    els.canvas.style.transform = `translate(${this.offsetX}px, ${this.offsetY}px) scale(${this.scale})`;
  }

  _clientToRemote(cx, cy) {
    const rect = els.viewport.getBoundingClientRect();
    const x = (cx - rect.left - this.offsetX) / (this.scale || 1);
    const y = (cy - rect.top - this.offsetY) / (this.scale || 1);
    const rx = Math.max(0, Math.min(this.displayWidth - 1, Math.round(x))) + this.displayOriginX;
    const ry = Math.max(0, Math.min(this.displayHeight - 1, Math.round(y))) + this.displayOriginY;
    return { rx, ry };
  }

  sendMouse(type, button, x, y) {
    const mask = ((button || 0) << 3) | (type & 0x7);
    this.sendProto(encodeMouseEvent({ mask, x, y }));
  }

  sendProto(bytes) {
    if (!this.relayWs || this.relayWs.readyState !== WebSocket.OPEN) return;
    if (this.encrypted && this.secretKey) {
      this.sendSeq += 1;
      const boxed = window.nacl.secretbox(bytes, makeNonce(this.sendSeq), this.secretKey);
      this.relayWs.send(boxed);
    } else {
      this.relayWs.send(bytes);
    }
  }

  _sendOptionUpdate() {
    const option = encodeOptionMessage({
      imageQuality: this.quality,
      showRemoteCursor: BoolOption.Yes,
      disableAudio: BoolOption.Yes,
      customFps: this.fps,
      supportedDecoding: {
        h264: Boolean(this.codecSupport.h264),
        vp9: Boolean(this.codecSupport.vp9),
        vp8: Boolean(this.codecSupport.vp8),
        prefer: this.codecSupport.prefer,
      },
    });
    this.sendProto(encodeMiscOption(option));
  }

  async startConnect(peerId, password) {
    if (!this.codecSupport?.webcodecs) {
      setConnectStatus('当前浏览器不支持 WebCodecs 解码', true);
      return;
    }
    this.cleanupSession();
    this.peerId = peerId;
    this.password = password || '';
    this.userDisconnected = false;
    this.triedSameAccount = false;
    this.loggedIn = false;
    this.encrypted = false;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.secretKey = null;
    this.lastHash = null;

    els.connectBtn.disabled = true;
    setConnectStatus(`正在连接设备 ${peerId}…`);

    try {
      const relayInfo = await this._requestRelayFromIdServer(peerId);
      await this._openRelayAndHandshake(peerId, relayInfo);
    } catch (err) {
      console.error('[WebCtrl] connect failed:', err);
      const msg = err?.message || '连接失败';
      setConnectStatus(msg, true);
      els.connectBtn.disabled = false;
      els.sessionScreen.hidden = true;
      els.connectScreen.hidden = false;
    }
  }

  _requestRelayFromIdServer(peerId) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl('/ws/id'));
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('连接信令服务器超时，请检查网络'));
      }, 10000);

      ws.onopen = () => {
        ws.send(encodePunchHoleRequest({
          id: peerId,
          licenceKey: RS_PUB_KEY_B64,
          version: APP_VERSION,
          forceRelay: true,
        }));
      };

      ws.onmessage = (ev) => {
        clearTimeout(timer);
        const msg = decodeRendezvousMessage(new Uint8Array(ev.data));
        ws.close();
        if (msg.type === 'relay_response') {
          if (msg.refuseReason) {
            reject(new Error(`被控端拒绝连接：${msg.refuseReason}`));
            return;
          }
          resolve(msg);
          return;
        }
        if (msg.type === 'punch_hole_response') {
          if (msg.otherFailure) {
            reject(new Error(msg.otherFailure));
            return;
          }
          const map = { 0: '设备 ID 不存在', 2: '目标设备当前离线', 3: '服务器密钥不匹配', 4: '授权超出限制' };
          reject(new Error(map[msg.failure] || '无法连接目标设备'));
          return;
        }
        reject(new Error('信令服务器返回了未知响应'));
      };

      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('无法连接信令服务 (/ws/id)，请确认网络正常'));
      };
    });
  }

  async _openRelayAndHandshake(peerId, relayInfo) {
    let expectedSignPk = null;
    if (relayInfo.pk && relayInfo.pk.length > 0) {
      const verified = window.nacl.sign.open(relayInfo.pk, this.rsPubKey);
      if (verified) {
        const idPk = decodeIdPk(verified);
        if (idPk.id === peerId && idPk.pk && idPk.pk.length === 32) {
          expectedSignPk = idPk.pk;
        }
      }
    }

    const ws = new WebSocket(wsUrl('/ws/relay'));
    ws.binaryType = 'arraybuffer';
    this.relayWs = ws;

    this.renderer = new VideoRenderer(els.canvas, this.codecSupport, {
      onResolution: (w, h) => {
        this.displayWidth = w;
        this.displayHeight = h;
        if (this.fitMode) this._applyFitTransform();
      },
      onStats: (s) => {
        this.stats = s;
        this.lastDiagnostic = '';
        if (this.codecFallbackTimer) {
          clearInterval(this.codecFallbackTimer);
          this.codecFallbackTimer = null;
        }
        this._updateStatBadge();
      },
      onDiagnostic: (text) => {
        this.lastDiagnostic = text;
        this._updateStatBadge();
      },
      onRequestKeyframe: () => {
        this.sendProto(encodeMiscRefreshVideo());
      },
    });

    ws.onopen = () => {
      setConnectStatus('正在建立加密中继通道…');
      ws.send(encodeRequestRelay({
        id: peerId,
        uuid: relayInfo.uuid,
        relayServer: relayInfo.relayServer || '',
        secure: Boolean(expectedSignPk),
        licenceKey: RS_PUB_KEY_B64,
        connType: 0,
      }));
    };

    ws.onmessage = async (ev) => {
      let bytes = new Uint8Array(ev.data);
      if (bytes.length === 0) return;

      if (this.encrypted && this.secretKey) {
        if (bytes.length <= 1) return;
        this.recvSeq += 1;
        const opened = window.nacl.secretbox.open(bytes, makeNonce(this.recvSeq), this.secretKey);
        if (!opened) {
          console.warn('[WebCtrl] secretbox decrypt failed at seq', this.recvSeq);
          return;
        }
        bytes = opened;
      }

      const msg = decodeMessage(bytes);
      await this._handlePeerMessage(msg, expectedSignPk);
    };

    ws.onclose = () => {
      if (this.relayWs !== ws) return;
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
      if (this.userDisconnected) return;
      if (this.loggedIn && this.reconnectAttempt < 3) {
        this.reconnectAttempt += 1;
        els.overlay.textContent = `连接波动，正在重连 (${this.reconnectAttempt}/3)…`;
        els.overlay.hidden = false;
        this.reconnectTimer = setTimeout(() => {
          this.startConnect(this.peerId, this.password);
        }, 1200 * this.reconnectAttempt);
      } else {
        this.disconnect(false, '连接已断开');
      }
    };

    ws.onerror = () => {
      if (!this.loggedIn) {
        setConnectStatus('无法建立中继连接 (/ws/relay)', true);
        els.connectBtn.disabled = false;
      }
    };
  }

  async _handlePeerMessage(msg, expectedSignPk) {
    if (msg.type === 'signed_id') {
      if (!expectedSignPk || !msg.id) {
        throw new Error('缺少端到端签名信息');
      }
      const verified = window.nacl.sign.open(msg.id, expectedSignPk);
      if (!verified) throw new Error('设备签名校验失败');
      const { id, pk } = decodeIdPk(verified);
      if (id !== this.peerId || !pk || pk.length !== 32) {
        throw new Error('设备公钥校验失败');
      }
      const eph = window.nacl.box.keyPair();
      const symKey = window.nacl.randomBytes(32);
      const zeroNonce = new Uint8Array(24);
      const sealed = window.nacl.box(symKey, zeroNonce, pk, eph.secretKey);
      this.sendProto(encodePublicKey(eph.publicKey, sealed));
      this.secretKey = symKey;
      this.encrypted = true;
      setConnectStatus('加密通道已建立，正在认证…');
      return;
    }

    if (msg.type === 'hash') {
      this.lastHash = msg;
      if (this.password) {
        await this._sendPasswordLogin(this.password, msg);
        return;
      }
      if (!this.triedSameAccount) {
        this.triedSameAccount = true;
        const ticket = await this._requestSameAccountTicket(this.peerId, msg.challenge, msg.salt);
        if (ticket) {
          this._sendLoginWithPasswordBytes(concat(SAME_ACCOUNT_PREFIX, new TextEncoder().encode(ticket)));
          return;
        }
      }
      this._promptPassword('请填写设备连接密码（或先在「我的设备」登录同一账号以使用免密直连）。');
      return;
    }

    if (msg.type === 'login_response') {
      if (msg.error) {
        if (/password/i.test(msg.error) || msg.error.includes('密码')) {
          const matchedDev = this.devices.find((d) => String(d.id || '').replace(/\s+/g, '') === this.peerId);
          const hint = matchedDev?.switched_account
            ? '该设备已切换登录其他账号，无法免密连接；请输入该设备的连接密码，或先从列表删除。'
            : `认证未通过：${msg.error === 'Empty Password' ? '未能免密认证，请输入设备连接密码' : msg.error}`;
          this._promptPassword(hint);
        } else {
          setConnectStatus(`登录失败：${msg.error}`, true);
          this.disconnect(false, `登录失败：${msg.error}`);
        }
        return;
      }
      this.loggedIn = true;
      this.reconnectAttempt = 0;
      els.connectBtn.disabled = false;
      els.connectScreen.hidden = true;
      els.sessionScreen.hidden = false;
      els.overlay.hidden = true;
      els.btnQuality.textContent = QUALITY_LABELS[this.quality];
      setConnectStatus('');

      if (msg.peerInfo) {
        this._applyPeerInfo(msg.peerInfo);
      }
      this._applyFitTransform();
      this._startKeepalive();
      this.sendProto(encodeMiscRefreshVideo());
      this.codecFallbackStage = 0;
      clearInterval(this.codecFallbackTimer);
      this.codecFallbackTimer = setInterval(() => {
        if (!this.loggedIn || !this.renderer || this.renderer.frameCount > 0) {
          clearInterval(this.codecFallbackTimer);
          this.codecFallbackTimer = null;
          return;
        }
        this.sendProto(encodeMiscRefreshVideo());
        if (this.codecFallbackStage === 0 && this.codecSupport.vp9) {
          this.codecFallbackStage = 1;
          this.lastDiagnostic = '切换 VP9 解码…';
          this._updateStatBadge();
          const opt = encodeOptionMessage({
            imageQuality: this.quality,
            showRemoteCursor: BoolOption.Yes,
            disableAudio: BoolOption.Yes,
            customFps: this.fps,
            supportedDecoding: { h264: false, vp9: true, vp8: Boolean(this.codecSupport.vp8), prefer: PreferCodec.VP9 },
          });
          this.sendProto(encodeMiscOption(opt));
        } else if (this.codecFallbackStage === 1 && this.codecSupport.vp8) {
          this.codecFallbackStage = 2;
          this.lastDiagnostic = '切换 VP8 解码…';
          this._updateStatBadge();
          const opt = encodeOptionMessage({
            imageQuality: this.quality,
            showRemoteCursor: BoolOption.Yes,
            disableAudio: BoolOption.Yes,
            customFps: this.fps,
            supportedDecoding: { h264: false, vp9: false, vp8: true, prefer: PreferCodec.VP8 },
          });
          this.sendProto(encodeMiscOption(opt));
        }
      }, 3000);
      toast('已连接 · 端到端加密');
      return;
    }

    if (msg.type === 'peer_info' && msg.peerInfo) {
      this._applyPeerInfo(msg.peerInfo);
      return;
    }

    if (msg.type === 'video_frame' && msg.codec && msg.frames?.length) {
      for (const f of msg.frames) {
        this.renderer?.pushFrame(msg.codec, f.data, f.key, f.pts);
      }
      return;
    }

    if (msg.type === 'test_delay') {
      if (!msg.fromClient) {
        this.sendProto(encodeTestDelay({ time: msg.time, fromClient: false, lastDelay: this.lastDelayMs }));
      } else {
        const now = BigInt(Date.now());
        const rtt = Number(now - msg.time);
        if (rtt >= 0 && rtt < 10000) {
          this.lastDelayMs = rtt;
          this._updateStatBadge();
        }
      }
      return;
    }

    if (msg.type === 'misc' && msg.closeReason) {
      this.disconnect(true, `远端已断开：${msg.closeReason}`);
    }
  }

  _applyPeerInfo(info) {
    this.displays = info.displays || [];
    this.currentDisplay = info.currentDisplay || 0;
    const d = this.displays[this.currentDisplay] || this.displays[0];
    if (d && d.width > 0 && d.height > 0) {
      this.displayOriginX = d.x || 0;
      this.displayOriginY = d.y || 0;
      this.displayWidth = d.width;
      this.displayHeight = d.height;
      this.cursorX = this.displayOriginX + d.width / 2;
      this.cursorY = this.displayOriginY + d.height / 2;
    }
    els.btnDisplay.hidden = this.displays.length <= 1;
    els.btnDisplay.textContent = `屏幕 ${this.currentDisplay + 1}`;
  }

  async _requestSameAccountTicket(targetId, challenge, salt) {
    try {
      const resp = await fetch(`${apiPrefix()}/api/same-account-auth/issue`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_id: targetId, challenge, salt }),
      });
      if (!resp.ok) return null;
      const body = await resp.json();
      if (body && body.allowed === true && typeof body.ticket === 'string' && body.ticket.trim()) {
        return body.ticket.trim();
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  async _sendPasswordLogin(password, hash) {
    const enc = new TextEncoder();
    const passHash = await sha256Bytes(concat(enc.encode(password), enc.encode(hash.salt || '')));
    const finalHash = await sha256Bytes(concat(passHash, enc.encode(hash.challenge || '')));
    this._sendLoginWithPasswordBytes(finalHash);
  }

  _sendLoginWithPasswordBytes(passwordBytes) {
    const option = encodeOptionMessage({
      imageQuality: this.quality,
      showRemoteCursor: BoolOption.Yes,
      disableAudio: BoolOption.Yes,
      customFps: this.fps,
      supportedDecoding: {
        h264: Boolean(this.codecSupport.h264),
        vp9: Boolean(this.codecSupport.vp9),
        vp8: Boolean(this.codecSupport.vp8),
        prefer: this.codecSupport.prefer,
      },
    });
    this.sendProto(encodeLoginRequest({
      username: this.peerId,
      passwordBytes,
      myId: 'web-controller',
      myName: 'LinkRemote Web',
      option,
      version: APP_VERSION,
      myPlatform: 'Web',
    }));
  }

  _promptPassword(reason) {
    els.passwordReason.textContent = reason;
    els.dialogPassword.value = '';
    if (!els.passwordDialog.open) els.passwordDialog.showModal();
    els.dialogPassword.focus();
  }

  _startKeepalive() {
    clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = setInterval(() => {
      if (this.loggedIn && this.relayWs?.readyState === WebSocket.OPEN) {
        this.sendProto(encodeTestDelay({ time: Date.now(), fromClient: true, lastDelay: this.lastDelayMs }));
      }
    }, 5000);
  }

  _updateStatBadge() {
    const parts = [];
    if (this.stats.codec) parts.push(this.stats.codec);
    if (this.stats.width && this.stats.height) parts.push(`${this.stats.width}×${this.stats.height}`);
    if (this.stats.fps) parts.push(`${this.stats.fps}fps`);
    if (!this.stats.fps && this.lastDiagnostic) parts.push(this.lastDiagnostic);
    if (this.lastDelayMs > 0) parts.push(`${this.lastDelayMs}ms`);
    els.tbStat.textContent = parts.length ? parts.join(' · ') : '等待画面…';
  }

  cleanupSession() {
    clearTimeout(this.reconnectTimer);
    clearInterval(this.keepaliveTimer);
    clearInterval(this.codecFallbackTimer);
    this.keepaliveTimer = null;
    this.codecFallbackTimer = null;
    if (this.relayWs) {
      const old = this.relayWs;
      this.relayWs = null;
      try { old.close(); } catch (_) {}
    }
    if (this.renderer) {
      this.renderer.destroy();
      this.renderer = null;
    }
  }

  async _loadHubSession() {
    try {
      const resp = await fetch(`${apiPrefix()}/api/currentUser`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!resp.ok) {
        this.user = null;
        this.devices = [];
        this._renderHub();
        return;
      }
      this.user = await resp.json();
      await this._loadHubDevices(false);
    } catch (_) {
      this.user = null;
      this._renderHub();
    }
  }

  async _loadHubDevices(silent = false) {
    if (!silent) els.hubRefreshBtn.disabled = true;
    try {
      const resp = await fetch(`${apiPrefix()}/api/peers`, { credentials: 'same-origin' });
      if (resp.status === 401) {
        this.user = null;
        this.devices = [];
        this._renderHub();
        return;
      }
      if (!resp.ok) return;
      const body = await resp.json();
      this.devices = Array.isArray(body.data) ? body.data : [];
      this._renderHub();
    } catch (_) {
    } finally {
      if (!silent) els.hubRefreshBtn.disabled = false;
    }
  }

  async _loadSessions() {
    els.sessionsMsg.hidden = true;
    els.sessionsList.textContent = '加载中…';
    try {
      const resp = await fetch(`${apiPrefix()}/api/sessions`, { credentials: 'same-origin' });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok || !Array.isArray(body.sessions)) {
        els.sessionsList.textContent = '';
        els.sessionsMsg.textContent = body.error || '加载会话失败';
        els.sessionsMsg.hidden = false;
        return;
      }
      els.sessionsList.replaceChildren();
      for (const s of body.sessions) {
        const row = document.createElement('div');
        row.className = 'session-item';
        const info = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = `${s.device_name || '浏览器/客户端'} · ${s.platform || '未知'}`;
        const meta = document.createElement('small');
        meta.textContent = s.is_current ? '当前会话' : `最近使用：${this._formatRelativeTime(s.last_seen_at)}`;
        info.append(name, meta);
        row.append(info);
        if (!s.is_current) {
          const kick = document.createElement('button');
          kick.type = 'button';
          kick.className = 'btn btn-danger-ghost btn-sm';
          kick.textContent = '退出';
          kick.addEventListener('click', async () => {
            const pwd = await openAppModal({
              title: '退出该登录会话',
              message: `请输入当前账号密码以退出「${s.device_name || '浏览器/客户端'}」：`,
              okText: '确认退出',
              danger: true,
              inputType: 'password',
              placeholder: '当前账号密码',
              maxLength: 512,
            });
            if (!pwd) return;
            const r = await fetch(`${apiPrefix()}/api/sessions/${encodeURIComponent(s.id)}/revoke`, {
              method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ password: pwd }),
            });
            const rb = await r.json().catch(() => ({}));
            if (!r.ok || rb.error) {
              els.sessionsMsg.textContent = rb.error || '操作失败';
              els.sessionsMsg.hidden = false;
            } else {
              this._loadSessions();
            }
          });
          row.append(kick);
        }
        els.sessionsList.append(row);
      }
    } catch (_) {
      els.sessionsList.textContent = '';
      els.sessionsMsg.textContent = '网络异常';
      els.sessionsMsg.hidden = false;
    }
  }

  _formatId(id) {
    const clean = String(id || '').replace(/\s+/g, '');
    return clean.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  _formatRelativeTime(iso) {
    if (!iso) return '未知';
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) return '未知';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 90) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    return `${Math.floor(diff / 86400)} 天前`;
  }

  _renderAvatarBox(el, avatar, fallbackText) {
    el.replaceChildren();
    if (avatar && avatar.startsWith('data:image/')) {
      const img = document.createElement('img');
      img.src = avatar;
      img.alt = '';
      img.style.width = '100%';
      img.style.height = '100%';
      img.style.borderRadius = '50%';
      img.style.objectFit = 'cover';
      el.append(img);
    } else {
      el.textContent = String(fallbackText || 'U').trim().slice(0, 1).toUpperCase();
    }
  }

  _renderHub() {
    const loggedIn = Boolean(this.user);
    if (loggedIn) {
      const label = this.user.display_name || (this.user.email || '账号').split('@')[0];
      const av = document.createElement('span');
      av.className = 'avatar-sm';
      this._renderAvatarBox(av, this.user.avatar || '', label);
      const tx = document.createElement('span');
      tx.textContent = label;
      els.hubAuthBtn.replaceChildren(av, tx);
    } else {
      els.hubAuthBtn.textContent = '登录';
    }
    els.hubLoginCta.hidden = loggedIn;
    els.deviceGrid.hidden = !loggedIn;
    els.hubSearch.hidden = !loggedIn;
    els.hubRefreshBtn.hidden = !loggedIn;
    els.onlinePill.hidden = !loggedIn;

    if (!loggedIn) {
      els.devicesSubtitle.textContent = '登录后自动显示账号下设备并实时更新在线状态，点一下即在本页控制。';
      return;
    }

    const q = (els.hubSearch.value || '').trim().toLowerCase();
    const controllable = this.devices.filter((d) => !d.controller_only && d.id);
    const onlineCount = controllable.filter((d) => d.online === true || d.status === 1).length;
    els.onlinePill.textContent = `${onlineCount} 台在线 / 共 ${controllable.length} 台`;
    els.devicesSubtitle.textContent = '在线状态每 20 秒自动刷新；点击「立即控制」直接在当前页面连接。';

    const list = q
      ? this.devices.filter((d) => {
          const info = d.info || {};
          return [d.id, info.device_name, info.os].some((v) => String(v || '').toLowerCase().includes(q));
        })
      : this.devices;

    els.deviceGrid.replaceChildren();
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-card';
      empty.textContent = q ? '没有匹配的设备。' : '暂无已绑定设备，在 Windows 或 Android 客户端登录同一账号即可出现在这里。';
      els.deviceGrid.append(empty);
      return;
    }

    for (const d of list) {
      const info = d.info || {};
      const os = String(info.os || '').toLowerCase();
      const isOnline = d.online === true || d.status === 1;
      const isSwitched = d.switched_account === true;
      const canCtrl = Boolean(d.id) && !d.controller_only && d.can_connect !== false;

      const card = document.createElement('article');
      card.className = isOnline ? 'device-card is-online' : (isSwitched ? 'device-card is-switched' : 'device-card');

      const top = document.createElement('div');
      top.className = 'card-top';

      const idWrap = document.createElement('div');
      idWrap.className = 'card-identity';

      const osBadge = document.createElement('div');
      osBadge.className = os.includes('android') ? 'os-badge android' : 'os-badge';
      osBadge.textContent = os.includes('android') ? 'AND' : (os.includes('ios') ? 'iOS' : 'WIN');

      const titleBox = document.createElement('div');
      titleBox.style.minWidth = '0';
      const titleRow = document.createElement('div');
      titleRow.className = 'card-title-row';
      const title = document.createElement('h3');
      title.className = 'card-title';
      title.textContent = info.device_name || d.id || '未命名设备';
      titleRow.append(title);
      const cleanId = String(d.id || '').replace(/\s+/g, '');
      const isSelf = d.is_self === true;
      if (isSelf) {
        const selfPill = document.createElement('span');
        selfPill.className = 'self-pill';
        selfPill.textContent = '本机';
        titleRow.append(selfPill);
      }
      const idLine = document.createElement('p');
      idLine.className = 'card-id';
      idLine.textContent = d.controller_only ? '仅控制端' : (d.id ? this._formatId(d.id) : 'ID 未就绪');
      titleBox.append(titleRow, idLine);
      idWrap.append(osBadge, titleBox);

      const state = document.createElement('span');
      state.className = isOnline ? 'state-badge online' : (isSwitched ? 'state-badge switched' : 'state-badge offline');
      state.textContent = d.controller_only ? '控制端' : (isOnline ? '在线' : (isSwitched ? '已换账号' : '离线'));
      top.append(idWrap, state);

      const meta = document.createElement('div');
      meta.className = 'card-meta';
      const osText = document.createElement('span');
      osText.textContent = info.os || '未知系统';
      const seenText = document.createElement('span');
      seenText.textContent = `最近心跳：${this._formatRelativeTime(d.last_login)}`;
      meta.append(osText, seenText);

      const switchedHint = isSwitched ? document.createElement('div') : null;
      if (switchedHint) {
        switchedHint.className = 'switched-hint';
        switchedHint.textContent = '已登录其他账号或已退出，免密连接已失效';
      }

      const actions = document.createElement('div');
      actions.className = 'card-actions';

      const ctrlBtn = document.createElement('button');
      ctrlBtn.type = 'button';
      ctrlBtn.className = isSelf ? 'btn btn-ghost btn-connect' : (isOnline ? 'btn btn-primary btn-connect' : 'btn btn-ghost btn-connect');
      ctrlBtn.textContent = isSelf ? '当前本机' : (isOnline ? '立即控制' : (isSwitched ? '输密连接' : '尝试连接'));
      ctrlBtn.disabled = !canCtrl || isSelf;
      ctrlBtn.addEventListener('click', () => {
        if (isSelf) return;
        els.peerId.value = d.id;
        this.quality = Number(els.qualitySelect.value) || ImageQuality.Best;
        this.fps = Number(els.fpsSelect.value) || 30;
        this.startConnect(cleanId, '');
      });

      const utilRow = document.createElement('div');
      utilRow.className = 'card-util-row';

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'util-btn';
      renameBtn.textContent = '重命名';
      renameBtn.addEventListener('click', async () => {
        const currentName = info.device_name || d.id || '';
        const nextName = await openAppModal({
          title: '重命名设备',
          message: `为设备 ${this._formatId(d.id)} 设置便于识别的备注名（留空恢复原名）：`,
          okText: '保存',
          inputType: 'text',
          inputValue: currentName,
          placeholder: '输入设备备注名',
          maxLength: 64,
        });
        if (nextName === null) return;
        try {
          const resp = await fetch(`${apiPrefix()}/api/peers/${encodeURIComponent(d.uuid)}/rename`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: nextName.trim() }),
          });
          const body = await resp.json().catch(() => ({}));
          if (!resp.ok || body.error) {
            setConnectStatus(body.error || '重命名失败', true);
            return;
          }
          await this._loadHubDevices(true);
          setConnectStatus('设备名称已更新');
        } catch (_) {
          setConnectStatus('重命名失败，请检查网络', true);
        }
      });

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'util-btn';
      copyBtn.textContent = '复制 ID';
      copyBtn.disabled = !d.id || d.controller_only;
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(d.id);
          setConnectStatus(`已复制设备 ID：${d.id}`);
        } catch (_) {}
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'util-btn danger';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        const ok = await openAppModal({
          title: '删除设备',
          message: `确定从「我的设备」中移除「${info.device_name || d.id}」？仅移除列表记录，不会退出账号。`,
          okText: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          const resp = await fetch(`${apiPrefix()}/api/peers/${encodeURIComponent(d.uuid)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
          });
          if (!resp.ok) {
            setConnectStatus('删除失败，请重试', true);
            return;
          }
          this.devices = this.devices.filter((item) => item.uuid !== d.uuid);
          this._renderHub();
          setConnectStatus('已删除该设备');
        } catch (_) {
          setConnectStatus('删除失败，请检查网络', true);
        }
      });

      utilRow.append(renameBtn, copyBtn, delBtn);
      actions.append(ctrlBtn, utilRow);
      card.append(top, meta);
      if (switchedHint) card.append(switchedHint);
      card.append(actions);
      els.deviceGrid.append(card);
    }
  }

  disconnect(userInitiated, statusMessage = '') {
    this.userDisconnected = userInitiated;
    this.loggedIn = false;
    this.cleanupSession();
    els.connectBtn.disabled = false;
    els.sessionScreen.hidden = true;
    els.connectScreen.hidden = false;
    els.overlay.hidden = true;
    if (statusMessage) setConnectStatus(statusMessage, !userInitiated);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new WebRemoteController();
});
