/**
 * Minimal zero-dependency protobuf codec for LinkRemote Web Controller.
 * Field numbers match libs/hbb_common/protos/{rendezvous,message}.proto.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeVarint(value) {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  if (v < 0n) {
    v = BigInt.asUintN(64, v);
  }
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return new Uint8Array(out);
}

export function encodeZigZag(value) {
  const n = BigInt(Math.trunc(value));
  return (n << 1n) ^ (n >> 63n);
}

export function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export class Writer {
  constructor() {
    this.chunks = [];
  }
  varintField(num, val) {
    if (val === undefined || val === null || val === 0 || val === 0n || val === false) return this;
    this.chunks.push(encodeVarint((num << 3) | 0));
    this.chunks.push(encodeVarint(typeof val === 'boolean' ? (val ? 1 : 0) : val));
    return this;
  }
  varintFieldAlways(num, val) {
    this.chunks.push(encodeVarint((num << 3) | 0));
    this.chunks.push(encodeVarint(typeof val === 'boolean' ? (val ? 1 : 0) : (val ?? 0)));
    return this;
  }
  sintField(num, val) {
    if (!val) return this;
    this.chunks.push(encodeVarint((num << 3) | 0));
    this.chunks.push(encodeVarint(encodeZigZag(val)));
    return this;
  }
  bytesField(num, bytes) {
    if (!bytes || bytes.length === 0) return this;
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.chunks.push(encodeVarint((num << 3) | 2));
    this.chunks.push(encodeVarint(data.length));
    this.chunks.push(data);
    return this;
  }
  stringField(num, str) {
    if (!str) return this;
    return this.bytesField(num, textEncoder.encode(str));
  }
  msgField(num, bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    this.chunks.push(encodeVarint((num << 3) | 2));
    this.chunks.push(encodeVarint(data.length));
    this.chunks.push(data);
    return this;
  }
  finish() {
    return concatBytes(this.chunks);
  }
}

export function readFields(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const fields = [];
  let pos = 0;

  function readVarint() {
    let result = 0n;
    let shift = 0n;
    while (pos < bytes.length) {
      const b = bytes[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('Protobuf varint overflow');
    }
    throw new Error('Protobuf truncated varint');
  }

  while (pos < bytes.length) {
    const tag = readVarint();
    const num = Number(tag >> 3n);
    const wire = Number(tag & 0x7n);
    if (wire === 0) {
      fields.push({ num, wire, val: readVarint() });
    } else if (wire === 1) {
      if (pos + 8 > bytes.length) throw new Error('Protobuf truncated fixed64');
      fields.push({ num, wire, bytes: bytes.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wire === 2) {
      const len = Number(readVarint());
      if (len < 0 || pos + len > bytes.length) throw new Error('Protobuf truncated bytes');
      fields.push({ num, wire, bytes: bytes.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 5) {
      if (pos + 4 > bytes.length) throw new Error('Protobuf truncated fixed32');
      fields.push({ num, wire, bytes: bytes.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wire}`);
    }
  }
  return fields;
}

export function decodeZigZag(n) {
  const v = typeof n === 'bigint' ? n : BigInt(n);
  return Number((v >> 1n) ^ -(v & 1n));
}

export function asString(bytes) {
  return bytes ? textDecoder.decode(bytes) : '';
}

export function asDouble(bytes) {
  if (!bytes || bytes.length !== 8) return 0;
  return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
}

// ---- Constants matching src/common.rs & message.proto ----

export const NatType = {
  UNKNOWN_NAT: 0,
  ASYMMETRIC: 1,
  SYMMETRIC: 2,
};

export const ConnType = {
  DEFAULT_CONN: 0,
};

export const ImageQuality = {
  NotSet: 0,
  Low: 2,
  Balanced: 3,
  Best: 4,
};

export const BoolOption = {
  NotSet: 0,
  No: 1,
  Yes: 2,
};

export const PreferCodec = {
  Auto: 0,
  VP9: 1,
  H264: 2,
  H265: 3,
  VP8: 4,
  AV1: 5,
};

export const MOUSE_TYPE = {
  MOVE: 0,
  DOWN: 1,
  UP: 2,
  WHEEL: 3,
  TRACKPAD: 4,
  MOVE_RELATIVE: 5,
};

export const MOUSE_BUTTON = {
  LEFT: 0x01,
  RIGHT: 0x02,
  WHEEL: 0x04,
  BACK: 0x08,
  FORWARD: 0x10,
};

export const ControlKey = {
  Unknown: 0,
  Alt: 1,
  Backspace: 2,
  CapsLock: 3,
  Control: 4,
  Delete: 5,
  DownArrow: 6,
  End: 7,
  Escape: 8,
  F1: 9,
  F10: 10,
  F11: 11,
  F12: 12,
  F2: 13,
  F3: 14,
  F4: 15,
  F5: 16,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  Home: 21,
  LeftArrow: 22,
  Meta: 23,
  PageDown: 25,
  PageUp: 26,
  Return: 27,
  RightArrow: 28,
  Shift: 29,
  Space: 30,
  Tab: 31,
  UpArrow: 32,
  RWin: 64,
  RShift: 73,
  RControl: 74,
  RAlt: 75,
  Insert: 58,
  CtrlAltDel: 100,
  LockScreen: 101,
};

// ---- RendezvousMessage builders/parsers ----

export function encodePunchHoleRequest({ id, licenceKey, version = '1.0.54', forceRelay = true }) {
  const phr = new Writer()
    .stringField(1, id)
    .varintField(2, NatType.SYMMETRIC)
    .stringField(3, licenceKey)
    .varintField(4, ConnType.DEFAULT_CONN)
    .stringField(6, version)
    .varintField(8, forceRelay ? 1 : 0)
    .finish();
  return new Writer().msgField(8, phr).finish();
}

export function encodeRequestRelay({ id, uuid, relayServer = '', secure = false, licenceKey = '', connType = 0 }) {
  const rr = new Writer()
    .stringField(1, id)
    .stringField(2, uuid)
    .stringField(4, relayServer)
    .varintField(5, secure ? 1 : 0)
    .stringField(6, licenceKey)
    .varintField(7, connType)
    .finish();
  return new Writer().msgField(18, rr).finish();
}

export function decodeRendezvousMessage(buf) {
  for (const f of readFields(buf)) {
    if (f.num === 11 && f.wire === 2) {
      // PunchHoleResponse
      const out = { type: 'punch_hole_response', failure: null, otherFailure: '', pk: null, relayServer: '' };
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 2) out.pk = sf.bytes;
        else if (sf.num === 3) out.failure = Number(sf.val);
        else if (sf.num === 4) out.relayServer = asString(sf.bytes);
        else if (sf.num === 7) out.otherFailure = asString(sf.bytes);
      }
      return out;
    }
    if (f.num === 19 && f.wire === 2) {
      // RelayResponse
      const out = { type: 'relay_response', uuid: '', relayServer: '', id: '', pk: null, refuseReason: '', version: '' };
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 2) out.uuid = asString(sf.bytes);
        else if (sf.num === 3) out.relayServer = asString(sf.bytes);
        else if (sf.num === 4) out.id = asString(sf.bytes);
        else if (sf.num === 5) out.pk = sf.bytes;
        else if (sf.num === 6) out.refuseReason = asString(sf.bytes);
        else if (sf.num === 7) out.version = asString(sf.bytes);
      }
      return out;
    }
  }
  return { type: 'unknown' };
}

// ---- Message builders ----

export function encodePublicKey(asymmetricValue, symmetricValue) {
  const pk = new Writer()
    .bytesField(1, asymmetricValue)
    .bytesField(2, symmetricValue)
    .finish();
  return new Writer().msgField(4, pk).finish();
}

export function encodeOptionMessage({
  imageQuality = ImageQuality.Best,
  showRemoteCursor = BoolOption.Yes,
  disableAudio = BoolOption.Yes,
  customFps = 30,
  supportedDecoding = null,
}) {
  const w = new Writer()
    .varintField(1, imageQuality)
    .varintField(3, showRemoteCursor)
    .varintField(7, disableAudio);
  if (supportedDecoding) {
    const sd = new Writer()
      .varintField(1, supportedDecoding.vp9 ? 1 : 0)
      .varintField(2, supportedDecoding.h264 ? 1 : 0)
      .varintField(3, supportedDecoding.h265 ? 1 : 0)
      .varintField(4, supportedDecoding.prefer ?? PreferCodec.Auto)
      .varintField(5, supportedDecoding.vp8 ? 1 : 0)
      .varintField(6, supportedDecoding.av1 ? 1 : 0)
      .finish();
    w.msgField(10, sd);
  }
  if (customFps > 0) w.varintField(11, customFps);
  return w.finish();
}

export function encodeLoginRequest({ username = '', passwordBytes, myId = 'web-controller', myName = 'LinkRemote Web', option, version = '1.0.54', myPlatform = 'Web' }) {
  const w = new Writer()
    .stringField(1, username)
    .bytesField(2, passwordBytes)
    .stringField(4, myId)
    .stringField(5, myName);
  if (option) w.msgField(6, option);
  w.stringField(11, version)
    .stringField(13, myPlatform);
  return new Writer().msgField(7, w.finish()).finish();
}

export function encodeMouseEvent({ mask = 0, x = 0, y = 0, modifiers = [] }) {
  const w = new Writer()
    .varintField(1, mask)
    .sintField(2, x)
    .sintField(3, y);
  for (const m of modifiers) w.varintField(4, m);
  return new Writer().msgField(10, w.finish()).finish();
}

export function encodeKeyEvent({ down = false, press = false, controlKey = null, chr = null, unicode = null, seq = null, modifiers = [], mode = 0 }) {
  const w = new Writer()
    .varintField(1, down ? 1 : 0)
    .varintField(2, press ? 1 : 0);
  if (controlKey !== null && controlKey !== undefined) {
    w.varintField(3, controlKey);
  } else if (chr !== null && chr !== undefined) {
    w.varintField(4, chr);
  } else if (unicode !== null && unicode !== undefined) {
    w.varintField(5, unicode);
  } else if (seq !== null && seq !== undefined && seq !== '') {
    w.stringField(6, seq);
  }
  for (const m of modifiers) w.varintField(8, m);
  if (mode) w.varintField(9, mode);
  return new Writer().msgField(15, w.finish()).finish();
}

export function encodeClipboardText(text) {
  const content = textEncoder.encode(text || '');
  const cb = new Writer()
    .bytesField(2, content)
    .varintField(5, 0) // ClipboardFormat::Text
    .finish();
  return new Writer().msgField(16, cb).finish();
}

export function encodeTestDelay({ time, fromClient = true, lastDelay = 0 }) {
  const t = typeof time === 'bigint' ? time : BigInt(Math.floor(Number(time) || 0));
  const td = new Writer()
    .varintFieldAlways(1, t)
    .varintField(2, fromClient ? 1 : 0)
    .varintField(3, lastDelay)
    .finish();
  return new Writer().msgField(5, td).finish();
}

export function encodeMiscOption(optionBytes) {
  const misc = new Writer().msgField(7, optionBytes).finish();
  return new Writer().msgField(19, misc).finish();
}

export function encodeMiscRefreshVideo() {
  const misc = new Writer().varintFieldAlways(10, 1).finish();
  return new Writer().msgField(19, misc).finish();
}

export function encodeMiscSwitchDisplay(display, width = 0, height = 0) {
  // message SwitchDisplay: display=1, x=2 (sint32), y=3 (sint32), width=4 (int32), height=5 (int32)
  const sd = new Writer()
    .varintFieldAlways(1, display)
    .varintField(4, width)
    .varintField(5, height)
    .finish();
  const misc = new Writer().msgField(5, sd).finish();
  return new Writer().msgField(19, misc).finish();
}

export function encodeMiscCaptureDisplaysSet(displays) {
  // message CaptureDisplays: add=1, sub=2, set=3 (repeated int32)
  const cd = new Writer();
  for (const d of displays) {
    cd.varintFieldAlways(3, d);
  }
  const misc = new Writer().msgField(30, cd.finish()).finish();
  return new Writer().msgField(19, misc).finish();
}

export function encodeMiscRefreshVideoDisplay(display) {
  // Misc.refresh_video_display = 31 (int32)
  const misc = new Writer().varintFieldAlways(31, display).finish();
  return new Writer().msgField(19, misc).finish();
}

// ---- Message decoders ----

export function decodeIdPk(bytes) {
  const out = { id: '', pk: null };
  for (const f of readFields(bytes)) {
    if (f.num === 1) out.id = asString(f.bytes);
    else if (f.num === 2) out.pk = f.bytes;
  }
  return out;
}

function decodeEncodedVideoFrames(bytes) {
  const frames = [];
  for (const f of readFields(bytes)) {
    if (f.num === 1 && f.wire === 2) {
      let data = null;
      let key = false;
      let pts = 0;
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1) data = sf.bytes;
        else if (sf.num === 2) key = sf.val !== 0n;
        else if (sf.num === 3) pts = Number(sf.val);
      }
      if (data && data.length > 0) frames.push({ data, key, pts });
    }
  }
  return frames;
}

function decodeDisplayInfo(bytes) {
  const d = { x: 0, y: 0, width: 0, height: 0, name: '', online: false, scale: 1 };
  for (const f of readFields(bytes)) {
    if (f.num === 1) d.x = decodeZigZag(f.val);
    else if (f.num === 2) d.y = decodeZigZag(f.val);
    else if (f.num === 3) d.width = Number(f.val);
    else if (f.num === 4) d.height = Number(f.val);
    else if (f.num === 5) d.name = asString(f.bytes);
    else if (f.num === 6) d.online = f.val !== 0n;
    else if (f.num === 9) d.scale = asDouble(f.bytes) || 1;
  }
  return d;
}

function decodePeerInfo(bytes) {
  const info = { username: '', hostname: '', platform: '', displays: [], currentDisplay: 0, version: '' };
  for (const f of readFields(bytes)) {
    if (f.num === 1) info.username = asString(f.bytes);
    else if (f.num === 2) info.hostname = asString(f.bytes);
    else if (f.num === 3) info.platform = asString(f.bytes);
    else if (f.num === 4 && f.wire === 2) info.displays.push(decodeDisplayInfo(f.bytes));
    else if (f.num === 5) info.currentDisplay = Number(f.val);
    else if (f.num === 7) info.version = asString(f.bytes);
  }
  return info;
}

function decodeSwitchDisplay(bytes) {
  const sd = { display: 0, x: 0, y: 0, width: 0, height: 0, cursorEmbedded: false };
  for (const f of readFields(bytes)) {
    if (f.num === 1) sd.display = Number(f.val);
    else if (f.num === 2) sd.x = decodeZigZag(f.val);
    else if (f.num === 3) sd.y = decodeZigZag(f.val);
    else if (f.num === 4) sd.width = Number(f.val);
    else if (f.num === 5) sd.height = Number(f.val);
    else if (f.num === 6) sd.cursorEmbedded = f.val !== 0n;
  }
  return sd;
}

function decodeClipboardItem(bytes) {
  let compress = false;
  let content = null;
  let format = 0;
  for (const sf of readFields(bytes)) {
    if (sf.num === 1) compress = sf.val !== 0n;
    else if (sf.num === 2) content = sf.bytes;
    else if (sf.num === 5) format = Number(sf.val);
  }
  return { compress, content, format };
}

export function decodeMessage(buf) {
  for (const f of readFields(buf)) {
    if (f.num === 3 && f.wire === 2) {
      let id = null;
      for (const sf of readFields(f.bytes)) if (sf.num === 1) id = sf.bytes;
      return { type: 'signed_id', id };
    }
    if (f.num === 5 && f.wire === 2) {
      let time = 0n;
      let fromClient = false;
      let lastDelay = 0;
      let targetBitrate = 0;
      let targetFps = 0;
      let qosTier = '';
      let captureScale = '';
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1) time = sf.val;
        else if (sf.num === 2) fromClient = sf.val !== 0n;
        else if (sf.num === 3) lastDelay = Number(sf.val);
        else if (sf.num === 4) targetBitrate = Number(sf.val);
        else if (sf.num === 5) targetFps = Number(sf.val);
        else if (sf.num === 6) qosTier = asString(sf.bytes);
        else if (sf.num === 7) captureScale = asString(sf.bytes);
      }
      return { type: 'test_delay', time, fromClient, lastDelay, targetBitrate, targetFps, qosTier, captureScale };
    }
    if (f.num === 6 && f.wire === 2) {
      let codec = null;
      let frames = [];
      let display = 0;
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 6 && sf.wire === 2) { codec = 'vp9'; frames = decodeEncodedVideoFrames(sf.bytes); }
        else if (sf.num === 10 && sf.wire === 2) { codec = 'h264'; frames = decodeEncodedVideoFrames(sf.bytes); }
        else if (sf.num === 11 && sf.wire === 2) { codec = 'h265'; frames = decodeEncodedVideoFrames(sf.bytes); }
        else if (sf.num === 12 && sf.wire === 2) { codec = 'vp8'; frames = decodeEncodedVideoFrames(sf.bytes); }
        else if (sf.num === 13 && sf.wire === 2) { codec = 'av1'; frames = decodeEncodedVideoFrames(sf.bytes); }
        else if (sf.num === 14) display = Number(sf.val);
      }
      return { type: 'video_frame', codec, frames, display };
    }
    if (f.num === 8 && f.wire === 2) {
      let error = '';
      let peerInfo = null;
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1) error = asString(sf.bytes);
        else if (sf.num === 2 && sf.wire === 2) peerInfo = decodePeerInfo(sf.bytes);
      }
      return { type: 'login_response', error, peerInfo };
    }
    if (f.num === 9 && f.wire === 2) {
      let salt = '';
      let challenge = '';
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1) salt = asString(sf.bytes);
        else if (sf.num === 2) challenge = asString(sf.bytes);
      }
      return { type: 'hash', salt, challenge };
    }
    if (f.num === 12 && f.wire === 2) {
      let id = 0n;
      let hotx = 0;
      let hoty = 0;
      let width = 0;
      let height = 0;
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1) id = sf.val;
        else if (sf.num === 2) hotx = decodeZigZag(sf.val);
        else if (sf.num === 3) hoty = decodeZigZag(sf.val);
        else if (sf.num === 4) width = Number(sf.val);
        else if (sf.num === 5) height = Number(sf.val);
      }
      return { type: 'cursor_data', id, hotx, hoty, width, height };
    }
    if (f.num === 13 && f.wire === 2) {
      let x = 0;
      let y = 0;
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1) x = decodeZigZag(sf.val);
        else if (sf.num === 2) y = decodeZigZag(sf.val);
      }
      return { type: 'cursor_position', x, y };
    }
    if (f.num === 14 && f.wire === 0) {
      return { type: 'cursor_id', id: f.val };
    }
    if (f.num === 16 && f.wire === 2) {
      return { type: 'clipboard', ...decodeClipboardItem(f.bytes) };
    }
    if (f.num === 28 && f.wire === 2) {
      const clipboards = [];
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 1 && sf.wire === 2) {
          clipboards.push(decodeClipboardItem(sf.bytes));
        }
      }
      return { type: 'multi_clipboards', clipboards };
    }
    if (f.num === 19 && f.wire === 2) {
      let closeReason = '';
      let switchDisplay = null;
      for (const sf of readFields(f.bytes)) {
        if (sf.num === 5 && sf.wire === 2) switchDisplay = decodeSwitchDisplay(sf.bytes);
        else if (sf.num === 9) closeReason = asString(sf.bytes);
      }
      return { type: 'misc', closeReason, switchDisplay };
    }
    if (f.num === 25 && f.wire === 2) {
      return { type: 'peer_info', peerInfo: decodePeerInfo(f.bytes) };
    }
  }
  return { type: 'other' };
}
