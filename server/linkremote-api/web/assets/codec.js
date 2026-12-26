/**
 * Dynamic WebCodecs VideoDecoder + HiDPI Canvas renderer.
 * - Extracts exact H.264 avc1.PPCCLL codec string from Annex-B SPS NAL units
 * - Automatically falls back prefer-hardware -> prefer-software on decode errors
 * - Supports H.264 (preferred), VP9, and VP8 across iOS Safari, HarmonyOS ArkWeb,
 *   Android Chrome/Edge, and Desktop browsers.
 */

import { PreferCodec } from './protocol.js?v=20261226d';

const CODEC_CANDIDATES = {
  h264: ['avc1.42E01E', 'avc1.42e01f', 'avc1.4d002a', 'avc1.4d0032', 'avc1.64002a', 'avc1.640033'],
  vp9: ['vp09.00.40.08', 'vp09.00.31.08', 'vp09.00.10.08'],
  vp8: ['vp8'],
};

export async function detectSupportedCodecs() {
  const result = {
    webcodecs: typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined',
    h264: null,
    vp9: null,
    vp8: null,
    prefer: PreferCodec.Auto,
  };
  if (!result.webcodecs) return result;

  for (const [family, list] of Object.entries(CODEC_CANDIDATES)) {
    for (const codec of list) {
      try {
        const support = await VideoDecoder.isConfigSupported({ codec });
        if (support && support.supported) {
          result[family] = codec;
          break;
        }
      } catch (_) {}
    }
  }

  if (result.h264) result.prefer = PreferCodec.H264;
  else if (result.vp9) result.prefer = PreferCodec.VP9;
  else if (result.vp8) result.prefer = PreferCodec.VP8;
  return result;
}

/** Find Annex-B NAL units in an H.264 buffer. */
function findH264Nals(bytes) {
  const nals = [];
  let i = 0;
  const len = bytes.length;
  let start = -1;
  while (i + 3 <= len) {
    let scLen = 0;
    if (i + 4 <= len && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) {
      scLen = 4;
    } else if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      scLen = 3;
    }
    if (scLen > 0) {
      if (start >= 0 && i > start) nals.push(bytes.subarray(start, i));
      start = i + scLen;
      i = start;
    } else {
      i++;
    }
  }
  if (start >= 0 && start < len) nals.push(bytes.subarray(start, len));
  return nals;
}

function inspectH264(bytes) {
  const nals = findH264Nals(bytes);
  let hasKey = false;
  let spsCodec = null;
  for (const nal of nals) {
    if (nal.length === 0) continue;
    const nalType = nal[0] & 0x1f;
    if (nalType === 5) hasKey = true;
    if (nalType === 7 && nal.length >= 4) {
      hasKey = true;
      const p = nal[1].toString(16).padStart(2, '0');
      const c = nal[2].toString(16).padStart(2, '0');
      const l = nal[3].toString(16).padStart(2, '0');
      spsCodec = `avc1.${p}${c}${l}`;
    }
  }
  return { hasKey, spsCodec };
}

export class VideoRenderer {
  constructor(canvas, support, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.support = support;
    this.onStats = callbacks.onStats || (() => {});
    this.onResolution = callbacks.onResolution || (() => {});
    this.onRequestKeyframe = callbacks.onRequestKeyframe || (() => {});
    this.onDiagnostic = callbacks.onDiagnostic || (() => {});
    this.onDecodeFatal = callbacks.onDecodeFatal || (() => {});
    this.decoder = null;
    this.activeCodec = null;
    this.activeCodecStr = null;
    this.useSoftware = false;
    this.waitingKey = true;
    this.frameCount = 0;
    this.rxCount = 0;
    this.errorCount = 0;
    this.swErrorCount = 0;
    this.lastError = '';
    this.width = 0;
    this.height = 0;
    this.lastKeyframeRequestAt = 0;
    this.fpsCounter = 0;
    this.fpsTimer = performance.now();
    this.currentFps = 0;
    this.destroyed = false;
    this.firstFrameAt = 0;
    this.lastTimestampUs = 0;
    this.lastOutputAt = 0;
  }

  _configureDecoder(codecFamily, overrideCodecStr = null) {
    if (!codecFamily) return false;
    const isNewFamily = this.activeCodec !== codecFamily;
    if (isNewFamily) {
      this.useSoftware = false;
      this.swErrorCount = 0;
    }
    const codecStr = overrideCodecStr || this.support[codecFamily];
    if (!codecStr) {
      this.onDiagnostic(`不支持 ${codecFamily.toUpperCase()}`);
      return false;
    }
    if (this.decoder) {
      try { this.decoder.close(); } catch (_) {}
      this.decoder = null;
    }
    this.activeCodec = codecFamily;
    this.activeCodecStr = codecStr;
    this.waitingKey = true;
    this.lastTimestampUs = 0;
    const configuredFamily = codecFamily;
    const configuredStr = codecStr;
    const configuredSw = this.useSoftware;
    this.decoder = new VideoDecoder({
      output: (frame) => this._handleOutput(frame),
      error: (err) => {
        if (this.destroyed || this.activeCodec !== configuredFamily || this.useSoftware !== configuredSw) {
          return;
        }
        this.errorCount++;
        this.lastError = err?.message || String(err);
        console.warn('[WebCodecs] decode error:', this.lastError, configuredStr, 'sw=', this.useSoftware);
        if (!this.useSoftware) {
          this.useSoftware = true;
          this.swErrorCount = 0;
          this.waitingKey = true;
          this._configureDecoder(configuredFamily, configuredStr);
          this.onDiagnostic(`${configuredFamily.toUpperCase()} 切软解重试`);
        } else {
          this.swErrorCount++;
          this.waitingKey = true;
          if (this.swErrorCount >= 2) {
            this.onDiagnostic(`${configuredFamily.toUpperCase()} 解码失败，切换编码…`);
            this.onDecodeFatal(configuredFamily, this.lastError);
          } else {
            this._configureDecoder(configuredFamily, this.support[configuredFamily] || configuredStr);
            this.onDiagnostic(`${configuredFamily.toUpperCase()} 解码重试`);
          }
        }
        this._requestKeyframe(true);
      },
    });
    const config = {
      codec: codecStr,
      optimizeForLowLatency: true,
      hardwareAcceleration: this.useSoftware ? 'prefer-software' : 'prefer-hardware',
    };
    try {
      this.decoder.configure(config);
    } catch (e) {
      const fallbackStr = this.support[codecFamily] || codecStr;
      try {
        this.decoder.configure({ codec: fallbackStr });
        this.activeCodecStr = fallbackStr;
      } catch (e2) {
        this.lastError = e2?.message || String(e2);
        this.onDiagnostic(`配置失败: ${this.lastError}`);
        this.onDecodeFatal(codecFamily, this.lastError);
        return false;
      }
    }
    return true;
  }

  _handleOutput(frame) {
    if (this.destroyed) {
      frame.close();
      return;
    }
    const now = performance.now();
    if (!this.firstFrameAt) this.firstFrameAt = now;
    this.lastOutputAt = now;
    this.swErrorCount = 0;
    const fw = frame.displayWidth || frame.codedWidth;
    const fh = frame.displayHeight || frame.codedHeight;
    if (fw > 0 && fh > 0 && (fw !== this.width || fh !== this.height)) {
      this.width = fw;
      this.height = fh;
      this.canvas.width = fw;
      this.canvas.height = fh;
      this.onResolution(fw, fh);
    }
    if (this.ctx && this.canvas.width > 0 && this.canvas.height > 0) {
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
      this.ctx.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
    }
    frame.close();
    this.frameCount++;
    this.fpsCounter++;
    if (this.frameCount === 1 || now - this.fpsTimer >= 1000) {
      const dt = Math.max(1, now - this.fpsTimer);
      this.currentFps = this.frameCount === 1 ? 1 : Math.round((this.fpsCounter * 1000) / dt);
      this.fpsCounter = 0;
      this.fpsTimer = now;
      this.onStats({
        fps: this.currentFps,
        width: this.width,
        height: this.height,
        codec: (this.activeCodec || '').toUpperCase(),
        software: this.useSoftware,
      });
    }
  }

  _requestKeyframe(force = false) {
    const now = performance.now();
    const minInterval = force ? 1800 : 2500;
    if (now - this.lastKeyframeRequestAt > minInterval) {
      this.lastKeyframeRequestAt = now;
      this.onRequestKeyframe();
    }
  }

  pushFrame(codecFamily, rawData, isKeyHint, pts) {
    if (this.destroyed || !rawData || rawData.length === 0) return;
    if (!this.support.webcodecs) return;

    this.rxCount++;
    const data = (rawData.byteOffset === 0 && rawData.byteLength === rawData.buffer.byteLength)
      ? rawData
      : rawData.slice();
    let isKey = Boolean(isKeyHint);
    let overrideCodec = null;

    if (codecFamily === 'h264') {
      const info = inspectH264(data);
      if (info.hasKey) isKey = true;
      if (info.spsCodec && info.spsCodec !== this.activeCodecStr) {
        overrideCodec = info.spsCodec;
      }
    }

    if (this.activeCodec !== codecFamily || !this.decoder || this.decoder.state === 'closed' || (overrideCodec && isKey)) {
      if (!this._configureDecoder(codecFamily, overrideCodec)) {
        return;
      }
    }

    if (this.waitingKey) {
      if (!isKey) {
        if (this.rxCount % 10 === 1) {
          this.onDiagnostic(`收包 ${this.rxCount} (${codecFamily.toUpperCase()} 等关键帧)`);
        }
        this._requestKeyframe();
        return;
      }
      this.waitingKey = false;
    }

    if (this.decoder.decodeQueueSize > 6 && !isKey) {
      this.waitingKey = true;
      this._requestKeyframe();
      return;
    }

    // Ensure monotonically increasing microsecond timestamps
    let tsUs = Math.max(0, Math.floor((pts || performance.now()) * 1000));
    if (tsUs <= this.lastTimestampUs) tsUs = this.lastTimestampUs + 16667;
    this.lastTimestampUs = tsUs;

    try {
      const chunk = new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: tsUs,
        data,
      });
      this.decoder.decode(chunk);
      if (this.frameCount === 0 && (this.rxCount === 1 || this.rxCount % 15 === 0)) {
        this.onDiagnostic(`解码中 ${codecFamily.toUpperCase()} (${this.rxCount})`);
      }
    } catch (err) {
      this.errorCount++;
      this.lastError = err?.message || String(err);
      console.warn('[WebCodecs] chunk error:', this.lastError);
      this.waitingKey = true;
      this.onDiagnostic(`解码异常: ${this.lastError}`);
      if (this.errorCount >= 3 && this.activeCodec) {
        this.onDecodeFatal(this.activeCodec, this.lastError);
      }
      this._requestKeyframe(true);
    }
  }

  reset() {
    this.waitingKey = true;
    this.lastTimestampUs = 0;
    if (!this.activeCodec) return;
    this._configureDecoder(this.activeCodec, this.activeCodecStr);
  }

  forceRecover() {
    if (this.destroyed) return;
    this.waitingKey = true;
    this.lastTimestampUs = 0;
    if (this.activeCodec) {
      this._configureDecoder(this.activeCodec, this.activeCodecStr);
    }
    this._requestKeyframe(true);
  }

  destroy() {
    this.destroyed = true;
    if (this.decoder) {
      try { this.decoder.close(); } catch (_) {}
      this.decoder = null;
    }
  }
}
