/**
 * Dynamic WebCodecs VideoDecoder + HiDPI Canvas renderer.
 * Supports H.264 (preferred hardware decode), VP9, and VP8 across
 * iOS Safari 16.4+, HarmonyOS NEXT ArkWeb, Android Chrome/Edge, and Desktop.
 */

import { PreferCodec } from './protocol.js';

const CODEC_CANDIDATES = {
  h264: ['avc1.640033', 'avc1.64002a', 'avc1.4d0032', 'avc1.4d002a', 'avc1.42e01f', 'avc1.42E01E'],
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
        const support = await VideoDecoder.isConfigSupported({
          codec,
          optimizeForLowLatency: true,
          hardwareAcceleration: 'prefer-hardware',
        });
        if (support && support.supported) {
          result[family] = codec;
          break;
        }
      } catch (_) {}
      try {
        const support = await VideoDecoder.isConfigSupported({
          codec,
          optimizeForLowLatency: true,
        });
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

/** Detect H.264 Annex-B IDR keyframe (NAL type 5) or SPS (type 7). */
function isH264KeyFrame(bytes) {
  let i = 0;
  const len = bytes.length;
  while (i + 3 < len) {
    if (bytes[i] === 0 && bytes[i + 1] === 0) {
      let nalStart = -1;
      if (bytes[i + 2] === 1) nalStart = i + 3;
      else if (i + 4 < len && bytes[i + 2] === 0 && bytes[i + 3] === 1) nalStart = i + 4;
      if (nalStart > 0 && nalStart < len) {
        const nalType = bytes[nalStart] & 0x1f;
        if (nalType === 5 || nalType === 7) return true;
        i = nalStart;
        continue;
      }
    }
    i++;
  }
  return false;
}

export class VideoRenderer {
  constructor(canvas, support, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.support = support;
    this.onStats = callbacks.onStats || (() => {});
    this.onResolution = callbacks.onResolution || (() => {});
    this.onRequestKeyframe = callbacks.onRequestKeyframe || (() => {});
    this.decoder = null;
    this.activeCodec = null;
    this.waitingKey = true;
    this.frameCount = 0;
    this.width = 0;
    this.height = 0;
    this.lastKeyframeRequestAt = 0;
    this.fpsCounter = 0;
    this.fpsTimer = performance.now();
    this.currentFps = 0;
    this.lastFrame = null;
    this.destroyed = false;
  }

  _configureDecoder(codecFamily) {
    const codecStr = this.support[codecFamily];
    if (!codecStr) return false;
    if (this.decoder) {
      try { this.decoder.close(); } catch (_) {}
      this.decoder = null;
    }
    this.activeCodec = codecFamily;
    this.waitingKey = true;
    this.decoder = new VideoDecoder({
      output: (frame) => this._handleOutput(frame),
      error: (err) => {
        console.warn('[WebCodecs] decode error:', err);
        this.waitingKey = true;
        this._requestKeyframe();
      },
    });
    const config = {
      codec: codecStr,
      optimizeForLowLatency: true,
      hardwareAcceleration: 'prefer-hardware',
    };
    try {
      this.decoder.configure(config);
    } catch (_) {
      delete config.hardwareAcceleration;
      this.decoder.configure(config);
    }
    return true;
  }

  _handleOutput(frame) {
    if (this.destroyed) {
      frame.close();
      return;
    }
    const fw = frame.displayWidth || frame.codedWidth;
    const fh = frame.displayHeight || frame.codedHeight;
    if (fw > 0 && fh > 0 && (fw !== this.width || fh !== this.height)) {
      this.width = fw;
      this.height = fh;
      this.canvas.width = fw;
      this.canvas.height = fh;
      this.onResolution(fw, fh);
    }
    if (this.ctx) {
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
      this.ctx.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
    }
    frame.close();
    this.frameCount++;
    this.fpsCounter++;
    const now = performance.now();
    if (now - this.fpsTimer >= 1000) {
      this.currentFps = Math.round((this.fpsCounter * 1000) / (now - this.fpsTimer));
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

  pushFrame(codecFamily, data, isKeyHint, pts) {
    if (this.destroyed || !data || data.length === 0) return;
    if (!this.support.webcodecs) return;
    if (this.activeCodec !== codecFamily || !this.decoder || this.decoder.state === 'closed') {
      if (!this._configureDecoder(codecFamily)) {
        return;
      }
    }
    const isKey = Boolean(isKeyHint) || (codecFamily === 'h264' && isH264KeyFrame(data));
    if (this.waitingKey) {
      if (!isKey) {
        this._requestKeyframe();
        return;
      }
      this.waitingKey = false;
    }
    // Keep latency low: if decoder queue backs up heavily, wait for next IDR.
    if (this.decoder.decodeQueueSize > 8 && !isKey) {
      this.waitingKey = true;
      this._requestKeyframe();
      return;
    }
    try {
      const chunk = new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: Math.max(0, Math.floor((pts || performance.now()) * 1000)),
        data,
      });
      this.decoder.decode(chunk);
    } catch (err) {
      console.warn('[WebCodecs] chunk error:', err);
      this.waitingKey = true;
      this._requestKeyframe();
    }
  }

  reset() {
    this.waitingKey = true;
    if (this.decoder && this.decoder.state === 'configured') {
      try { this.decoder.reset(); } catch (_) {}
      this._configureDecoder(this.activeCodec);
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
