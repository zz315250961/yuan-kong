/**
 * Dynamic WebCodecs VideoDecoder + HiDPI Canvas renderer.
 * - Extracts exact H.264 avc1.PPCCLL codec string from Annex-B SPS NAL units
 * - Automatically falls back prefer-hardware -> prefer-software on decode errors
 * - Supports H.264 (preferred), VP9, and VP8 across iOS Safari, HarmonyOS ArkWeb,
 *   Android Chrome/Edge, and Desktop browsers.
 */

import { PreferCodec } from './protocol.js';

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
    if (i + 3 < len && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      scLen = 3;
    } else if (i + 4 < len && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) {
      scLen = 4;
    }
    if (scLen > 0) {
      if (start >= 0) nals.push(bytes.subarray(start, i));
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
    this.decoder = null;
    this.activeCodec = null;
    this.activeCodecStr = null;
    this.useSoftware = false;
    this.waitingKey = true;
    this.frameCount = 0;
    this.rxCount = 0;
    this.errorCount = 0;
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
  }

  _configureDecoder(codecFamily, overrideCodecStr = null) {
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
    this.decoder = new VideoDecoder({
      output: (frame) => this._handleOutput(frame),
      error: (err) => {
        this.errorCount++;
        this.lastError = err?.message || String(err);
        console.warn('[WebCodecs] decode error:', this.lastError, codecStr, 'sw=', this.useSoftware);
        if (!this.useSoftware) {
          this.useSoftware = true;
          this.waitingKey = true;
          this._configureDecoder(codecFamily, codecStr);
        } else {
          this.waitingKey = true;
        }
        this.onDiagnostic(`${codecFamily.toUpperCase()} 解码重试`);
        this._requestKeyframe();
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
      try {
        this.decoder.configure({ codec: codecStr });
      } catch (e2) {
        this.lastError = e2?.message || String(e2);
        this.onDiagnostic(`配置失败: ${this.lastError}`);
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
    if (!this.firstFrameAt) this.firstFrameAt = performance.now();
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
    const now = performance.now();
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
      });
    }
  }

  _requestKeyframe() {
    const now = performance.now();
    if (now - this.lastKeyframeRequestAt > 1200) {
      this.lastKeyframeRequestAt = now;
      this.onRequestKeyframe();
    }
  }

  pushFrame(codecFamily, rawData, isKeyHint, pts) {
    if (this.destroyed || !rawData || rawData.length === 0) return;
    if (!this.support.webcodecs) return;

    this.rxCount++;
    const data = new Uint8Array(rawData); // safe standalone copy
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

    if (this.decoder.decodeQueueSize > 10 && !isKey) {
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
      this._requestKeyframe();
    }
  }

  reset() {
    this.waitingKey = true;
    if (this.decoder && this.decoder.state === 'configured') {
      try { this.decoder.reset(); } catch (_) {}
      this._configureDecoder(this.activeCodec, this.activeCodecStr);
    }
  }

  destroy() {
    this.destroyed = true;
    if (this.decoder) {
      try { this.decoder.close(); } catch (_) {}
      this.decoder = null;
    }
  }
}
