/**
 * LinkRemote Web Controller Engine
 * - Full NaCl E2E encryption matching src/client.rs byte-for-byte
 * - Same-account passwordless ticket auth via /remote/api/same-account-auth/issue
 * - Dynamic WebCodecs (H.264 -> VP9 -> VP8) decoding with crash/stall auto-recovery
 * - Mobile-first iPhone/HarmonyOS UX:
 *   * Always-visible SVG remote/virtual cursor + tap ripple + cursor recenter
 *   * Zero accidental auto-zoom; exact pinch-anchor zoom down to full-screen fit
 *   * Visible iOS-Safari-compatible IME composer bar (Chinese Pinyin/voice + live mode)
 *   * Fixed Ctrl/Alt hotkeys (chr field), atomic seq text, sticky modifiers, drag lock
 *   * Silent-disconnect watchdog, visibilitychange recovery, exponential auto-reconnect
 */

import {
  BoolOption,
  ControlKey,
  ImageQuality,
  MOUSE_BUTTON,
  MOUSE_TYPE,
  PreferCodec,
  decodeIdPk,
  decodeMessage,
  decodeRendezvousMessage,
  encodeClipboardText,
  encodeKeyEvent,
  encodeLoginRequest,
  encodeMiscCaptureDisplaysSet,
  encodeMiscOption,
  encodeMiscRefreshVideo,
  encodeMiscRefreshVideoDisplay,
  encodeMiscSwitchDisplay,
  encodeMouseEvent,
  encodeOptionMessage,
  encodePublicKey,
  encodePunchHoleRequest,
  encodeRequestRelay,
  encodeTestDelay,
} from './protocol.js?v=20270101a';
import { VideoRenderer, detectSupportedCodecs } from './codec.js?v=20270101a';

const RS_PUB_KEY_B64 = 'POeMIX6duM6t5p1AiisDAtnNl1Kgu0k2iuseDwLFeDA=';
const SAME_ACCOUNT_PREFIX = new TextEncoder().encode('LR_SAME_ACCT_V1:');
const APP_VERSION = '1.0.54';
const RECONNECT_DELAYS_MS = [1000, 2000, 3000, 5000, 8000, 12000];
const KEEPALIVE_INTERVAL_MS = 4000;
const DEAD_SOCKET_MS = 12000;
const VIDEO_STALL_REFRESH_MS = 15000;

const $ = (sel) => document.querySelector(sel);

const isMobileDevice = () =>
  Boolean(window.matchMedia?.('(pointer: coarse)').matches) ||
  /iPhone|iPad|iPod|Android|HarmonyOS|OpenHarmony|Mobile/i.test(navigator.userAgent || '');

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
  remoteCursor: $('#remote-cursor'),
  touchRipple: $('#touch-ripple'),
  overlay: $('#session-overlay'),
  overlayText: $('#overlay-text'),
  overlayActions: $('#overlay-actions'),
  btnOverlayReconnect: $('#btn-overlay-reconnect'),
  btnOverlayBack: $('#btn-overlay-back'),
  toast: $('#session-toast'),
  clipPill: $('#clip-pill'),
  toolbar: $('#toolbar'),
  tbToggle: $('#tb-toggle'),
  tbStat: $('#tb-stat'),
  tbStatText: $('#tb-stat-text'),
  directIme: $('#direct-ime'),
  moreMenu: $('#more-menu'),
  menuDetail: $('#menu-detail'),
  btnMore: $('#btn-more'),
  btnMode: $('#btn-mode'),
  btnModeLabel: $('#btn-mode-label'),
  btnKeyboard: $('#btn-keyboard'),
  btnShortcuts: $('#btn-shortcuts'),
  btnMousePod: $('#btn-mouse-pod'),
  btnDraftIme: $('#btn-draft-ime'),
  btnHideHud: $('#btn-hide-hud'),
  btnFit: $('#btn-fit'),
  btnZoomIn: $('#btn-zoom-in'),
  btnZoomOut: $('#btn-zoom-out'),
  btnCenterCursor: $('#btn-center-cursor'),
  mousePod: $('#mouse-pod'),
  mouseWheel: $('#mouse-wheel'),
  mousePodHandle: $('#mouse-pod-handle'),
  btnLeftClick: $('#btn-left-click'),
  btnRightClick: $('#btn-right-click'),
  btnDragLock: $('#btn-drag-lock'),
  btnScrollUp: $('#btn-scroll-up'),
  btnScrollDown: $('#btn-scroll-down'),
  btnDisplay: $('#btn-display'),
  btnClipboard: $('#btn-clipboard'),
  btnFullscreen: $('#btn-fullscreen'),
  btnRefresh: $('#btn-refresh'),
  btnDisconnect: $('#btn-disconnect'),
  btnBack: $('#btn-back'),
  bottomDock: $('#bottom-dock'),
  imeBar: $('#ime-bar'),
  imeInput: $('#ime-input'),
  imeSendBtn: $('#ime-send-btn'),
  imeCloseBtn: $('#ime-close-btn'),
  shortcutBar: $('#shortcut-bar'),
  btnImeDone: $('#btn-ime-done'),
  btnKbShortcutsExpand: $('#btn-kb-shortcuts-expand'),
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
  loginRemember: $('#login-remember'),
  loginError: $('#login-error'),
  loginCancel: $('#login-cancel'),
  loginSubmit: $('#login-submit'),
  hubQuickLogin: $('#hub-quick-login'),
  dialogQuickLogin: $('#dialog-quick-login'),
  profileDialog: $('#profile-dialog'),
  profileForm: $('#profile-form'),
  profileEmail: $('#profile-email'),
  profileAvatarPreview: $('#profile-avatar-preview'),
  profileAvatarFile: $('#profile-avatar-file'),
  profileAvatarClear: $('#profile-avatar-clear'),
  profileName: $('#profile-name'),
  profileError: $('#profile-error'),
  profileLogout: $('#profile-logout'),
  profileForget: $('#profile-forget'),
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
  passwordDialog: $('#password-dialog'),
  passwordForm: $('#password-form'),
  passwordReason: $('#password-reason'),
  dialogPassword: $('#dialog-password'),
  passwordCancel: $('#password-cancel'),
  clipboardDialog: $('#clipboard-dialog'),
  clipboardRemoteStatus: $('#clipboard-remote-status'),
  clipboardReadLocal: $('#clipboard-read-local'),
  clipboardCopyRemote: $('#clipboard-copy-remote'),
  clipboardText: $('#clipboard-text'),
  clipboardClose: $('#clipboard-close'),
  clipboardSend: $('#clipboard-send'),
  clipboardSendPaste: $('#clipboard-send-paste'),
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

function readStorage(key, fallback = null) {
  try { return localStorage.getItem(key) ?? fallback; } catch (_) { return fallback; }
}
function writeStorage(key, val) {
  try { localStorage.setItem(key, String(val)); } catch (_) {}
}

function toast(msg, ms = 2200) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

async function copyTextSafe(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {}
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) {}
  ta.remove();
  return ok;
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
  [ImageQuality.Low]: '流畅',
  [ImageQuality.Balanced]: '均衡',
  [ImageQuality.Best]: '超清',
};

const IME_SENTINEL = ' ';

const QUALITY_ORDER = [ImageQuality.Low, ImageQuality.Balanced, ImageQuality.Best];

class WebRemoteController {
  constructor() {
    this.isMobile = isMobileDevice();
    this.codecSupport = null;
    this.rsPubKey = b64ToBytes(RS_PUB_KEY_B64);
    this.peerId = '';
    this.password = '';

    const savedQ = Number(readStorage('lr_quality', '0'));
    const defaultQ = this.isMobile ? ImageQuality.Low : ImageQuality.Balanced;
    this.quality = QUALITY_ORDER.includes(savedQ) ? savedQ : defaultQ;
    const savedFps = Number(readStorage('lr_fps', '30'));
    this.fps = savedFps === 60 ? 60 : 30;

    this.userDisconnected = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.connectSeq = 0;
    this.wakeLock = null;

    this.relayWs = null;
    this.renderer = null;
    this.secretKey = null;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.decryptFailStreak = 0;
    this.encrypted = false;
    this.lastHash = null;
    this.triedSameAccount = false;
    this.loggedIn = false;
    this.keepaliveTimer = null;
    this.codecFallbackTimer = null;
    this.codecFallbackStage = 0;
    this.loginCompletedAt = 0;
    this.lastRecvAt = 0;
    this.lastFrameAt = 0;
    this.lastRefreshAt = 0;
    this.lastDiagnostic = '';
    this.lastDelayMs = 0;
    this.stats = { fps: 0, width: 0, height: 0, codec: '', software: false };

    this.displays = [];
    this.currentDisplay = 0;
    this.lastSwitchAt = 0;
    this.displayOriginX = 0;
    this.displayOriginY = 0;
    this.displayWidth = 1920;
    this.displayHeight = 1080;

    // Input & viewport state
    this.user = null;
    this.rememberedAccount = null;
    this.pendingAvatar = null;
    this.devices = [];
    this.hubPollTimer = null;

    const savedMode = readStorage('lr_mode', '');
    this.mode = (savedMode === 'touch' || savedMode === 'trackpad')
      ? savedMode
      : (this.isMobile ? 'trackpad' : 'touch');
    this.mousePodVisible = readStorage('lr_mouse_pod', this.isMobile ? '1' : '0') === '1';
    this.shortcutsPinned = false;
    this.kbShortcutsCollapsed = readStorage('lr_kb_sc_collapsed', '0') === '1';
    this.directImeOpen = false;
    this.hudHidden = false;
    this._hudIdleTimer = null;
    this.stickyMods = new Set();
    this.dragLocked = false;
    this.remoteClipboardText = '';
    this.lastPushedClipText = '';
    this.lastPushedClipAt = 0;
    this._clipPillTimer = null;

    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.fitMode = true;
    this.cursorX = 960;
    this.cursorY = 540;
    this.cursorVisible = this.mode === 'trackpad';
    this.lastLocalMoveSentAt = 0;

    this.isComposing = false;
    this.activePointers = new Map();
    this.pinchStart = null;
    this.wasMultiTouch = false;
    this.twoFingerMoved = false;
    this.longPressTimer = null;
    this.longPressFired = false;
    this.pointerStartPos = null;
    this.pointerMoved = false;
    this.mouseDownSent = false;
    this.lastTapTime = 0;
    this.lastTapPos = null;
    this.lastTrackpadPos = null;
    this.panStartPos = null;

    this._init();
  }

  async _init() {
    els.qualitySelect.value = String(this.quality);
    els.fpsSelect.value = String(this.fps);
    this._syncModeUI();
    this._syncQualityUI();
    this._syncMousePodUI();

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
      els.codecBadge.textContent = list.length ? `解码就绪: ${list.join('/')}` : '无可用解码器';
      if (!list.length) els.codecBadge.classList.add('warn');
    }

    this._bindUI();
    this._bindViewportEvents();
    this._bindKeyboardEvents();
    this._bindLifecycleEvents();
    this._syncVisualViewport();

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

  _syncModeUI() {
    els.btnModeLabel.textContent = this.mode === 'trackpad' ? '鼠' : '触';
    els.btnMode.classList.add('active');
    if (this.mode === 'trackpad') {
      this.cursorVisible = true;
    }
    this._updateCursorVisual();
  }

  _syncQualityUI() {
    els.moreMenu.querySelectorAll('[data-quality]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.quality) === this.quality);
    });
  }

  _syncMousePodUI() {
    const show = this.loggedIn && this.mousePodVisible && !this.hudHidden;
    els.mousePod.hidden = !show;
    els.btnMousePod?.classList.toggle('active', this.mousePodVisible);
    if (show) this._restoreMousePodPosition();
  }

  _restoreMousePodPosition() {
    const raw = readStorage('lr_mouse_pod_pos', '');
    if (!raw) {
      els.mousePod.style.left = '';
      els.mousePod.style.top = '';
      els.mousePod.style.right = '';
      els.mousePod.style.bottom = '';
      return;
    }
    try {
      const pos = JSON.parse(raw);
      if (typeof pos?.rx === 'number' && typeof pos?.ry === 'number') {
        const vw = els.sessionScreen.clientWidth || window.innerWidth;
        const vh = els.sessionScreen.clientHeight || window.innerHeight;
        const pw = els.mousePod.offsetWidth || 78;
        const ph = els.mousePod.offsetHeight || 128;
        const left = Math.max(6, Math.min(vw - pw - 6, pos.rx * vw));
        const top = Math.max(40, Math.min(vh - ph - 8, pos.ry * vh));
        els.mousePod.style.right = 'auto';
        els.mousePod.style.bottom = 'auto';
        els.mousePod.style.left = `${Math.round(left)}px`;
        els.mousePod.style.top = `${Math.round(top)}px`;
      }
    } catch (_) {}
  }

  _wakeHud() {
    els.sessionScreen.classList.remove('hud-idle');
    clearTimeout(this._hudIdleTimer);
    this._hudIdleTimer = setTimeout(() => {
      if (
        this.loggedIn &&
        els.moreMenu.hidden &&
        !this.directImeOpen &&
        els.imeBar.hidden &&
        !this.dragLocked &&
        !this.shortcutsPinned
      ) {
        els.sessionScreen.classList.add('hud-idle');
      }
    }, 4500);
  }

  _setMoreMenuOpen(open) {
    els.moreMenu.hidden = !open;
    els.btnMore.setAttribute('aria-expanded', open ? 'true' : 'false');
    els.btnMore.classList.toggle('active', open);
    if (open) {
      this._syncQualityUI();
      this._wakeHud();
    }
  }

  _syncShortcutVisibility() {
    const showBar = !this.hudHidden && (this.shortcutsPinned || (this.directImeOpen && !this.kbShortcutsCollapsed));
    const showExpandPill = !this.hudHidden && this.directImeOpen && this.kbShortcutsCollapsed && !this.shortcutsPinned;
    els.shortcutBar.hidden = !showBar;
    els.btnImeDone.hidden = !this.directImeOpen;
    if (els.btnKbShortcutsExpand) els.btnKbShortcutsExpand.hidden = !showExpandPill;
    els.btnShortcuts.classList.toggle('active', this.shortcutsPinned);
    this._syncDockInset();
  }

  _syncDockInset() {
    // Reserve exact height of shortcut bar / draft bar so the remote screen & cursor are NEVER covered!
    let dockH = 0;
    if (!this.hudHidden && (!els.shortcutBar.hidden || !els.imeBar.hidden)) {
      dockH = els.bottomDock.offsetHeight + 4;
    }
    els.sessionScreen.style.setProperty('--dock-h', `${dockH}px`);
    if (this.loggedIn) {
      if (this.fitMode) {
        this._applyFitTransform();
      } else {
        this._clampAndApplyTransform();
        if (this.directImeOpen) this._ensureCursorVisible();
      }
    }
  }

  _ensureCursorVisible() {
    const vh = els.viewport.clientHeight || window.innerHeight;
    const { sy } = this._cursorScreenPos();
    const margin = 28;
    if (sy > vh - margin) {
      this.offsetY -= (sy - (vh - margin));
      this._clampAndApplyTransform();
    } else if (sy < 44) {
      this.offsetY += (44 - sy);
      this._clampAndApplyTransform();
    }
  }

  _seedDirectIme() {
    els.directIme.value = IME_SENTINEL;
    try { els.directIme.setSelectionRange(IME_SENTINEL.length, IME_SENTINEL.length); } catch (_) {}
  }

  _openDirectIme() {
    this._setMoreMenuOpen(false);
    this._closeDraftBar();
    this.directImeOpen = true;
    els.sessionScreen.classList.add('kb-open');
    els.btnKeyboard.classList.add('active');
    this._syncShortcutVisibility();
    this._seedDirectIme();
    // Synchronous focus inside user tap gesture is mandatory for iOS Safari soft keyboard.
    els.directIme.focus({ preventScroll: true });
    this._seedDirectIme();
    this._wakeHud();
    this._syncVisualViewport();
  }

  _closeDirectIme() {
    this.directImeOpen = false;
    this.isComposing = false;
    els.sessionScreen.classList.remove('kb-open');
    els.btnKeyboard.classList.remove('active');
    if (document.activeElement === els.directIme) {
      els.directIme.blur();
    }
    this._syncShortcutVisibility();
    this._syncVisualViewport();
  }

  _closeDraftBar() {
    if (document.activeElement === els.imeInput) {
      els.imeInput.blur();
    }
    els.imeBar.hidden = true;
    els.btnDraftIme?.classList.remove('active');
    this._syncDockInset();
    this._syncVisualViewport();
  }

  _syncVisualViewport() {
    const vv = window.visualViewport;
    const h = vv ? Math.round(vv.height) : window.innerHeight;
    const t = vv ? Math.round(vv.offsetTop) : 0;
    const kbOpen = vv ? (window.innerHeight - vv.height > 120) : false;
    els.sessionScreen.style.setProperty('--vv-height', `${h}px`);
    els.sessionScreen.style.setProperty('--vv-top', `${t}px`);
    // Also ensure viewport dock inset updates after keyboard opens/resizes
    els.sessionScreen.style.setProperty('--kb-safe-bottom', kbOpen ? '0px' : 'var(--safe-bottom)');
    if (this.loggedIn) {
      if (this.fitMode) this._applyFitTransform();
      else {
        this._clampAndApplyTransform();
        if (this.directImeOpen || kbOpen) this._ensureCursorVisible();
      }
      if (!els.mousePod.hidden) this._restoreMousePodPosition();
    }
  }

  _bindLifecycleEvents() {
    window.addEventListener('resize', () => this._syncVisualViewport());
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', () => this._syncVisualViewport());
      window.visualViewport.addEventListener('scroll', () => this._syncVisualViewport());
    }

    // Block iOS Safari native pinch-zoom across the whole session screen
    for (const evtName of ['gesturestart', 'gesturechange', 'gestureend']) {
      els.sessionScreen.addEventListener(evtName, (e) => {
        e.preventDefault();
      }, { passive: false });
    }

    // Resume gracefully when iOS Safari returns from background / lock screen
    const onForeground = () => {
      if (this.userDisconnected || els.sessionScreen.hidden || !this.peerId) return;
      const wsOpen = this.relayWs && this.relayWs.readyState === WebSocket.OPEN;
      const silentMs = Date.now() - (this.lastRecvAt || 0);
      if (!wsOpen || !this.loggedIn || silentMs > 5000) {
        this.reconnectAttempt = 0;
        this._showOverlay('恢复连接中…', true);
        this.startConnect(this.peerId, this.password);
      } else {
        this.renderer?.forceRecover();
        this.sendProto(encodeMiscRefreshVideo());
        this.lastRefreshAt = Date.now();
        this._acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') onForeground();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) onForeground();
    });
    window.addEventListener('online', () => {
      if (!this.userDisconnected && !els.sessionScreen.hidden && this.peerId) {
        toast('网络已恢复，正在重连…');
        this.reconnectAttempt = 0;
        this.startConnect(this.peerId, this.password);
      }
    });
    window.addEventListener('offline', () => {
      if (!els.sessionScreen.hidden) {
        this._showOverlay('网络已断开，等待恢复…', true);
      }
    });
  }

  async _acquireWakeLock() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  }

  _releaseWakeLock() {
    if (this.wakeLock) {
      try { this.wakeLock.release(); } catch (_) {}
      this.wakeLock = null;
    }
  }

  _showOverlay(text, showActions = false) {
    els.overlayText.textContent = text;
    els.overlayActions.hidden = !showActions;
    els.overlay.hidden = false;
  }

  _hideOverlay() {
    els.overlay.hidden = true;
    els.overlayActions.hidden = true;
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
      this.quality = Number(els.qualitySelect.value) || this.quality;
      this.fps = Number(els.fpsSelect.value) === 60 ? 60 : 30;
      writeStorage('lr_quality', this.quality);
      writeStorage('lr_fps', this.fps);
      this.startConnect(id, els.peerPassword.value);
    });

    els.qualitySelect.addEventListener('change', () => {
      this.quality = Number(els.qualitySelect.value) || ImageQuality.Balanced;
      writeStorage('lr_quality', this.quality);
    });
    els.fpsSelect.addEventListener('change', () => {
      this.fps = Number(els.fpsSelect.value) === 60 ? 60 : 30;
      writeStorage('lr_fps', this.fps);
    });

    // Wake auto-dimmed HUD on any interaction inside session screen
    els.sessionScreen.addEventListener('pointerdown', (e) => {
      this._wakeHud();
      if (!els.moreMenu.hidden && !e.target.closest('#more-menu') && !e.target.closest('#btn-more') && !e.target.closest('#tb-stat')) {
        this._setMoreMenuOpen(false);
      }
    }, { passive: true });

    // Restore / hide HUD
    els.tbToggle.addEventListener('click', () => {
      this.hudHidden = false;
      els.tbToggle.hidden = true;
      els.toolbar.hidden = false;
      els.bottomDock.hidden = false;
      this._syncMousePodUI();
      this._syncShortcutVisibility();
      this._wakeHud();
    });
    els.btnHideHud.addEventListener('click', () => {
      this._setMoreMenuOpen(false);
      this.hudHidden = true;
      els.toolbar.hidden = true;
      els.bottomDock.hidden = true;
      els.tbToggle.hidden = false;
      this._syncMousePodUI();
      toast('已隐藏界面，点右上角 ⋯ 恢复', 1600);
    });

    // Status pill & More popover toggle
    els.tbStat.addEventListener('click', () => this._setMoreMenuOpen(els.moreMenu.hidden));
    els.btnMore.addEventListener('click', () => this._setMoreMenuOpen(els.moreMenu.hidden));

    els.btnOverlayReconnect.addEventListener('click', () => {
      if (!this.peerId) return;
      this.reconnectAttempt = 0;
      this._showOverlay('正在重新连接…', false);
      this.startConnect(this.peerId, this.password);
    });
    els.btnOverlayBack.addEventListener('click', () => {
      this.disconnect(true);
      if (this.user) this._loadHubDevices(true);
    });

    els.btnMode.addEventListener('click', () => {
      this.mode = this.mode === 'trackpad' ? 'touch' : 'trackpad';
      writeStorage('lr_mode', this.mode);
      this._syncModeUI();
      toast(this.mode === 'trackpad'
        ? '鼠标板：单指移光标，轻点左键'
        : '触控：轻点直达，缩放后可拖动');
    });

    // Direct-to-PC soft keyboard (no intermediate platform input box!)
    els.btnKeyboard.addEventListener('click', () => {
      if (this.directImeOpen) {
        this._closeDirectIme();
      } else {
        this._openDirectIme();
      }
    });
    // "收起" ONLY collapses the shortcut bar while KEEPING the iPhone soft keyboard open!
    // (Use the top `键` button or iOS keyboard `✓` to dismiss the keyboard itself.)
    els.btnImeDone.addEventListener('pointerdown', (e) => {
      if (this.directImeOpen) e.preventDefault();
    });
    els.btnImeDone.addEventListener('click', () => {
      this.kbShortcutsCollapsed = true;
      this.shortcutsPinned = false;
      writeStorage('lr_kb_sc_collapsed', '1');
      this._syncShortcutVisibility();
      if (this.directImeOpen && document.activeElement !== els.directIme) {
        els.directIme.focus({ preventScroll: true });
        this._seedDirectIme();
      }
      toast('已收起快捷栏，可继续打字；点右下「快捷」展开', 1400);
    });
    els.btnKbShortcutsExpand?.addEventListener('pointerdown', (e) => {
      if (this.directImeOpen) e.preventDefault();
    });
    els.btnKbShortcutsExpand?.addEventListener('click', () => {
      this.kbShortcutsCollapsed = false;
      writeStorage('lr_kb_sc_collapsed', '0');
      this._syncShortcutVisibility();
      if (this.directImeOpen && document.activeElement !== els.directIme) {
        els.directIme.focus({ preventScroll: true });
        this._seedDirectIme();
      }
    });

    // Optional Draft IME box (inside More menu, fallback for exotic IMEs)
    els.btnDraftIme.addEventListener('click', () => {
      this._setMoreMenuOpen(false);
      this._closeDirectIme();
      els.imeBar.hidden = false;
      els.btnDraftIme.classList.add('active');
      els.imeInput.focus({ preventScroll: true });
      this._syncDockInset();
      this._syncVisualViewport();
    });
    els.imeBar.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = els.imeInput.value;
      if (text) {
        this._sendText(text);
        els.imeInput.value = '';
        toast(`已发送：${text.slice(0, 12)}${text.length > 12 ? '…' : ''}`, 1000);
      } else {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Return }));
        toast('已发送回车', 800);
      }
      els.imeInput.focus({ preventScroll: true });
    });
    els.imeCloseBtn.addEventListener('click', () => this._closeDraftBar());

    els.btnShortcuts.addEventListener('click', () => {
      this.shortcutsPinned = !this.shortcutsPinned;
      this._setMoreMenuOpen(false);
      this._syncShortcutVisibility();
    });

    els.btnMousePod.addEventListener('click', () => {
      this.mousePodVisible = !this.mousePodVisible;
      writeStorage('lr_mouse_pod', this.mousePodVisible ? '1' : '0');
      this._syncMousePodUI();
      this._setMoreMenuOpen(false);
      toast(this.mousePodVisible ? '已显示虚拟鼠标' : '已隐藏虚拟鼠标', 1000);
    });

    // Zoom & cursor controls (100% = full-screen fit!)
    els.btnFit.addEventListener('click', () => {
      if (this.fitMode) {
        const target = Math.min(this._maxScale(), this._fitScale() * 2.2);
        const vp = this._cursorScreenPos();
        const rect = els.viewport.getBoundingClientRect();
        this._zoomAround(target, rect.left + vp.sx, rect.top + vp.sy);
      } else {
        this.fitMode = true;
        this._applyFitTransform();
      }
    });
    els.btnZoomIn.addEventListener('click', () => {
      const rect = els.viewport.getBoundingClientRect();
      this._zoomAround(this.scale * 1.35, rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    els.btnZoomOut.addEventListener('click', () => {
      const rect = els.viewport.getBoundingClientRect();
      this._zoomAround(this.scale / 1.35, rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    els.btnCenterCursor.addEventListener('click', () => {
      this._setMoreMenuOpen(false);
      this._centerOnCursor();
    });

    // Quality segmented selector inside More menu
    els.moreMenu.querySelectorAll('[data-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = Number(btn.dataset.quality);
        if (!QUALITY_ORDER.includes(q)) return;
        this.quality = q;
        writeStorage('lr_quality', q);
        els.qualitySelect.value = String(q);
        this._syncQualityUI();
        this._sendOptionUpdate();
        toast(`画质：${QUALITY_LABELS[q]}`, 1000);
      });
    });

    // Miniature Mouse Pod: Left / Right tactile halves
    const flashBtn = (el) => {
      el.classList.add('flash');
      clearTimeout(el._ft);
      el._ft = setTimeout(() => el.classList.remove('flash'), 140);
    };
    els.btnLeftClick.addEventListener('click', () => {
      flashBtn(els.btnLeftClick);
      if (this.dragLocked) {
        this._setDragLock(false);
        return;
      }
      const rx = Math.round(this.cursorX);
      const ry = Math.round(this.cursorY);
      this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.LEFT, rx, ry);
      this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.LEFT, rx, ry);
      const pos = this._cursorScreenPos();
      this._showRipple(pos.sx, pos.sy, 'left');
    });
    els.btnRightClick.addEventListener('click', () => {
      flashBtn(els.btnRightClick);
      const rx = Math.round(this.cursorX);
      const ry = Math.round(this.cursorY);
      this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.RIGHT, rx, ry);
      this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.RIGHT, rx, ry);
      const pos = this._cursorScreenPos();
      this._showRipple(pos.sx, pos.sy, 'right');
      toast('右键', 650);
    });
    els.btnDragLock.addEventListener('click', () => this._setDragLock(!this.dragLocked));

    // Scroll wheel: tap ▲/▼ OR slide finger up/down smoothly across the wheel slot!
    let wheelDrag = null;
    els.mouseWheel.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { els.mouseWheel.setPointerCapture?.(e.pointerId); } catch (_) {}
      wheelDrag = {
        pointerId: e.pointerId,
        startY: e.clientY,
        lastY: e.clientY,
        accum: 0,
        moved: false,
        target: e.target,
      };
      els.mouseWheel.classList.add('is-scrolling');
    });
    els.mouseWheel.addEventListener('pointermove', (e) => {
      if (!wheelDrag || wheelDrag.pointerId !== e.pointerId) return;
      e.preventDefault();
      const dy = e.clientY - wheelDrag.lastY;
      wheelDrag.lastY = e.clientY;
      if (Math.abs(e.clientY - wheelDrag.startY) >= 6) wheelDrag.moved = true;
      if (wheelDrag.moved) {
        wheelDrag.accum += dy;
        while (Math.abs(wheelDrag.accum) >= 14) {
          // Slide finger down toward user -> scroll page down (-1), slide up -> scroll up (+1)
          const step = wheelDrag.accum > 0 ? -1 : 1;
          this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, step);
          wheelDrag.accum += wheelDrag.accum > 0 ? -14 : 14;
        }
      }
    });
    const endWheel = (e) => {
      if (!wheelDrag || wheelDrag.pointerId !== e.pointerId) return;
      const w = wheelDrag;
      wheelDrag = null;
      els.mouseWheel.classList.remove('is-scrolling');
      if (!w.moved && e.type !== 'pointercancel') {
        if (w.target.closest('#btn-scroll-up')) {
          this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, 2);
        } else if (w.target.closest('#btn-scroll-down')) {
          this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, -2);
        }
      }
    };
    els.mouseWheel.addEventListener('pointerup', endWheel);
    els.mouseWheel.addEventListener('pointercancel', endWheel);

    // Prevent double wheel dispatch on native button click (wheel pointerup already handled it)
    els.btnScrollUp.addEventListener('click', (e) => {
      if (e.detail === 0) this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, 2);
    });
    els.btnScrollDown.addEventListener('click', (e) => {
      if (e.detail === 0) this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, -2);
    });

    // Draggable mouse pod handle (double-tap resets to bottom-right)
    let podDrag = null;
    els.mousePodHandle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { els.mousePodHandle.setPointerCapture?.(e.pointerId); } catch (_) {}
      const rect = els.mousePod.getBoundingClientRect();
      const sRect = els.sessionScreen.getBoundingClientRect();
      podDrag = {
        pointerId: e.pointerId,
        dx: e.clientX - rect.left,
        dy: e.clientY - rect.top,
        sRect,
        pw: rect.width,
        ph: rect.height,
        moved: false,
      };
    });
    els.mousePodHandle.addEventListener('pointermove', (e) => {
      if (!podDrag || podDrag.pointerId !== e.pointerId) return;
      e.preventDefault();
      podDrag.moved = true;
      const vw = podDrag.sRect.width || window.innerWidth;
      const vh = podDrag.sRect.height || window.innerHeight;
      const left = Math.max(6, Math.min(vw - podDrag.pw - 6, e.clientX - podDrag.sRect.left - podDrag.dx));
      const top = Math.max(40, Math.min(vh - podDrag.ph - 8, e.clientY - podDrag.sRect.top - podDrag.dy));
      els.mousePod.style.right = 'auto';
      els.mousePod.style.bottom = 'auto';
      els.mousePod.style.left = `${Math.round(left)}px`;
      els.mousePod.style.top = `${Math.round(top)}px`;
      podDrag.lastLeft = left;
      podDrag.lastTop = top;
    });
    const endPodDrag = (e) => {
      if (!podDrag || podDrag.pointerId !== e.pointerId) return;
      if (podDrag.moved && typeof podDrag.lastLeft === 'number') {
        const vw = podDrag.sRect.width || window.innerWidth;
        const vh = podDrag.sRect.height || window.innerHeight;
        writeStorage('lr_mouse_pod_pos', JSON.stringify({
          rx: +(podDrag.lastLeft / vw).toFixed(4),
          ry: +(podDrag.lastTop / vh).toFixed(4),
        }));
      }
      podDrag = null;
    };
    els.mousePodHandle.addEventListener('pointerup', endPodDrag);
    els.mousePodHandle.addEventListener('pointercancel', endPodDrag);
    els.mousePodHandle.addEventListener('dblclick', () => {
      try { localStorage.removeItem('lr_mouse_pod_pos'); } catch (_) {}
      this._restoreMousePodPosition();
      toast('鼠标器已复位', 900);
    });

    els.btnDisplay.addEventListener('click', () => {
      if (this.displays.length <= 1) return;
      const next = (this.currentDisplay + 1) % this.displays.length;
      this.currentDisplay = next;
      this.lastSwitchAt = Date.now();
      const d = this.displays[next];
      this.displayOriginX = d.x || 0;
      this.displayOriginY = d.y || 0;
      this.displayWidth = d.width || this.displayWidth;
      this.displayHeight = d.height || this.displayHeight;
      this.cursorX = this.displayOriginX + this.displayWidth / 2;
      this.cursorY = this.displayOriginY + this.displayHeight / 2;
      els.btnDisplay.textContent = `屏幕 ${next + 1}/${this.displays.length}`;
      // Do NOT pass display width/height to SwitchDisplay (triggers host resolution change).
      // Send CaptureDisplays { set: [next] } immediately because LinkRemote 1.0.x maps to
      // multi_ui_session protocol (>=1.2.4), where SwitchDisplay alone keeps old monitor subscribed!
      this.sendProto(encodeMiscSwitchDisplay(next, 0, 0));
      this.sendProto(encodeMiscCaptureDisplaysSet([next]));
      this.sendProto(encodeMiscRefreshVideoDisplay(next));
      this.renderer?.reset();
      if (this.fitMode) this._applyFitTransform();
      else this._clampAndApplyTransform();
      toast(`已切换到屏幕 ${next + 1}/${this.displays.length}`);
    });

    els.btnClipboard.addEventListener('click', () => {
      this._setMoreMenuOpen(false);
      this._syncClipboardDialogUI();
      els.clipboardDialog.showModal();
      els.clipboardText.focus();
    });
    els.clipPill?.addEventListener('click', async () => {
      if (!this.remoteClipboardText) return;
      const ok = await copyTextSafe(this.remoteClipboardText);
      els.clipPill.hidden = true;
      toast(ok ? '已复制到本机剪贴板，可切到其他应用粘贴' : '复制失败，请点 ⋯ → 剪贴板手动复制', ok ? 1800 : 2200);
    });
    els.clipboardReadLocal?.addEventListener('click', async () => {
      if (!navigator.clipboard?.readText) {
        toast('请直接在文本框长按粘贴', 1600);
        els.clipboardText.focus();
        return;
      }
      try {
        const txt = await navigator.clipboard.readText();
        if (txt) {
          els.clipboardText.value = txt;
          toast('已读取本机剪贴板', 1100);
        } else {
          toast('本机剪贴板为空', 1100);
        }
      } catch (_) {
        toast('浏览器未允许自动读取，请在框内长按粘贴', 1800);
        els.clipboardText.focus();
      }
    });
    els.clipboardCopyRemote?.addEventListener('click', async () => {
      if (!this.remoteClipboardText) return;
      const ok = await copyTextSafe(this.remoteClipboardText);
      toast(ok ? '已复制电脑剪贴板到本机' : '复制失败，请长按手动选择', 1600);
    });
    els.clipboardClose.addEventListener('click', () => els.clipboardDialog.close());
    els.clipboardSend.addEventListener('click', () => {
      const text = els.clipboardText.value;
      if (text) {
        this._pushClipboardToHost(text);
        toast('已发送到远程剪贴板', 1300);
      }
      els.clipboardDialog.close();
    });
    els.clipboardSendPaste?.addEventListener('click', () => {
      const text = els.clipboardText.value;
      els.clipboardDialog.close();
      if (text) {
        this._pushClipboardToHost(text);
        setTimeout(() => {
          this.sendProto(encodeKeyEvent({ press: true, chr: 'v'.charCodeAt(0), modifiers: [ControlKey.Control] }));
        }, 90);
        toast('已同步并发送粘贴', 1200);
      }
    });

    els.btnFullscreen.addEventListener('click', () => {
      this._setMoreMenuOpen(false);
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {
          toast('iPhone 可点分享→添加到主屏幕全屏使用', 2600);
        });
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    els.btnRefresh.addEventListener('click', () => {
      this._setMoreMenuOpen(false);
      this.renderer?.forceRecover();
      this.sendProto(encodeMiscRefreshVideo());
      this.lastRefreshAt = Date.now();
      toast('已请求刷新画面');
    });

    els.btnDisconnect.addEventListener('click', () => this.disconnect(true));
    els.btnBack.addEventListener('click', () => {
      this.disconnect(true);
      if (this.user) this._loadHubDevices(true);
    });

    const openLogin = () => {
      els.loginError.hidden = true;
      els.loginPassword.value = '';
      // Pre-fill most recent saved email so iOS Safari / Chrome Password AutoFill matches immediately.
      const savedEmail = this.rememberedAccount?.email || this._getLastSavedEmail();
      if (savedEmail && !els.loginEmail.value) {
        els.loginEmail.value = savedEmail;
      }
      if (els.loginRemember) els.loginRemember.checked = true;
      this._renderQuickLoginCards();
      els.loginDialog.showModal();
      if (els.loginEmail.value) els.loginPassword.focus();
      else els.loginEmail.focus();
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
        await fetch(`${apiPrefix()}/api/web/logout`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ forget_device: false }),
        });
      } catch (_) {}
      els.profileDialog.close();
      this.user = null;
      this.devices = [];
      await this._loadRememberedAccount();
      this._renderHub();
    });
    els.profileForget?.addEventListener('click', async () => {
      try {
        await fetch(`${apiPrefix()}/api/web/logout`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ forget_device: true }),
        });
      } catch (_) {}
      this._clearSavedAccounts();
      this.rememberedAccount = null;
      els.profileDialog.close();
      this.user = null;
      this.devices = [];
      this._renderQuickLoginCards();
      this._renderHub();
      setConnectStatus('已退出并清除本机快捷登录记录');
    });

    // Dialog close helpers
    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => document.getElementById(btn.dataset.closeDialog)?.close());
    });

    // Auth modal tabs
    document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.authTab;
        document.querySelectorAll('[data-auth-tab]').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('[data-auth-pane]').forEach((p) => { p.hidden = p.dataset.authPane !== target; });
      });
    });

    // Profile modal tabs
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
          body: JSON.stringify({
            username: els.regEmail.value.trim(),
            code: els.regCode.value.trim(),
            password: els.regPwd.value,
            remember_device: true,
          }),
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
      const username = els.loginEmail.value.trim();
      const password = els.loginPassword.value;
      const rememberDevice = els.loginRemember ? els.loginRemember.checked : true;
      try {
        const resp = await fetch(`${apiPrefix()}/api/web/login`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username,
            password,
            remember_device: rememberDevice,
          }),
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || body.error) {
          els.loginError.textContent = body.error || `登录失败 (${resp.status})`;
          els.loginError.hidden = false;
          return;
        }
        if (rememberDevice && body.user) {
          this._saveAccountMeta(body.user);
        } else if (!rememberDevice) {
          this._clearSavedAccounts();
          this.rememberedAccount = null;
        }
        // Let supported browsers (Chrome/Edge) persist credentials via Password Manager cleanly.
        if (window.PasswordCredential && navigator.credentials?.store) {
          try {
            const cred = new window.PasswordCredential({
              id: username,
              password,
              name: body.user?.display_name || username,
            });
            await navigator.credentials.store(cred);
          } catch (_) {}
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

    // Keep iOS soft keyboard open when tapping shortcut chips or collapse button
    els.shortcutBar.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('button');
      if (btn && this.directImeOpen) {
        e.preventDefault();
      }
    });
    // Shortcut bar with sticky modifiers + fixed chr-based hotkeys
    els.shortcutBar.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn === els.btnImeDone) return;
      const mod = btn.dataset.mod;
      if (mod) {
        if (this.stickyMods.has(mod)) {
          this.stickyMods.delete(mod);
          btn.classList.remove('active');
        } else {
          this.stickyMods.add(mod);
          btn.classList.add('active');
        }
        return;
      }
      const key = btn.dataset.key;
      const combo = btn.dataset.combo;
      const mods = this._consumeStickyModifiers();
      if (key) {
        const ck = key === 'Esc' ? ControlKey.Escape
          : key === 'Win' ? ControlKey.Meta
          : ControlKey[key];
        if (ck) {
          this.sendProto(encodeKeyEvent({ press: true, controlKey: ck, modifiers: mods }));
          toast(`已发送 ${btn.textContent}`, 900);
        }
      } else if (combo === 'Alt+Tab') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Tab, modifiers: [ControlKey.Alt] }));
        toast('已发送 Alt+Tab', 900);
      } else if (combo === 'Alt+F4') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.F4, modifiers: [ControlKey.Alt] }));
        toast('已发送 Alt+F4', 900);
      } else if (combo === 'Ctrl+V') {
        this._syncLocalClipboardAndPaste();
      } else if (combo && combo.startsWith('Ctrl+')) {
        // Must use chr (field 4) so Windows triggers real Ctrl+key shortcut instead of KEYEVENTF_UNICODE.
        const ch = combo.slice(5).toLowerCase();
        this.sendProto(encodeKeyEvent({ press: true, chr: ch.charCodeAt(0), modifiers: [ControlKey.Control] }));
        toast(`已发送 ${combo}`, 900);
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

  _consumeStickyModifiers() {
    const out = [];
    for (const m of this.stickyMods) {
      if (ControlKey[m]) out.push(ControlKey[m]);
    }
    this.stickyMods.clear();
    els.shortcutBar.querySelectorAll('.key-mod.active').forEach((b) => b.classList.remove('active'));
    return out;
  }

  _setDragLock(locked) {
    if (this.dragLocked === locked) return;
    this.dragLocked = locked;
    els.btnDragLock.classList.toggle('active', locked);
    const rx = Math.round(this.cursorX);
    const ry = Math.round(this.cursorY);
    if (locked) {
      this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.LEFT, rx, ry);
      toast('拖选已按住，移动鼠标即可拖动，再点松开', 1800);
    } else {
      this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.LEFT, rx, ry);
      toast('已松开拖选', 900);
    }
  }

  _bindViewportEvents() {
    const vp = els.viewport;
    vp.addEventListener('contextmenu', (e) => e.preventDefault());
    vp.addEventListener('dblclick', (e) => e.preventDefault());
    // Prevent iOS Safari native double-tap zoom, pull-to-refresh, and rubber-banding
    vp.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    vp.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this.loggedIn) return;
      const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
      this._setCursorPos(rx, ry, false);
      const stepY = e.deltaY === 0 ? 0 : (e.deltaY > 0 ? -1 : 1);
      const stepX = e.deltaX === 0 ? 0 : (e.deltaX > 0 ? -1 : 1);
      // Note: Windows input_service multiplies MOUSE_TYPE_WHEEL delta by WHEEL_DELTA (120).
      if (stepY !== 0 || stepX !== 0) {
        this.sendMouse(MOUSE_TYPE.WHEEL, 0, stepX, stepY);
      } else {
        this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
      }
    }, { passive: false });

    vp.addEventListener('pointerdown', (e) => {
      if (!this.loggedIn) return;
      try { vp.setPointerCapture?.(e.pointerId); } catch (_) {}

      // Desktop mouse
      if (e.pointerType === 'mouse') {
        const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
        this._setCursorPos(rx, ry, true);
        const btn = e.button === 2 ? MOUSE_BUTTON.RIGHT : e.button === 1 ? MOUSE_BUTTON.WHEEL : MOUSE_BUTTON.LEFT;
        this.sendMouse(MOUSE_TYPE.DOWN, btn, rx, ry);
        this.mouseDownSent = true;
        return;
      }

      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 2) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
        this.wasMultiTouch = true;
        this.twoFingerMoved = false;
        const dist = this._pinchDist();
        const mid = this._pinchMid();
        this.pinchStart = {
          dist: Math.max(10, dist),
          mid,
          scale: this.scale,
          offsetX: this.offsetX,
          offsetY: this.offsetY,
          lastMidY: mid.y,
          lastMidX: mid.x,
          scrollAccumY: 0,
          scrollAccumX: 0,
          isPinching: false,
          isScrolling: false,
        };
        return;
      }

      if (this.activePointers.size === 1) {
        this.wasMultiTouch = false;
        this.pointerStartPos = { x: e.clientX, y: e.clientY };
        this.lastTrackpadPos = { x: e.clientX, y: e.clientY };
        this.panStartPos = { x: e.clientX, y: e.clientY, offsetX: this.offsetX, offsetY: this.offsetY };
        this.pointerMoved = false;
        this.longPressFired = false;

        this.longPressTimer = setTimeout(() => {
          if (!this.pointerMoved && !this.wasMultiTouch && this.activePointers.size === 1) {
            this.longPressFired = true;
            const target = this.mode === 'trackpad'
              ? { rx: Math.round(this.cursorX), ry: Math.round(this.cursorY) }
              : this._clientToRemote(e.clientX, e.clientY);
            this._setCursorPos(target.rx, target.ry, true);
            this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.RIGHT, target.rx, target.ry);
            this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.RIGHT, target.rx, target.ry);
            const sp = this._cursorScreenPos();
            this._showRipple(sp.sx, sp.sy, 'right');
            toast('右键点击', 800);
          }
        }, 520);
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!this.loggedIn) return;
      if (e.pointerType === 'mouse') {
        const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
        this._setCursorPos(rx, ry, true);
        this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
        return;
      }
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 2 && this.pinchStart) {
        const dist = Math.max(10, this._pinchDist());
        const mid = this._pinchMid();
        const ps = this.pinchStart;
        const moveFromStart = Math.hypot(mid.x - ps.mid.x, mid.y - ps.mid.y);
        const ratio = dist / ps.dist;
        if (moveFromStart > 8 || Math.abs(ratio - 1) > 0.04) {
          this.twoFingerMoved = true;
        }

        if (!ps.isScrolling && (ps.isPinching || Math.abs(ratio - 1) > 0.045)) {
          ps.isPinching = true;
          const rect = vp.getBoundingClientRect();
          const minS = this._minScale();
          const maxS = this._maxScale();
          const targetScale = Math.max(minS, Math.min(maxS, ps.scale * ratio));
          if (targetScale <= minS * 1.03) {
            this.fitMode = true;
            this._applyFitTransform();
          } else {
            this.fitMode = false;
            const anchorX = ps.mid.x - rect.left;
            const anchorY = ps.mid.y - rect.top;
            const curX = mid.x - rect.left;
            const curY = mid.y - rect.top;
            const contentX = (anchorX - ps.offsetX) / ps.scale;
            const contentY = (anchorY - ps.offsetY) / ps.scale;
            this.scale = targetScale;
            this.offsetX = curX - contentX * targetScale;
            this.offsetY = curY - contentY * targetScale;
            this._clampAndApplyTransform();
          }
        } else if (!ps.isPinching && moveFromStart > 16) {
          ps.isScrolling = true;
          ps.scrollAccumY += (mid.y - ps.lastMidY);
          ps.scrollAccumX += (mid.x - ps.lastMidX);
          while (Math.abs(ps.scrollAccumY) >= 28) {
            const dir = ps.scrollAccumY > 0 ? 1 : -1;
            this.sendMouse(MOUSE_TYPE.WHEEL, 0, 0, dir);
            ps.scrollAccumY -= dir * 28;
          }
          while (Math.abs(ps.scrollAccumX) >= 36) {
            const dir = ps.scrollAccumX > 0 ? 1 : -1;
            this.sendMouse(MOUSE_TYPE.WHEEL, 0, dir, 0);
            ps.scrollAccumX -= dir * 36;
          }
        }
        ps.lastMidY = mid.y;
        ps.lastMidX = mid.x;
        return;
      }

      if (this.activePointers.size === 1 && !this.wasMultiTouch && this.pointerStartPos) {
        const moved = Math.hypot(e.clientX - this.pointerStartPos.x, e.clientY - this.pointerStartPos.y);
        if (moved > 8) {
          this.pointerMoved = true;
          clearTimeout(this.longPressTimer);
          this.longPressTimer = null;
        }
        if (this.mode === 'trackpad' && this.lastTrackpadPos) {
          // Adaptive sensitivity scaled cleanly to current display vs viewport size
          const gain = Math.max(1.3, Math.min(2.6, 0.55 / Math.max(0.08, this.scale)));
          const dx = (e.clientX - this.lastTrackpadPos.x) * gain;
          const dy = (e.clientY - this.lastTrackpadPos.y) * gain;
          const nx = Math.max(this.displayOriginX, Math.min(this.displayOriginX + this.displayWidth - 1, this.cursorX + dx));
          const ny = Math.max(this.displayOriginY, Math.min(this.displayOriginY + this.displayHeight - 1, this.cursorY + dy));
          this._setCursorPos(nx, ny, true);
          this.sendMouse(MOUSE_TYPE.MOVE, 0, Math.round(nx), Math.round(ny));
          this.lastTrackpadPos = { x: e.clientX, y: e.clientY };
        } else if (this.mode === 'touch' && this.pointerMoved) {
          if (this.dragLocked) {
            const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
            this._setCursorPos(rx, ry, true);
            this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
          } else if (this.scale > this._minScale() * 1.04 && this.panStartPos) {
            // Zoomed-in direct touch pan — never accidentally drags desktop icons!
            this.offsetX = this.panStartPos.offsetX + (e.clientX - this.panStartPos.x);
            this.offsetY = this.panStartPos.offsetY + (e.clientY - this.panStartPos.y);
            this._clampAndApplyTransform();
          } else {
            // At fit scale in touch mode, dragging glides cursor cleanly for aiming!
            const { rx, ry } = this._clientToRemote(e.clientX, e.clientY);
            this._setCursorPos(rx, ry, true);
            this.sendMouse(MOUSE_TYPE.MOVE, 0, rx, ry);
          }
        }
      }
    });

    const endPointer = (e) => {
      if (!this.loggedIn) return;
      const isCancel = e.type === 'pointercancel';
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

      if (!isCancel) {
        if (this.activePointers.size === 2 && !this.twoFingerMoved) {
          const mid = this._pinchMid();
          const { rx, ry } = this.mode === 'trackpad'
            ? { rx: Math.round(this.cursorX), ry: Math.round(this.cursorY) }
            : this._clientToRemote(mid.x, mid.y);
          this._setCursorPos(rx, ry, true);
          this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.RIGHT, rx, ry);
          this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.RIGHT, rx, ry);
          const sp = this._cursorScreenPos();
          this._showRipple(sp.sx, sp.sy, 'right');
          toast('双指右键', 800);
        } else if (this.activePointers.size === 1 && !this.wasMultiTouch) {
          if (!this.pointerMoved && !this.longPressFired) {
            const target = this.mode === 'trackpad'
              ? { rx: Math.round(this.cursorX), ry: Math.round(this.cursorY) }
              : this._clientToRemote(e.clientX, e.clientY);
            this._setCursorPos(target.rx, target.ry, true);
            const now = Date.now();
            const isDouble = Boolean(
              this.lastTapPos &&
              now - this.lastTapTime < 300 &&
              Math.hypot(e.clientX - this.lastTapPos.x, e.clientY - this.lastTapPos.y) < 34
            );
            this.sendMouse(MOUSE_TYPE.DOWN, MOUSE_BUTTON.LEFT, target.rx, target.ry);
            this.sendMouse(MOUSE_TYPE.UP, MOUSE_BUTTON.LEFT, target.rx, target.ry);
            const sp = this._cursorScreenPos();
            this._showRipple(sp.sx, sp.sy, isDouble ? 'double' : 'left');
            if (isDouble) {
              this.lastTapTime = 0;
              this.lastTapPos = null;
            } else {
              this.lastTapTime = now;
              this.lastTapPos = { x: e.clientX, y: e.clientY };
            }
          }
        }
      }

      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.pinchStart = null;
      }
      if (this.activePointers.size === 0) {
        this.wasMultiTouch = false;
        this.twoFingerMoved = false;
        this.pointerStartPos = null;
        this.lastTrackpadPos = null;
        this.panStartPos = null;
      }
    };

    vp.addEventListener('pointerup', endPointer);
    vp.addEventListener('pointercancel', endPointer);
  }

  _bindKeyboardEvents() {
    const specialMap = {
      Escape: ControlKey.Escape,
      Backspace: ControlKey.Backspace,
      Enter: ControlKey.Return,
      Tab: ControlKey.Tab,
      Delete: ControlKey.Delete,
      Insert: ControlKey.Insert,
      ArrowUp: ControlKey.UpArrow,
      ArrowDown: ControlKey.DownArrow,
      ArrowLeft: ControlKey.LeftArrow,
      ArrowRight: ControlKey.RightArrow,
      Home: ControlKey.Home,
      End: ControlKey.End,
      PageUp: ControlKey.PageUp,
      PageDown: ControlKey.PageDown,
      F1: ControlKey.F1, F2: ControlKey.F2, F3: ControlKey.F3, F4: ControlKey.F4,
      F5: ControlKey.F5, F6: ControlKey.F6, F7: ControlKey.F7, F8: ControlKey.F8,
      F9: ControlKey.F9, F10: ControlKey.F10, F11: ControlKey.F11, F12: ControlKey.F12,
    };

    // Direct-to-PC invisible WebKit IME input: every committed char/Chinese phrase streams straight to remote PC!
    const dime = els.directIme;
    dime.addEventListener('focus', () => {
      this.isComposing = false;
      this.directImeOpen = true;
      els.sessionScreen.classList.add('kb-open');
      els.btnKeyboard.classList.add('active');
      this._seedDirectIme();
      this._syncShortcutVisibility();
    });
    dime.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== dime && !this.isComposing) {
          this.directImeOpen = false;
          els.sessionScreen.classList.remove('kb-open');
          els.btnKeyboard.classList.remove('active');
          this._syncShortcutVisibility();
          this._syncVisualViewport();
        }
      }, 120);
    });
    dime.addEventListener('compositionstart', () => {
      this.isComposing = true;
    });
    dime.addEventListener('compositionend', (e) => {
      this.isComposing = false;
      const raw = e.data || (dime.value.startsWith(IME_SENTINEL) ? dime.value.slice(IME_SENTINEL.length) : dime.value);
      if (raw) {
        this._sendText(raw);
      }
      this._seedDirectIme();
    });
    dime.addEventListener('input', (e) => {
      if (this.isComposing || e.isComposing) return;
      if (e.inputType === 'deleteContentBackward') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Backspace }));
      } else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Return }));
      } else {
        const val = dime.value;
        const stripped = val.startsWith(IME_SENTINEL) ? val.slice(IME_SENTINEL.length) : val;
        const text = stripped || e.data || '';
        if (text) this._sendText(text);
      }
      this._seedDirectIme();
    });
    dime.addEventListener('keydown', (e) => {
      if (this.isComposing || e.isComposing) return;
      const modifiers = [];
      if (e.ctrlKey) modifiers.push(ControlKey.Control);
      if (e.altKey) modifiers.push(ControlKey.Alt);
      if (e.shiftKey) modifiers.push(ControlKey.Shift);
      if (e.metaKey) modifiers.push(ControlKey.Meta);

      if (e.key === 'Backspace') {
        // When sentinel is present, let `input` (deleteContentBackward) send Backspace to avoid double delete.
        if (dime.value.length === 0) {
          e.preventDefault();
          this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Backspace, modifiers }));
          this._seedDirectIme();
        }
        return;
      }
      if (specialMap[e.key]) {
        e.preventDefault();
        this.sendProto(encodeKeyEvent({ press: true, controlKey: specialMap[e.key], modifiers }));
        return;
      }
      if (e.key.length === 1 && (e.ctrlKey || e.altKey || e.metaKey)) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'v') {
          e.preventDefault();
          this._syncLocalClipboardAndPaste();
          return;
        }
        e.preventDefault();
        this.sendProto(encodeKeyEvent({ press: true, chr: e.key.toLowerCase().charCodeAt(0), modifiers }));
      }
    });

    document.addEventListener('paste', (e) => {
      if (!this.loggedIn) return;
      const ae = document.activeElement;
      if (ae === els.clipboardText || ae === els.dialogPassword || ae === els.imeInput) return;
      const text = e.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      e.preventDefault();
      this._pushClipboardToHost(text);
      setTimeout(() => {
        this.sendProto(encodeKeyEvent({ press: true, chr: 'v'.charCodeAt(0), modifiers: [ControlKey.Control] }));
      }, 80);
      toast('已跨应用同步并粘贴', 1100);
    });

    document.addEventListener('keydown', (e) => {
      if (!this.loggedIn) return;
      const ae = document.activeElement;
      if (ae === els.clipboardText || ae === els.dialogPassword || ae === els.imeInput || ae === els.directIme) return;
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

      if (e.key.length === 1) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'v') {
          e.preventDefault();
          this._syncLocalClipboardAndPaste();
          return;
        }
        e.preventDefault();
        const isHotkey = e.ctrlKey || e.altKey || e.metaKey;
        if (isHotkey) {
          this.sendProto(encodeKeyEvent({ press: true, chr: e.key.toLowerCase().charCodeAt(0), modifiers }));
        } else {
          this._sendText(e.key);
        }
      }
    });
  }

  _pushClipboardToHost(text) {
    if (!text) return;
    this.lastPushedClipText = text;
    this.lastPushedClipAt = Date.now();
    this.sendProto(encodeClipboardText(text));
  }

  async _syncLocalClipboardAndPaste() {
    let synced = false;
    let denied = false;
    if (navigator.clipboard?.readText) {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          this._pushClipboardToHost(text);
          synced = true;
        }
      } catch (_) {
        denied = true;
      }
    } else {
      denied = true;
    }
    if (synced) {
      await new Promise((r) => setTimeout(r, 85));
    }
    this.sendProto(encodeKeyEvent({ press: true, chr: 'v'.charCodeAt(0), modifiers: [ControlKey.Control] }));
    if (synced) {
      toast('已同步本机内容并粘贴', 1100);
    } else if (denied) {
      toast('已发粘贴；跨应用粘贴请点 ⋯ → 剪贴板', 1800);
    } else {
      toast('已发送 Ctrl+V', 900);
    }
  }

  _decodeClipboardText(cb) {
    if (!cb || cb.format !== 0 || !cb.content || cb.content.length === 0) return '';
    try {
      let raw = cb.content;
      if (cb.compress) {
        if (!window.fzstd?.decompress) {
          console.warn('[WebCtrl] fzstd missing, cannot decompress clipboard');
          return '';
        }
        raw = window.fzstd.decompress(raw);
      }
      return new TextDecoder('utf-8', { fatal: false }).decode(raw);
    } catch (err) {
      console.warn('[WebCtrl] clipboard decode error:', err);
      return '';
    }
  }

  _syncClipboardDialogUI() {
    if (els.clipboardCopyRemote) {
      els.clipboardCopyRemote.disabled = !this.remoteClipboardText;
    }
    if (els.clipboardRemoteStatus) {
      if (this.remoteClipboardText) {
        const preview = this.remoteClipboardText.replace(/\s+/g, ' ').trim().slice(0, 36);
        els.clipboardRemoteStatus.textContent = `电脑最新复制：${preview}${this.remoteClipboardText.length > 36 ? '…' : ''}`;
      } else {
        els.clipboardRemoteStatus.textContent = '可在电脑与手机/其他应用间双向复制粘贴文本。';
      }
    }
  }

  async _handleRemoteClipboard(text) {
    if (!text) return;
    // Ignore echo of the exact text we just sent to the remote PC within 2.5s.
    if (text === this.lastPushedClipText && Date.now() - this.lastPushedClipAt < 2500) {
      this.remoteClipboardText = text;
      this._syncClipboardDialogUI();
      return;
    }
    this.remoteClipboardText = text;
    this._syncClipboardDialogUI();
    if (!els.clipboardDialog.open && !els.clipboardText.value) {
      els.clipboardText.value = text;
    }
    // Attempt automatic write (works on desktop Chrome/Edge when tab is focused).
    let autoCopied = false;
    if (navigator.clipboard?.writeText && document.hasFocus?.()) {
      try {
        await navigator.clipboard.writeText(text);
        autoCopied = true;
      } catch (_) {}
    }
    if (autoCopied) {
      if (els.clipPill) els.clipPill.hidden = true;
      toast('已同步电脑复制内容到本机', 1400);
    } else if (els.clipPill && this.loggedIn) {
      // iOS Safari blocks background clipboard writes; show crisp 1-tap pill inside user gesture.
      const short = text.replace(/\s+/g, ' ').trim().slice(0, 14);
      els.clipPill.textContent = `📋 复制「${short}${text.length > 14 ? '…' : ''}」到本机`;
      els.clipPill.hidden = false;
      clearTimeout(this._clipPillTimer);
      this._clipPillTimer = setTimeout(() => { els.clipPill.hidden = true; }, 8000);
    }
  }

  _sendText(text) {
    if (!text) return;
    const parts = String(text).split(/\r?\n/);
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]) {
        this.sendProto(encodeKeyEvent({ down: false, press: false, seq: parts[i] }));
      }
      if (i < parts.length - 1) {
        this.sendProto(encodeKeyEvent({ press: true, controlKey: ControlKey.Return }));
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

  _minScale() {
    return Math.max(0.05, this._fitScale());
  }

  _maxScale() {
    return Math.max(this._minScale() * 8, 2.5);
  }

  _zoomAround(targetScale, clientX, clientY) {
    const rect = els.viewport.getBoundingClientRect();
    const minS = this._minScale();
    const maxS = this._maxScale();
    const next = Math.max(minS, Math.min(maxS, targetScale));
    if (next <= minS * 1.03) {
      this.fitMode = true;
      this._applyFitTransform();
      return;
    }
    this.fitMode = false;
    const ax = clientX - rect.left;
    const ay = clientY - rect.top;
    const cx = (ax - this.offsetX) / (this.scale || 1);
    const cy = (ay - this.offsetY) / (this.scale || 1);
    this.scale = next;
    this.offsetX = ax - cx * next;
    this.offsetY = ay - cy * next;
    this._clampAndApplyTransform();
  }

  _applyFitTransform() {
    const vw = els.viewport.clientWidth || window.innerWidth;
    const vh = els.viewport.clientHeight || window.innerHeight;
    this.scale = this._fitScale();
    this.offsetX = (vw - this.displayWidth * this.scale) / 2;
    this.offsetY = (vh - this.displayHeight * this.scale) / 2;
    this._applyTransform();
  }

  _clampAndApplyTransform() {
    const vw = els.viewport.clientWidth || window.innerWidth;
    const vh = els.viewport.clientHeight || window.innerHeight;
    const minS = this._minScale();
    this.scale = Math.max(minS, Math.min(this._maxScale(), this.scale));
    const sw = this.displayWidth * this.scale;
    const sh = this.displayHeight * this.scale;
    if (sw <= vw) {
      this.offsetX = (vw - sw) / 2;
    } else {
      this.offsetX = Math.max(vw - sw, Math.min(0, this.offsetX));
    }
    if (sh <= vh) {
      this.offsetY = (vh - sh) / 2;
    } else {
      this.offsetY = Math.max(vh - sh, Math.min(0, this.offsetY));
    }
    this._applyTransform();
  }

  _applyTransform() {
    els.canvas.style.width = `${this.displayWidth}px`;
    els.canvas.style.height = `${this.displayHeight}px`;
    els.canvas.style.transform = `translate3d(${this.offsetX}px, ${this.offsetY}px, 0) scale(${this.scale})`;
    const minS = this._minScale();
    const pct = this.fitMode ? 100 : Math.round((this.scale / minS) * 100);
    els.btnFit.textContent = `${pct}%`;
    this._updateCursorVisual();
  }

  _cursorScreenPos() {
    return {
      sx: (this.cursorX - this.displayOriginX) * this.scale + this.offsetX,
      sy: (this.cursorY - this.displayOriginY) * this.scale + this.offsetY,
    };
  }

  _setCursorPos(rx, ry, fromLocal) {
    this.cursorX = Math.max(this.displayOriginX, Math.min(this.displayOriginX + this.displayWidth - 1, rx));
    this.cursorY = Math.max(this.displayOriginY, Math.min(this.displayOriginY + this.displayHeight - 1, ry));
    this.cursorVisible = true;
    if (fromLocal) this.lastLocalMoveSentAt = Date.now();
    this._updateCursorVisual();
  }

  _updateCursorVisual() {
    if (!els.remoteCursor) return;
    const show = this.loggedIn && this.cursorVisible;
    els.remoteCursor.hidden = !show;
    if (!show) return;
    // Scale cursor smoothly with displayed resolution & zoom scale (natural size on phones & desktops).
    const baseRemotePx = this.displayWidth >= 3000 ? 36 : this.displayWidth >= 2200 ? 30 : 24;
    const boost = this.scale < 0.45 ? 1.55 : this.scale < 0.8 ? 1.25 : 1.0;
    const cursorSize = Math.round(Math.max(10, Math.min(24, baseRemotePx * this.scale * boost)));
    els.remoteCursor.style.setProperty('--cursor-size', `${cursorSize}px`);
    const { sx, sy } = this._cursorScreenPos();
    els.remoteCursor.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
  }

  _centerOnCursor() {
    const vw = els.viewport.clientWidth || window.innerWidth;
    const vh = els.viewport.clientHeight || window.innerHeight;
    if (!this.fitMode) {
      this.offsetX = vw / 2 - (this.cursorX - this.displayOriginX) * this.scale;
      this.offsetY = vh / 2 - (this.cursorY - this.displayOriginY) * this.scale;
      this._clampAndApplyTransform();
    } else {
      this.cursorX = this.displayOriginX + this.displayWidth / 2;
      this.cursorY = this.displayOriginY + this.displayHeight / 2;
      this.cursorVisible = true;
      this.sendMouse(MOUSE_TYPE.MOVE, 0, Math.round(this.cursorX), Math.round(this.cursorY));
      this._updateCursorVisual();
    }
    els.remoteCursor.classList.remove('is-ping');
    void els.remoteCursor.offsetWidth;
    els.remoteCursor.classList.add('is-ping');
    clearTimeout(this._pingTimer);
    this._pingTimer = setTimeout(() => els.remoteCursor.classList.remove('is-ping'), 700);
    toast('鼠标已定位', 800);
  }

  _showRipple(sx, sy, kind = 'left') {
    const el = els.touchRipple;
    if (!el) return;
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;
    el.classList.remove('show', 'is-right', 'is-double');
    if (kind === 'right') el.classList.add('is-right');
    else if (kind === 'double') el.classList.add('is-double');
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(this._rippleTimer);
    this._rippleTimer = setTimeout(() => { el.hidden = true; }, 420);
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

  _supportedDecodingPayload(preferOverride = null) {
    if (preferOverride === PreferCodec.VP9) {
      return { h264: false, vp9: true, vp8: Boolean(this.codecSupport.vp8), prefer: PreferCodec.VP9 };
    }
    if (preferOverride === PreferCodec.VP8) {
      return { h264: false, vp9: false, vp8: true, prefer: PreferCodec.VP8 };
    }
    return {
      h264: Boolean(this.codecSupport.h264),
      vp9: Boolean(this.codecSupport.vp9),
      vp8: Boolean(this.codecSupport.vp8),
      prefer: this.codecSupport.prefer,
    };
  }

  _sendOptionUpdate(preferOverride = null) {
    const option = encodeOptionMessage({
      imageQuality: this.quality,
      showRemoteCursor: BoolOption.Yes,
      disableAudio: BoolOption.Yes,
      customFps: this.fps,
      supportedDecoding: this._supportedDecodingPayload(preferOverride),
    });
    this.sendProto(encodeMiscOption(option));
  }

  _triggerCodecFallback(reason = '') {
    if (!this.loggedIn) return;
    if (this.codecFallbackStage === 0 && this.codecSupport.vp9) {
      this.codecFallbackStage = 1;
      this.lastDiagnostic = '切 VP9 解码…';
      this._updateStatBadge();
      this._sendOptionUpdate(PreferCodec.VP9);
      this.sendProto(encodeMiscRefreshVideo());
      if (reason) console.warn('[WebCtrl] fallback to VP9:', reason);
    } else if (this.codecFallbackStage <= 1 && this.codecSupport.vp8) {
      this.codecFallbackStage = 2;
      this.lastDiagnostic = '切 VP8 解码…';
      this._updateStatBadge();
      this._sendOptionUpdate(PreferCodec.VP8);
      this.sendProto(encodeMiscRefreshVideo());
      if (reason) console.warn('[WebCtrl] fallback to VP8:', reason);
    }
  }

  _scheduleReconnect(reason = '连接波动') {
    if (this.userDisconnected || !this.peerId) return;
    if (this.reconnectAttempt >= RECONNECT_DELAYS_MS.length) {
      this._showOverlay('连接已断开，请检查网络或点击重连', true);
      return;
    }
    const delay = RECONNECT_DELAYS_MS[this.reconnectAttempt];
    this.reconnectAttempt += 1;
    this._showOverlay(`${reason}，正在重连 (${this.reconnectAttempt}/${RECONNECT_DELAYS_MS.length})…`, true);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (!this.userDisconnected) {
        this.startConnect(this.peerId, this.password);
      }
    }, delay);
  }

  async startConnect(peerId, password) {
    if (!this.codecSupport?.webcodecs) {
      setConnectStatus('当前浏览器不支持 WebCodecs 解码', true);
      return;
    }
    const mySeq = ++this.connectSeq;
    this.cleanupSession();
    this.peerId = peerId;
    this.password = password || '';
    this.userDisconnected = false;
    this.triedSameAccount = false;
    this.loggedIn = false;
    this.encrypted = false;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.decryptFailStreak = 0;
    this.secretKey = null;
    this.lastHash = null;
    this.dragLocked = false;
    els.btnDragLock.classList.remove('active');

    els.connectBtn.disabled = true;
    setConnectStatus(`正在连接设备 ${peerId}…`);

    try {
      const relayInfo = await this._requestRelayFromIdServer(peerId);
      if (mySeq !== this.connectSeq || this.userDisconnected) return;
      await this._openRelayAndHandshake(peerId, relayInfo, mySeq);
    } catch (err) {
      if (mySeq !== this.connectSeq || this.userDisconnected) return;
      console.error('[WebCtrl] connect failed:', err);
      const msg = err?.message || '连接失败';
      if (!els.sessionScreen.hidden) {
        this._scheduleReconnect(msg);
      } else {
        setConnectStatus(msg, true);
        els.connectBtn.disabled = false;
        els.sessionScreen.hidden = true;
        els.connectScreen.hidden = false;
      }
    }
  }

  _requestRelayFromIdServer(peerId) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl('/ws/id'));
      ws.binaryType = 'arraybuffer';
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch (_) {}
        fn(val);
      };
      const timer = setTimeout(() => {
        done(reject, new Error('连接信令服务器超时，请检查网络'));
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
        try {
          const msg = decodeRendezvousMessage(new Uint8Array(ev.data));
          if (msg.type === 'relay_response') {
            if (msg.refuseReason) {
              done(reject, new Error(`被控端拒绝连接：${msg.refuseReason}`));
              return;
            }
            done(resolve, msg);
            return;
          }
          if (msg.type === 'punch_hole_response') {
            if (msg.otherFailure) {
              done(reject, new Error(msg.otherFailure));
              return;
            }
            const map = { 0: '设备 ID 不存在', 2: '目标设备当前离线', 3: '服务器密钥不匹配', 4: '授权超出限制' };
            done(reject, new Error(map[msg.failure] || '无法连接目标设备'));
            return;
          }
          done(reject, new Error('信令服务器返回了未知响应'));
        } catch (err) {
          done(reject, new Error('信令响应解析失败'));
        }
      };

      ws.onerror = () => {
        done(reject, new Error('无法连接信令服务 (/ws/id)，请确认网络正常'));
      };
    });
  }

  async _openRelayAndHandshake(peerId, relayInfo, mySeq) {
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
    this.lastRecvAt = Date.now();

    this.renderer = new VideoRenderer(els.canvas, this.codecSupport, {
      onResolution: (w, h) => {
        this.displayWidth = w;
        this.displayHeight = h;
        if (this.fitMode) this._applyFitTransform();
        else this._clampAndApplyTransform();
      },
      onStats: (s) => {
        this.stats = s;
        this.lastFrameAt = Date.now();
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
      onDecodeFatal: (codecFamily, errMsg) => {
        this._triggerCodecFallback(`${codecFamily}: ${errMsg}`);
      },
      onRequestKeyframe: () => {
        this.lastRefreshAt = Date.now();
        this.sendProto(encodeMiscRefreshVideo());
      },
    });

    ws.onopen = () => {
      if (mySeq !== this.connectSeq || this.relayWs !== ws) return;
      this.lastRecvAt = Date.now();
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
      if (mySeq !== this.connectSeq || this.relayWs !== ws) return;
      let bytes = new Uint8Array(ev.data);
      if (bytes.length === 0) return;

      if (this.encrypted && this.secretKey) {
        if (bytes.length <= 1) return;
        this.recvSeq += 1;
        const opened = window.nacl.secretbox.open(bytes, makeNonce(this.recvSeq), this.secretKey);
        if (!opened) {
          this.decryptFailStreak += 1;
          console.warn('[WebCtrl] secretbox decrypt failed at seq', this.recvSeq, 'streak=', this.decryptFailStreak);
          if (this.decryptFailStreak >= 3) {
            this.cleanupSession();
            this._scheduleReconnect('加密流不同步');
          }
          return;
        }
        this.decryptFailStreak = 0;
        bytes = opened;
      }

      this.lastRecvAt = Date.now();
      let msg;
      try {
        msg = decodeMessage(bytes);
      } catch (err) {
        console.warn('[WebCtrl] decodeMessage error:', err);
        return;
      }
      try {
        await this._handlePeerMessage(msg, expectedSignPk, mySeq);
      } catch (err) {
        if (mySeq !== this.connectSeq) return;
        console.error('[WebCtrl] handlePeerMessage error:', err);
        if (!this.loggedIn) {
          setConnectStatus(err?.message || '握手失败', true);
          this.disconnect(false, err?.message || '握手失败');
        }
      }
    };

    ws.onclose = () => {
      if (mySeq !== this.connectSeq || this.relayWs !== ws) return;
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
      if (this.userDisconnected) return;
      if (this.loggedIn) {
        this._scheduleReconnect('连接波动');
      } else {
        this.disconnect(false, '连接已断开');
      }
    };

    ws.onerror = () => {
      if (mySeq !== this.connectSeq || this.relayWs !== ws) return;
      if (!this.loggedIn) {
        setConnectStatus('无法建立中继连接 (/ws/relay)', true);
        els.connectBtn.disabled = false;
      }
    };
  }

  async _handlePeerMessage(msg, expectedSignPk, mySeq) {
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
        if (mySeq !== this.connectSeq) return;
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
      this.loginCompletedAt = Date.now();
      this.lastRecvAt = Date.now();
      this.lastFrameAt = Date.now();
      this.lastRefreshAt = Date.now();
      els.connectBtn.disabled = false;
      els.connectScreen.hidden = true;
      els.sessionScreen.hidden = false;
      this._hideOverlay();
      this.hudHidden = false;
      els.tbToggle.hidden = true;
      els.toolbar.hidden = false;
      els.bottomDock.hidden = false;
      this._syncQualityUI();
      this._syncMousePodUI();
      this._syncShortcutVisibility();
      els.tbStatText.textContent = '等待画面';
      els.menuDetail.textContent = '等待被控端画面…';
      els.tbStat.classList.remove('is-ok', 'is-slow', 'is-bad');
      this._wakeHud();
      setConnectStatus('');

      if (msg.peerInfo) {
        this._applyPeerInfo(msg.peerInfo);
      }
      this._syncVisualViewport();
      this._applyFitTransform();
      this._syncModeUI();
      this._startKeepalive();
      this._acquireWakeLock();
      this.sendProto(encodeMiscRefreshVideo());

      this.codecFallbackStage = 0;
      clearInterval(this.codecFallbackTimer);
      this.codecFallbackTimer = setInterval(() => {
        if (!this.loggedIn || !this.renderer || this.renderer.frameCount > 0) {
          clearInterval(this.codecFallbackTimer);
          this.codecFallbackTimer = null;
          return;
        }
        const elapsed = Date.now() - this.loginCompletedAt;
        // Only fall back from H.264 if packets ARE arriving and decoding yields no frames.
        // Avoid forcing CPU VP8 on slow 4G connections before the first keyframe arrives.
        if (this.renderer.rxCount >= 18 || (elapsed >= 6500 && this.renderer.rxCount > 0)) {
          this._triggerCodecFallback(`no decoded frame after ${elapsed}ms, rx=${this.renderer.rxCount}`);
        } else if (elapsed >= 5000 && this.renderer.rxCount === 0) {
          this.lastDiagnostic = '等待被控端画面…';
          this._updateStatBadge();
          this.sendProto(encodeMiscRefreshVideo());
        }
      }, 3000);
      toast(this.mode === 'trackpad'
        ? '已连接 · 单指移光标，双指缩放'
        : '已连接 · 端到端加密');
      return;
    }

    if (msg.type === 'peer_info' && msg.peerInfo) {
      this._applyPeerInfo(msg.peerInfo);
      return;
    }

    if (msg.type === 'cursor_position') {
      // Avoid cursor rubber-banding immediately after local touch/mouse input
      if (Date.now() - this.lastLocalMoveSentAt > 260) {
        this._setCursorPos(msg.x, msg.y, false);
      }
      return;
    }

    if (msg.type === 'video_frame' && msg.codec && msg.frames?.length) {
      // Drop stray/in-flight frames from non-active monitors so dual-screen never flickers.
      if (this.displays.length > 1 && typeof msg.display === 'number' && msg.display !== this.currentDisplay) {
        return;
      }
      this.lastFrameAt = Date.now();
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

    if (msg.type === 'clipboard') {
      const text = this._decodeClipboardText(msg);
      if (text) this._handleRemoteClipboard(text);
      return;
    }

    if (msg.type === 'multi_clipboards' && Array.isArray(msg.clipboards)) {
      const textItem = msg.clipboards.find((c) => c && c.format === 0 && c.content?.length);
      if (textItem) {
        const text = this._decodeClipboardText(textItem);
        if (text) this._handleRemoteClipboard(text);
      }
      return;
    }

    if (msg.type === 'misc') {
      if (msg.switchDisplay && msg.switchDisplay.width > 0 && msg.switchDisplay.height > 0) {
        const sd = msg.switchDisplay;
        const nextIdx = sd.display || 0;
        // Ignore stale host SwitchDisplay echo briefly after a user-initiated switch.
        if (nextIdx !== this.currentDisplay && Date.now() - this.lastSwitchAt < 1500) {
          return;
        }
        const changed = nextIdx !== this.currentDisplay;
        this.currentDisplay = nextIdx;
        this.displayOriginX = sd.x || 0;
        this.displayOriginY = sd.y || 0;
        this.displayWidth = sd.width;
        this.displayHeight = sd.height;
        els.btnDisplay.textContent = this.displays.length > 1
          ? `屏幕 ${this.currentDisplay + 1}/${this.displays.length}`
          : `屏幕 ${this.currentDisplay + 1}`;
        if (changed) {
          this.sendProto(encodeMiscCaptureDisplaysSet([nextIdx]));
          this.renderer?.reset();
        }
        if (this.fitMode) this._applyFitTransform();
        else this._clampAndApplyTransform();
      }
      if (msg.closeReason) {
        this.disconnect(true, `远端已断开：${msg.closeReason}`);
      }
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
    els.btnDisplay.textContent = this.displays.length > 1
      ? `屏幕 ${this.currentDisplay + 1}/${this.displays.length}`
      : `屏幕 ${this.currentDisplay + 1}`;
    this._updateCursorVisual();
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
      supportedDecoding: this._supportedDecodingPayload(),
    });
    this.sendProto(encodeLoginRequest({
      username: this.peerId,
      passwordBytes,
      myId: 'web-controller',
      myName: this.isMobile ? 'LinkRemote Mobile Web' : 'LinkRemote Web',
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
      if (!this.loggedIn || this.userDisconnected) return;
      const now = Date.now();
      const ws = this.relayWs;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        this._scheduleReconnect('连接中断');
        return;
      }
      // Server sends TestDelay every 1s; >12s of silence means a dead/half-open socket.
      if (now - this.lastRecvAt > DEAD_SOCKET_MS) {
        console.warn('[WebCtrl] dead socket detected, silent ms=', now - this.lastRecvAt);
        this.cleanupSession();
        this._scheduleReconnect('网络无响应');
        return;
      }
      // Gently request keyframe if video stream has gone stale for 15s (static or stalled).
      if (this.lastFrameAt && now - this.lastFrameAt > VIDEO_STALL_REFRESH_MS && now - this.lastRefreshAt > VIDEO_STALL_REFRESH_MS) {
        this.lastRefreshAt = now;
        this.sendProto(encodeMiscRefreshVideo());
      }
      this.sendProto(encodeTestDelay({ time: now, fromClient: true, lastDelay: this.lastDelayMs }));
    }, KEEPALIVE_INTERVAL_MS);
  }

  _updateStatBadge() {
    const parts = [];
    if (this.stats.codec) {
      parts.push(this.stats.software ? `${this.stats.codec}·软` : `${this.stats.codec}·硬`);
    }
    if (this.stats.width && this.stats.height) {
      parts.push(`${this.stats.width}×${this.stats.height}`);
    }
    if (this.stats.fps) parts.push(`${this.stats.fps}fps`);
    if (!this.stats.fps && this.lastDiagnostic) parts.push(this.lastDiagnostic);
    if (this.lastDelayMs > 0) parts.push(`${this.lastDelayMs}ms`);
    els.menuDetail.textContent = parts.length ? parts.join(' · ') : '等待画面…';

    if (this.lastDiagnostic && !this.stats.fps) {
      els.tbStatText.textContent = this.lastDiagnostic.replace(/…$/, '');
    } else if (this.lastDelayMs > 0) {
      els.tbStatText.textContent = `${this.lastDelayMs}ms`;
    } else if (this.stats.fps) {
      els.tbStatText.textContent = `${this.stats.fps}fps`;
    } else {
      els.tbStatText.textContent = '等待画面';
    }
    els.tbStat.classList.toggle('is-ok', this.stats.fps > 0 && this.lastDelayMs > 0 && this.lastDelayMs < 140);
    els.tbStat.classList.toggle('is-slow', this.lastDelayMs >= 140 && this.lastDelayMs < 280);
    els.tbStat.classList.toggle('is-bad', this.lastDelayMs >= 280 || (!this.stats.fps && Boolean(this.lastDiagnostic)));
  }

  cleanupSession() {
    clearTimeout(this.reconnectTimer);
    clearInterval(this.keepaliveTimer);
    clearInterval(this.codecFallbackTimer);
    clearTimeout(this.longPressTimer);
    this.keepaliveTimer = null;
    this.codecFallbackTimer = null;
    this.longPressTimer = null;
    this.activePointers.clear();
    this.pinchStart = null;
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

  _getLastSavedEmail() {
    try {
      const list = JSON.parse(readStorage('lr_saved_accounts', '[]'));
      return Array.isArray(list) && list[0]?.email ? String(list[0].email) : '';
    } catch (_) {
      return '';
    }
  }

  _saveAccountMeta(user) {
    if (!user?.email) return;
    // Store ONLY non-sensitive display info (never password or token!).
    const entry = {
      email: String(user.email),
      display_name: String(user.display_name || ''),
      avatar: String(user.avatar || ''),
    };
    let list = [];
    try {
      const parsed = JSON.parse(readStorage('lr_saved_accounts', '[]'));
      if (Array.isArray(parsed)) list = parsed.filter((x) => x && x.email && x.email !== entry.email);
    } catch (_) {}
    list.unshift(entry);
    writeStorage('lr_saved_accounts', JSON.stringify(list.slice(0, 3)));
    this.rememberedAccount = entry;
  }

  _clearSavedAccounts() {
    try { localStorage.removeItem('lr_saved_accounts'); } catch (_) {}
  }

  async _loadRememberedAccount() {
    try {
      const resp = await fetch(`${apiPrefix()}/api/web/remembered`, { credentials: 'same-origin' });
      if (!resp.ok) {
        this.rememberedAccount = null;
        this._renderQuickLoginCards();
        return;
      }
      const body = await resp.json().catch(() => ({}));
      this.rememberedAccount = body?.remembered || null;
      if (this.rememberedAccount) {
        this._saveAccountMeta(this.rememberedAccount);
      }
    } catch (_) {
      this.rememberedAccount = null;
    }
    this._renderQuickLoginCards();
  }

  async _doQuickLogin() {
    els.loginError.hidden = true;
    try {
      const resp = await fetch(`${apiPrefix()}/api/web/quick-login`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok || body.error) {
        if (resp.status === 401) {
          this.rememberedAccount = null;
          this._renderQuickLoginCards();
        }
        setConnectStatus(body.error || '快捷登录已失效，请用密码登录', true);
        return;
      }
      if (body.user) this._saveAccountMeta(body.user);
      if (els.loginDialog.open) els.loginDialog.close();
      await this._loadHubSession();
      setConnectStatus('已通过本机保存账号快捷登录');
    } catch (_) {
      setConnectStatus('快捷登录失败，请检查网络', true);
    }
  }

  async _forgetSavedAccount() {
    try {
      await fetch(`${apiPrefix()}/api/web/forget-device`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch (_) {}
    this._clearSavedAccounts();
    this.rememberedAccount = null;
    this._renderQuickLoginCards();
    setConnectStatus('已移除本机快捷登录账号');
  }

  _renderQuickLoginCards() {
    const acc = this.rememberedAccount;
    for (const container of [els.hubQuickLogin, els.dialogQuickLogin]) {
      if (!container) continue;
      container.replaceChildren();
      if (!acc || !acc.email || this.user) {
        container.hidden = true;
        continue;
      }
      container.hidden = false;
      const meta = document.createElement('div');
      meta.className = 'saved-account-meta';
      const av = document.createElement('div');
      av.className = 'avatar-sm';
      this._renderAvatarBox(av, acc.avatar || '', acc.display_name || acc.email);
      const txt = document.createElement('div');
      txt.className = 'saved-account-text';
      const title = document.createElement('strong');
      title.textContent = acc.display_name || acc.email.split('@')[0];
      const sub = document.createElement('span');
      sub.textContent = acc.email;
      txt.append(title, sub);
      meta.append(av, txt);

      const actions = document.createElement('div');
      actions.className = 'saved-account-actions';
      const quickBtn = document.createElement('button');
      quickBtn.type = 'button';
      quickBtn.className = 'btn btn-primary btn-sm';
      quickBtn.textContent = '快捷登录';
      quickBtn.addEventListener('click', () => this._doQuickLogin());
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-ghost btn-sm';
      rmBtn.title = '移除本机快捷登录';
      rmBtn.textContent = '×';
      rmBtn.addEventListener('click', () => this._forgetSavedAccount());
      actions.append(quickBtn, rmBtn);

      container.append(meta, actions);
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
        await this._loadRememberedAccount();
        this._renderHub();
        return;
      }
      this.user = await resp.json();
      if (this.user?.email) {
        this._saveAccountMeta(this.user);
      }
      this._renderQuickLoginCards();
      await this._loadHubDevices(false);
    } catch (_) {
      this.user = null;
      await this._loadRememberedAccount();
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
        this.quality = Number(els.qualitySelect.value) || this.quality;
        this.fps = Number(els.fpsSelect.value) === 60 ? 60 : 30;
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
        const ok = await copyTextSafe(d.id);
        setConnectStatus(ok ? `已复制设备 ID：${d.id}` : '复制失败，请手动长按复制', !ok);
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
    this.connectSeq += 1;
    if (this.dragLocked) {
      this._setDragLock(false);
    }
    clearTimeout(this._hudIdleTimer);
    clearTimeout(this._clipPillTimer);
    if (els.clipPill) els.clipPill.hidden = true;
    this._setMoreMenuOpen(false);
    this._closeDirectIme();
    this._closeDraftBar();
    this.shortcutsPinned = false;
    this.hudHidden = false;
    this._syncMousePodUI();
    this._syncShortcutVisibility();
    this._releaseWakeLock();
    this.cleanupSession();
    els.connectBtn.disabled = false;
    els.sessionScreen.hidden = true;
    els.connectScreen.hidden = false;
    els.remoteCursor.hidden = true;
    this._hideOverlay();
    if (statusMessage) setConnectStatus(statusMessage, !userInitiated);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new WebRemoteController();
});
