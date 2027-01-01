#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LinkRemote 认证 API 服务（自建，替代 RustDesk 官方账号服务）

功能：
  - 邮箱注册 / 登录（返回 access_token）
  - 会话校验（/api/currentUser）与登出（/api/logout）
  - 邮箱验证码：注册验证 / 忘记密码 / 更换绑定邮箱
  - 地址簿 / 分组 / 设备列表等兼容客户端接口的空响应桩
  - /api/login-options 返回空数组（客户端不再展示第三方登录按钮）

设计：
  - 仅 Python 标准库（http.server + sqlite3 + hashlib），零第三方依赖
  - 数据存于 data/linkremote.db（SQLite，WAL 模式）
  - 密码 PBKDF2-SHA256 加盐哈希；token 随机 32 字节，180 天有效
  - 登录/注册按 IP 限速（默认每分钟 10 次），防暴力破解
  - 验证码 6 位数字、10 分钟有效、60 秒重发冷却、单码最多校验 5 次
  - SMTP 发信配置放 smtp.json（host/port/user/password/from_email），
    未配置时验证码打印到 stdout（PM2 日志），便于联调

部署（服务器）：
  cd /opt/linkremote-api
  pm2 start app.py --name linkremote-api --interpreter python3
  pm2 save
"""

import base64
import datetime
from contextlib import contextmanager
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import socket
import sqlite3
import struct
import subprocess
import sys
import threading
import time
from email.message import EmailMessage
from email.utils import formatdate
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import account_sessions

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.environ.get(
    "LINKREMOTE_DB_PATH", os.path.join(DATA_DIR, "linkremote.db")
)
WEB_DIR = os.path.join(BASE_DIR, "web")
RELEASE_MANIFEST_PATH = os.environ.get(
    "LINKREMOTE_RELEASE_MANIFEST", os.path.join(BASE_DIR, "release.json")
)
CLIENT_CONFIG_PATH = os.environ.get(
    "LINKREMOTE_CLIENT_CONFIG", os.path.join(BASE_DIR, "client_config.json")
)
DEFAULT_CLIENT_CONFIG = {
    "web_control_url": "https://remote.zperme.top/",
    "web_control_title": "支持手机 / 网页远控",
    "web_control_subtitle": "iPhone、鸿蒙浏览器打开即可控制",
    "auto_start_service": True,
    "default_view_style": "adaptive",
    "default_image_quality": "balanced",
    "silent_update_enabled": True,
    "notice": "",
}
HOST = "0.0.0.0"
PORT = int(os.environ.get("LINKREMOTE_PORT", "21114"))
WEB_COOKIE_NAME = "linkremote_session"
WEB_REMEMBER_COOKIE_NAME = "linkremote_remember"
WEB_PREFIX = "/remote"
COOKIE_SECURE = os.environ.get("LINKREMOTE_COOKIE_SECURE", "1") != "0"
ALLOWED_ORIGIN = os.environ.get("LINKREMOTE_ALLOWED_ORIGIN", "").rstrip("/")
TOKEN_TTL_DAYS = 180
COOKIE_MAX_AGE = TOKEN_TTL_DAYS * 86400
PBKDF2_ITERATIONS = 120_000
MAX_ATTEMPTS_PER_MINUTE = 10
CODE_TTL_SECONDS = 600
CODE_MAX_ATTEMPTS = 5
CODE_RESEND_COOLDOWN = 60
CODE_LENGTH = 6

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
VALID_PURPOSES = ("register", "reset", "change_email")
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8", "no-cache"),
    "/manage": ("control.html", "text/html; charset=utf-8", "no-cache"),
    "/control": ("control.html", "text/html; charset=utf-8", "no-cache"),
    "/manifest.webmanifest": (
        "manifest.webmanifest",
        "application/manifest+json; charset=utf-8",
        "public, max-age=3600",
    ),
    "/assets/site.css": (
        "assets/site.css",
        "text/css; charset=utf-8",
        "public, max-age=3600",
    ),
    "/assets/control.css": (
        "assets/control.css",
        "text/css; charset=utf-8",
        "public, max-age=3600",
    ),
    "/assets/control.js": (
        "assets/control.js",
        "text/javascript; charset=utf-8",
        "public, max-age=3600",
    ),
    "/assets/protocol.js": (
        "assets/protocol.js",
        "text/javascript; charset=utf-8",
        "public, max-age=3600",
    ),
    "/assets/codec.js": (
        "assets/codec.js",
        "text/javascript; charset=utf-8",
        "public, max-age=3600",
    ),
    "/assets/tweetnacl.min.js": (
        "assets/tweetnacl.min.js",
        "text/javascript; charset=utf-8",
        "public, max-age=86400",
    ),
    "/assets/fzstd.umd.js": (
        "assets/fzstd.umd.js",
        "text/javascript; charset=utf-8",
        "public, max-age=86400",
    ),
    "/assets/app-icon.png": (
        "assets/app-icon.png",
        "image/png",
        "public, max-age=86400",
    ),
    "/assets/app-icon-192.png": (
        "assets/app-icon-192.png",
        "image/png",
        "public, max-age=86400",
    ),
}
SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; "
        "form-action 'self'; img-src 'self' data:; object-src 'none'; "
        "script-src 'self'; style-src 'self'; "
        "connect-src 'self' wss://zperme.top wss://remote.zperme.top"
    ),
    "Permissions-Policy": (
        "camera=(), microphone=(), geolocation=(), display-capture=()"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
}


def load_smtp_config():
    """返回 smtp.json 配置；文件不存在或格式错误返回 None（使用日志发码模式）。"""
    path = os.path.join(BASE_DIR, "smtp.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        if not cfg.get("host") or not cfg.get("from_email"):
            return None
        return cfg
    except (FileNotFoundError, json.JSONDecodeError):
        return None


SMTP_CONFIG = load_smtp_config()


# ---------------------------------------------------------------- database

@contextmanager
def db_connect():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db():
    db_dir = os.path.dirname(DB_PATH)
    if db_dir:
        os.makedirs(db_dir, exist_ok=True)
    with db_connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                email         TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                salt          TEXT NOT NULL,
                display_name  TEXT NOT NULL DEFAULT '',
                avatar        TEXT NOT NULL DEFAULT '',
                is_admin      INTEGER NOT NULL DEFAULT 0,
                status        INTEGER NOT NULL DEFAULT 1,
                created_at    TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tokens (
                token      TEXT PRIMARY KEY,
                user_id    INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS verification_codes (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                email      TEXT NOT NULL,
                code       TEXT NOT NULL,
                purpose    TEXT NOT NULL,
                attempts   INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS devices (
                id          TEXT NOT NULL,
                uuid        TEXT NOT NULL,
                user_id     INTEGER NOT NULL,
                os          TEXT NOT NULL DEFAULT '',
                device_name TEXT NOT NULL DEFAULT '',
                last_login  TEXT NOT NULL,
                alias       TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (user_id, uuid)
            )
            """
        )
        device_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(devices)").fetchall()
        }
        if "alias" not in device_cols:
            conn.execute("ALTER TABLE devices ADD COLUMN alias TEXT NOT NULL DEFAULT ''")
        if "last_ip" not in device_cols:
            conn.execute("ALTER TABLE devices ADD COLUMN last_ip TEXT NOT NULL DEFAULT ''")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS same_account_tickets (
                ticket     TEXT PRIMARY KEY,
                user_id    INTEGER NOT NULL,
                target_id  TEXT NOT NULL,
                challenge  TEXT NOT NULL,
                salt       TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_same_account_tickets_user "
            "ON same_account_tickets(user_id, created_at)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_codes_email_purpose "
            "ON verification_codes(email, purpose)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS web_remember_tokens (
                token_hash TEXT PRIMARY KEY,
                user_id    INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_web_remember_user "
            "ON web_remember_tokens(user_id)"
        )
        account_sessions.init_session_schema(conn)
        conn.commit()


# ---------------------------------------------------------------- helpers

def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def expires_iso(days=TOKEN_TTL_DAYS):
    return (
        datetime.datetime.now(datetime.timezone.utc)
        + datetime.timedelta(days=days)
    ).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def expires_in_iso(seconds: int) -> str:
    return (
        datetime.datetime.now(datetime.timezone.utc)
        + datetime.timedelta(seconds=seconds)
    ).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        PBKDF2_ITERATIONS,
    ).hex()


def verify_password(password: str, salt: str, expected: str) -> bool:
    actual = hash_password(password, salt)
    return hmac.compare_digest(actual, expected)


def new_token() -> str:
    return secrets.token_urlsafe(32)


def is_valid_email(email: str) -> bool:
    return bool(EMAIL_RE.fullmatch(email.strip()))


def body_text(body: dict, key: str) -> str:
    """Malformed JSON values must fail validation rather than crash a handler."""
    value = body.get(key)
    return value if isinstance(value, str) else ""


def user_to_payload(row: sqlite3.Row) -> dict:
    email = row["email"]
    return {
        "name": email,
        "display_name": row["display_name"] or email.split("@")[0],
        "avatar": row["avatar"] or "",
        "email": email,
        "note": "",
        "status": row["status"],
        "is_admin": bool(row["is_admin"]),
    }


def create_session(conn: sqlite3.Connection, user_id: int, metadata=None) -> str:
    token = new_token()
    conn.execute(
        "DELETE FROM tokens WHERE expires_at < ?", (now_iso(),)
    )
    account_sessions.insert_session(conn, token, user_id, now_iso(), expires_iso(), metadata)
    return token


def format_web_cookie(name: str, value: str, max_age: int = COOKIE_MAX_AGE) -> str:
    expires_at = formatdate(time.time() + max(0, max_age), usegmt=True)
    parts = [
        f"{name}={value}",
        f"Path={WEB_PREFIX}",
        "HttpOnly",
        "SameSite=Lax",
        f"Max-Age={max(0, max_age)}",
        f"Expires={expires_at}",
    ]
    if COOKIE_SECURE:
        parts.append("Secure")
    return "; ".join(parts)


def hash_remember_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_remember_token(conn: sqlite3.Connection, user_id: int) -> str:
    raw = secrets.token_urlsafe(32)
    conn.execute("DELETE FROM web_remember_tokens WHERE expires_at < ?", (now_iso(),))
    conn.execute(
        "INSERT INTO web_remember_tokens (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        (hash_remember_token(raw), user_id, now_iso(), expires_iso()),
    )
    return raw


def auth_response(token: str, row: sqlite3.Row, web_session: bool, remember_token: str = ""):
    if not web_session:
        return (
            {
                "access_token": token,
                "type": "access_token",
                "user": user_to_payload(row),
            },
            {},
        )
    # Put remember cookie first and session cookie last so single-header readers still see linkremote_session.
    cookies = []
    if remember_token:
        cookies.append(format_web_cookie(WEB_REMEMBER_COOKIE_NAME, remember_token, COOKIE_MAX_AGE))
    cookies.append(format_web_cookie(WEB_COOKIE_NAME, token, COOKIE_MAX_AGE))
    return (
        {"ok": True, "user": user_to_payload(row)},
        {"Set-Cookie": cookies},
    )


# ---------------------------------------------------------------- verification codes

def generate_code() -> str:
    return f"{secrets.randbelow(10 ** CODE_LENGTH):0{CODE_LENGTH}d}"


def purpose_label(purpose: str) -> str:
    return {
        "register": "注册账号",
        "reset": "找回密码",
        "change_email": "更换绑定邮箱",
    }.get(purpose, purpose)


def send_verification_email(email: str, code: str, purpose: str) -> bool:
    """发送验证码邮件；未配置 SMTP 时打印到 stdout（PM2 日志）供联调。"""
    if not SMTP_CONFIG:
        print(
            f"[VERIFICATION_CODE] purpose={purpose} email={email} "
            f"code={code} (SMTP 未配置，此码已打印到日志)",
            flush=True,
        )
        return True
    label = purpose_label(purpose)
    ttl_minutes = CODE_TTL_SECONDS // 60
    msg = EmailMessage()
    # EmailMessage 会自动对非 ASCII 主题做 RFC2047 编码，直接赋字符串即可
    msg["Subject"] = f"【LinkRemote】{label}验证码"
    msg["From"] = SMTP_CONFIG["from_email"]
    msg["To"] = email
    text = (
        f"您正在{label}，验证码为：{code}\n\n"
        f"验证码 {ttl_minutes} 分钟内有效，请勿泄露给他人。\n"
        "如非本人操作，请忽略本邮件。\n\nLinkRemote"
    )
    html = f"""\
<div style="max-width:480px;margin:0 auto;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Microsoft YaHei,sans-serif;background:#0F1923;color:#E8ECEF;border-radius:12px">
  <h2 style="margin:0 0 12px">LinkRemote</h2>
  <p style="margin:0 0 8px">您正在{label}，本次验证码为：</p>
  <div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#4ECDC4;margin:12px 0">{code}</div>
  <p style="margin:0;color:#8A9BA8;font-size:13px">验证码 {ttl_minutes} 分钟内有效，请勿泄露给他人。如非本人操作请忽略此邮件。</p>
</div>"""
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    try:
        host = SMTP_CONFIG["host"]
        port = int(SMTP_CONFIG.get("port", 465))
        use_ssl = SMTP_CONFIG.get("use_ssl", port == 465)
        if use_ssl:
            # 隐式 SSL（QQ/163 的 465 端口）
            server = smtplib.SMTP_SSL(host, port, timeout=30)
        else:
            # 显式 STARTTLS（587 端口）
            server = smtplib.SMTP(host, port, timeout=30)
            server.ehlo()
            server.starttls()
            server.ehlo()
        with server:
            user = SMTP_CONFIG.get("user")
            password = SMTP_CONFIG.get("password")
            if user and password:
                server.login(user, password)
            server.send_message(msg)
        print(f"[SMTP] 验证码已发送至 {email}", flush=True)
        return True
    except Exception as e:
        print(
            f"[SMTP] 发送失败 email={email} err={e}",
            flush=True,
        )
        return False


def verify_code(email: str, code: str, purpose: str) -> tuple[bool, str]:
    """校验验证码。成功时删除该码；失败返回 (False, 中文错误)。"""
    if not code:
        return False, "请输入验证码"
    now = now_iso()
    with db_connect() as conn:
        row = conn.execute(
            """
            SELECT * FROM verification_codes
            WHERE email = ? AND purpose = ?
            ORDER BY id DESC LIMIT 1
            """,
            (email, purpose),
        ).fetchone()
        if row is None or row["expires_at"] <= now:
            return False, "验证码错误或已过期"
        if row["attempts"] >= CODE_MAX_ATTEMPTS:
            conn.execute(
                "DELETE FROM verification_codes WHERE id = ?", (row["id"],)
            )
            conn.commit()
            return False, "验证码错误次数过多，请重新获取"
        if hmac.compare_digest(row["code"], code.strip()):
            conn.execute(
                "DELETE FROM verification_codes WHERE id = ?", (row["id"],)
            )
            conn.commit()
            return True, ""
        conn.execute(
            "UPDATE verification_codes SET attempts = attempts + 1 WHERE id = ?",
            (row["id"],),
        )
        conn.commit()
        return False, "验证码错误或已过期"


def upsert_device(
    conn: sqlite3.Connection,
    user_id: int,
    device_id: str,
    uuid: str,
    device_info: dict,
) -> None:
    """登录/注册时记录设备（同一账号同一 uuid 覆盖更新）。"""
    device_id = (device_id or "").strip()
    if device_id in ("0", "NA", "null", "unknown"):
        device_id = ""
    uuid = (uuid or "").strip()
    # A controller-only iOS client, or a desktop/mobile client whose ID service
    # is still starting, has an installation UUID before a remote-control ID.
    # Do not silently discard its authenticated account-device registration.
    if uuid in ("", "0", "NA", "null", "unknown"):
        return
    info = device_info if isinstance(device_info, dict) else {}
    os_name = str(info.get("os") or "")
    device_name = str(info.get("name") or "")
    conn.execute(
        """
        INSERT INTO devices (id, uuid, user_id, os, device_name, last_login)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, uuid) DO UPDATE SET
            id = CASE WHEN excluded.id != '' THEN excluded.id ELSE devices.id END,
            os = CASE WHEN excluded.os != '' THEN excluded.os ELSE devices.os END,
            device_name = CASE WHEN excluded.device_name != '' THEN excluded.device_name ELSE devices.device_name END,
            last_login = excluded.last_login
        """,
        (device_id, uuid, user_id, os_name, device_name, now_iso()),
    )


# ---------------------------------------------------------------- rate limit

_rate_lock = threading.Lock()
_rate_hits: dict[str, list[float]] = {}
_session_revoke_attempts = account_sessions.RevokeAttemptLimiter()

_hbbs_pub_cache = None
_hbbs_probe_lock = threading.Lock()
_hbbs_probe_cache: dict[str, tuple[float, bool]] = {}
_hbbs_ip_cache: tuple[float, dict[str, str]] = (0.0, {})
_HBBS_IP_RE = re.compile(r"update_pk\s+(\d+)\s+\[::ffff:([0-9.]+)\]")
HBBS_PUB_PATH = os.environ.get("LINKREMOTE_HBBS_PUB", "/opt/yuan-kong/data/id_ed25519.pub")
HBBS_WS_PORT = int(os.environ.get("LINKREMOTE_HBBS_WS_PORT", "21118"))
HBBS_PROBE_TTL_SECONDS = 15


def _pb_varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _pb_bytes(num: int, data: bytes) -> bytes:
    return _pb_varint((num << 3) | 2) + _pb_varint(len(data)) + data


def _pb_str(num: int, text: str) -> bytes:
    return _pb_bytes(num, text.encode("utf-8"))


def _pb_varint_field(num: int, val: int) -> bytes:
    return _pb_varint((num << 3) | 0) + _pb_varint(val)


def _pb_read_fields(buf: bytes):
    pos = 0
    out = []
    n = len(buf)
    while pos < n:
        tag = 0
        shift = 0
        while pos < n:
            b = buf[pos]
            pos += 1
            tag |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
        num, wire = tag >> 3, tag & 7
        if wire == 0:
            v = 0
            shift = 0
            while pos < n:
                b = buf[pos]
                pos += 1
                v |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
            out.append((num, wire, v))
        elif wire == 2:
            ln = 0
            shift = 0
            while pos < n:
                b = buf[pos]
                pos += 1
                ln |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
            out.append((num, wire, buf[pos : pos + ln]))
            pos += ln
        else:
            break
    return out


def _get_hbbs_pub() -> str:
    global _hbbs_pub_cache
    if _hbbs_pub_cache is None:
        try:
            with open(HBBS_PUB_PATH, "r", encoding="utf-8") as f:
                _hbbs_pub_cache = f.read().strip()
        except OSError:
            _hbbs_pub_cache = ""
    return _hbbs_pub_cache


def get_hbbs_live_ips() -> dict[str, str]:
    """Read latest known peer IPs from hbbs logs (cached 30s) so proxy IP rotation never breaks is_self."""
    global _hbbs_ip_cache
    now = time.time()
    with _hbbs_probe_lock:
        if now - _hbbs_ip_cache[0] < 30:
            return _hbbs_ip_cache[1]
    mapping: dict[str, str] = {}
    try:
        out = subprocess.check_output(
            ["docker", "logs", "--tail", "300", "hbbs"],
            stderr=subprocess.STDOUT,
            timeout=2.0,
        ).decode("utf-8", errors="ignore")
        for m in _HBBS_IP_RE.finditer(out):
            mapping[m.group(1)] = m.group(2)
    except (OSError, subprocess.SubprocessError):
        pass
    with _hbbs_probe_lock:
        _hbbs_ip_cache = (now, mapping)
    return mapping


def probe_hbbs_online(peer_id: str) -> bool:
    """Authoritative real-time presence probe against local hbbs WS 21118 (cached)."""
    clean = (peer_id or "").replace(" ", "").strip()
    if not clean:
        return False
    now = time.time()
    with _hbbs_probe_lock:
        cached = _hbbs_probe_cache.get(clean)
        if cached and now - cached[0] < HBBS_PROBE_TTL_SECONDS:
            return cached[1]
    pub = _get_hbbs_pub()
    if not pub:
        return False
    online = False
    sock = None
    try:
        sock = socket.create_connection(("127.0.0.1", HBBS_WS_PORT), timeout=1.5)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET / HTTP/1.1\r\nHost: 127.0.0.1:{HBBS_WS_PORT}\r\n"
            f"Upgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
        sock.sendall(req.encode("ascii"))
        resp = b""
        while b"\r\n\r\n" not in resp and len(resp) < 4096:
            chunk = sock.recv(1024)
            if not chunk:
                break
            resp += chunk
        phr = (
            _pb_str(1, clean)
            + _pb_varint_field(2, 2)
            + _pb_str(3, pub)
            + _pb_varint_field(4, 0)
            + _pb_str(6, "1.0.53")
            + _pb_varint_field(8, 0)
        )
        payload = _pb_bytes(8, phr)
        mask = os.urandom(4)
        hdr = bytearray([0x82, 0x80 | len(payload)]) + mask
        sock.sendall(
            bytes(hdr) + bytes(payload[i] ^ mask[i % 4] for i in range(len(payload)))
        )
        sock.settimeout(1.5)
        head = sock.recv(2)
        if len(head) == 2:
            ln = head[1] & 0x7F
            if ln == 126:
                ln = struct.unpack("!H", sock.recv(2))[0]
            elif ln == 127:
                ln = struct.unpack("!Q", sock.recv(8))[0]
            data = b""
            while len(data) < ln:
                chunk = sock.recv(ln - len(data))
                if not chunk:
                    break
                data += chunk
            for num, wire, val in _pb_read_fields(data):
                if num == 19:  # RelayResponse
                    online = True
                    break
                if num == 11:  # PunchHoleResponse
                    failure = None
                    for snum, _swire, sval in _pb_read_fields(val):
                        if snum == 3:
                            failure = sval
                    online = failure is None
                    break
    except OSError:
        online = False
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
    with _hbbs_probe_lock:
        _hbbs_probe_cache[clean] = (now, online)
    return online


SAME_ACCOUNT_TICKET_TTL_SECONDS = 60
SAME_ACCOUNT_MAX_TICKETS_PER_USER = 20


def rate_limited(key: str, limit: int = MAX_ATTEMPTS_PER_MINUTE) -> bool:
    """Return True if the request should be rejected (over limit)."""
    now = time.time()
    with _rate_lock:
        hits = [t for t in _rate_hits.get(key, []) if now - t < 60]
        if len(hits) >= limit:
            _rate_hits[key] = hits
            return True
        hits.append(now)
        _rate_hits[key] = hits
        return False


# ---------------------------------------------------------------- handler

class Handler(BaseHTTPRequestHandler):
    server_version = "LinkRemoteAPI/1.0"

    # ---- low level helpers ----

    def log_message(self, fmt, *args):
        msg = fmt % args
        # Silence high-frequency 200 OK heartbeat polling to avoid flooding PM2 logs / disk I/O.
        if "/api/heartbeat" in msg and '" 200 ' in msg:
            return
        sys.stderr.write("[%s] %s %s\n" % (
            self.log_date_time_string(),
            self.address_string(),
            msg,
        ))

    def _origin_allowed(self) -> bool:
        origin = (self.headers.get("Origin") or "").rstrip("/")
        if not origin:
            return False
        if ALLOWED_ORIGIN:
            allowed = [o.strip().rstrip("/") for o in ALLOWED_ORIGIN.split(",") if o.strip()]
            return any(hmac.compare_digest(origin, item) for item in allowed)
        host = (self.headers.get("Host") or "").strip()
        if not host:
            return False
        return origin in (f"http://{host}", f"https://{host}")

    def _cors_headers(self) -> dict:
        origin = (self.headers.get("Origin") or "").rstrip("/")
        if not origin or not self._origin_allowed():
            return {}
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            "Vary": "Origin",
        }

    def _send(
        self,
        body: bytes,
        status=200,
        content_type="application/json; charset=utf-8",
        extra_headers=None,
    ):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        headers = {
            **SECURITY_HEADERS,
            **self._cors_headers(),
            **(extra_headers or {}),
        }
        for name, value in headers.items():
            if isinstance(value, (list, tuple)):
                for item in value:
                    self.send_header(name, item)
            else:
                self.send_header(name, value)
        self.end_headers()
        if self.command.upper() != "HEAD":
            self.wfile.write(body)

    def _send_json(self, obj, status=200, extra_headers=None):
        self._send(
            json.dumps(obj, ensure_ascii=False).encode("utf-8"),
            status,
            extra_headers={"Cache-Control": "no-store", **(extra_headers or {})},
        )

    def _send_raw(self, text: str, status=200):
        self._send(text.encode("utf-8"), status)

    def _error(self, status: int, message: str):
        self._send_json({"error": message}, status)

    def _read_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            length = 0
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {}

    def _bearer_token(self) -> str:
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        return ""

    def _cookie_value(self, name: str) -> str:
        raw = self.headers.get("Cookie") or ""
        if not raw:
            return ""
        cookie = SimpleCookie()
        try:
            cookie.load(raw)
        except Exception:
            return ""
        morsel = cookie.get(name)
        return morsel.value.strip() if morsel else ""

    def _cookie_token(self) -> str:
        return self._cookie_value(WEB_COOKIE_NAME)

    def _remember_cookie_token(self) -> str:
        return self._cookie_value(WEB_REMEMBER_COOKIE_NAME)

    def _session_token(self) -> str:
        return self._bearer_token() or self._cookie_token()

    def _auth_user(self):
        token = self._session_token()
        if not token:
            return None
        with db_connect() as conn:
            row = conn.execute(
                """
                SELECT u.* FROM tokens t
                JOIN users u ON u.id = t.user_id
                WHERE t.token = ? AND t.expires_at > ? AND u.status = 1
                """,
                (token, now_iso()),
            ).fetchone()
            if row is not None:
                conn.execute("UPDATE tokens SET last_seen_at=? WHERE token=?", (now_iso(), token))
        return row

    def _client_key(self) -> str:
        xri = (self.headers.get("X-Real-IP") or "").strip()
        if xri:
            return xri
        xff = (self.headers.get("X-Forwarded-For") or "").strip()
        if xff:
            return xff.split(",")[0].strip()
        return self.client_address[0]

    def _requires_origin_check(self, path: str, method: str) -> bool:
        if method not in ("POST", "PUT", "DELETE"):
            return False
        if path.startswith("/api/web/"):
            return True
        return bool(self._cookie_token()) and not bool(self._bearer_token())

    # ---- API handlers ----

    def handle_send_code(self):
        if rate_limited("send-code:" + self._client_key()):
            return self._error(429, "操作过于频繁，请稍后再试")
        body = self._read_body()
        email = body_text(body, "email").strip().lower()
        purpose = body_text(body, "purpose").strip()
        if not is_valid_email(email):
            return self._error(400, "请输入正确的邮箱地址")
        if purpose not in VALID_PURPOSES:
            return self._error(400, "无效的验证码用途")

        with db_connect() as conn:
            if purpose == "register":
                exists = conn.execute(
                    "SELECT id FROM users WHERE email = ?", (email,)
                ).fetchone()
                if exists:
                    return self._error(400, "该邮箱已注册，请直接登录")
            elif purpose == "reset":
                exists = conn.execute(
                    "SELECT id FROM users WHERE email = ?", (email,)
                ).fetchone()
                if exists is None:
                    return self._error(400, "该邮箱未注册")
            elif purpose == "change_email":
                exists = conn.execute(
                    "SELECT id FROM users WHERE email = ?", (email,)
                ).fetchone()
                if exists:
                    return self._error(400, "该邮箱已被账号使用，请填写其他邮箱")

            # 60 秒重发冷却
            last = conn.execute(
                """
                SELECT created_at FROM verification_codes
                WHERE email = ? AND purpose = ?
                ORDER BY id DESC LIMIT 1
                """,
                (email, purpose),
            ).fetchone()
            if last is not None:
                created = last["created_at"]
                try:
                    created_ts = datetime.datetime.strptime(
                        created, "%Y-%m-%dT%H:%M:%S.%fZ"
                    ).replace(tzinfo=datetime.timezone.utc)
                    if (
                        datetime.datetime.now(datetime.timezone.utc)
                        - created_ts
                    ).total_seconds() < CODE_RESEND_COOLDOWN:
                        return self._error(
                            429, f"发送过于频繁，请 {CODE_RESEND_COOLDOWN} 秒后再试"
                        )
                except ValueError:
                    pass

            code = generate_code()
            conn.execute(
                "DELETE FROM verification_codes WHERE email = ? AND purpose = ?",
                (email, purpose),
            )
            conn.execute(
                """
                INSERT INTO verification_codes
                    (email, code, purpose, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    email,
                    code,
                    purpose,
                    now_iso(),
                    expires_in_iso(CODE_TTL_SECONDS),
                ),
            )
            conn.commit()

        if not send_verification_email(email, code, purpose):
            # A delivery failure must not claim success or start a resend cooldown.
            with db_connect() as conn:
                conn.execute(
                    "DELETE FROM verification_codes WHERE email = ? AND purpose = ? AND code = ?",
                    (email, purpose, code),
                )
            return self._error(503, "验证码邮件发送失败，请稍后重新发送")
        self._send_json({"ok": True, "message": "验证码已发送"})

    def handle_register(self, web_session=False):
        if rate_limited("register:" + self._client_key()):
            return self._error(429, "操作过于频繁，请稍后再试")
        body = self._read_body()
        email = body_text(body, "username").strip().lower()
        password = body_text(body, "password")
        code = body_text(body, "code").strip()
        if not is_valid_email(email):
            return self._error(400, "请输入正确的邮箱地址")
        if len(password) < 4:
            return self._error(400, "密码至少需要 4 位")
        if len(password) > 64:
            return self._error(400, "密码过长，请控制在 64 位以内")
        ok, msg = verify_code(email, code, "register")
        if not ok:
            return self._error(400, msg)
        with db_connect() as conn:
            exists = conn.execute(
                "SELECT id FROM users WHERE email = ?", (email,)
            ).fetchone()
            if exists:
                return self._error(400, "该邮箱已注册，请直接登录")
            salt = secrets.token_hex(16)
            cur = conn.execute(
                """
                INSERT INTO users (email, password_hash, salt, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (email, hash_password(password, salt), salt, now_iso()),
            )
            user_id = cur.lastrowid
            token = create_session(conn, user_id, account_sessions.session_metadata(body, web_session))
            remember_token = ""
            if web_session and body.get("remember_device", True) is not False:
                remember_token = create_remember_token(conn, user_id)
            row = conn.execute(
                "SELECT * FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            upsert_device(
                conn,
                user_id,
                str(body.get("id") or ""),
                str(body.get("uuid") or ""),
                body.get("deviceInfo") if isinstance(body.get("deviceInfo"), dict) else {},
            )
        payload, headers = auth_response(token, row, web_session, remember_token=remember_token)
        self._send_json(payload, extra_headers=headers)

    def handle_reset_password(self):
        if rate_limited("reset:" + self._client_key()):
            return self._error(429, "操作过于频繁，请稍后再试")
        body = self._read_body()
        email = body_text(body, "email").strip().lower()
        code = body_text(body, "code").strip()
        password = body_text(body, "password")
        if not is_valid_email(email):
            return self._error(400, "请输入正确的邮箱地址")
        if len(password) < 4:
            return self._error(400, "密码至少需要 4 位")
        if len(password) > 64:
            return self._error(400, "密码过长，请控制在 64 位以内")
        ok, msg = verify_code(email, code, "reset")
        if not ok:
            return self._error(400, msg)
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE email = ?", (email,)
            ).fetchone()
            if row is None:
                return self._error(400, "该邮箱未注册")
            salt = row["salt"]
            conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (hash_password(password, salt), row["id"]),
            )
            # 密码重置后强制全部设备重新登录并清除本机快捷登录凭据
            conn.execute("DELETE FROM tokens WHERE user_id = ?", (row["id"],))
            conn.execute("DELETE FROM web_remember_tokens WHERE user_id = ?", (row["id"],))
            conn.commit()
        self._send_json({"ok": True, "message": "密码已重置，请使用新密码登录"})

    def handle_change_email(self):
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        body = self._read_body()
        new_email = body_text(body, "new_email").strip().lower()
        code = body_text(body, "code").strip()
        password = body_text(body, "password")
        if not is_valid_email(new_email):
            return self._error(400, "请输入正确的邮箱地址")
        if not password:
            return self._error(400, "请输入当前密码")
        if not verify_password(password, user["salt"], user["password_hash"]):
            return self._error(400, "当前密码错误")
        ok, msg = verify_code(new_email, code, "change_email")
        if not ok:
            return self._error(400, msg)
        with db_connect() as conn:
            taken = conn.execute(
                "SELECT id FROM users WHERE email = ? AND id != ?",
                (new_email, user["id"]),
            ).fetchone()
            if taken:
                return self._error(400, "该邮箱已被其他账号使用")
            conn.execute(
                "UPDATE users SET email = ? WHERE id = ?",
                (new_email, user["id"]),
            )
            conn.commit()
            row = conn.execute(
                "SELECT * FROM users WHERE id = ?", (user["id"],)
            ).fetchone()
        self._send_json({"ok": True, "user": user_to_payload(row)})

    def handle_login(self, web_session=False):
        if rate_limited("login:" + self._client_key()):
            return self._error(429, "操作过于频繁，请稍后再试")
        body = self._read_body()
        email = body_text(body, "username").strip().lower()
        password = body_text(body, "password")
        if not email or not password:
            return self._error(400, "请输入邮箱和密码")
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE email = ?", (email,)
            ).fetchone()
            if row is None or not verify_password(password, row["salt"], row["password_hash"]):
                return self._error(401, "邮箱或密码错误")
            if row["status"] == 0:
                return self._error(403, "账号已被禁用")
            token = create_session(conn, row["id"], account_sessions.session_metadata(body, web_session))
            remember_token = ""
            old_remember = self._remember_cookie_token() if web_session else ""
            if old_remember:
                conn.execute("DELETE FROM web_remember_tokens WHERE token_hash = ?", (hash_remember_token(old_remember),))
            if web_session and body.get("remember_device", True) is not False:
                remember_token = create_remember_token(conn, row["id"])
            upsert_device(
                conn,
                row["id"],
                str(body.get("id") or ""),
                str(body.get("uuid") or ""),
                body.get("deviceInfo") if isinstance(body.get("deviceInfo"), dict) else {},
            )
        payload, headers = auth_response(token, row, web_session, remember_token=remember_token)
        if web_session and body.get("remember_device", True) is False and old_remember:
            headers["Set-Cookie"] = [
                format_web_cookie(WEB_REMEMBER_COOKIE_NAME, "", 0),
                *headers["Set-Cookie"],
            ]
        self._send_json(payload, extra_headers=headers)

    def handle_remembered(self):
        raw = self._remember_cookie_token()
        if not raw:
            return self._send_json({"remembered": None})
        with db_connect() as conn:
            row = conn.execute(
                """
                SELECT u.* FROM web_remember_tokens r
                JOIN users u ON u.id = r.user_id
                WHERE r.token_hash = ? AND r.expires_at > ? AND u.status = 1
                """,
                (hash_remember_token(raw), now_iso()),
            ).fetchone()
        if row is None:
            return self._send_json(
                {"remembered": None},
                extra_headers={"Set-Cookie": format_web_cookie(WEB_REMEMBER_COOKIE_NAME, "", 0)},
            )
        self._send_json({"remembered": {
            "email": row["email"],
            "display_name": row["display_name"] if "display_name" in row.keys() else "",
            "avatar": row["avatar"] if "avatar" in row.keys() else "",
        }})

    def handle_quick_login(self):
        if rate_limited("quick-login:" + self._client_key()):
            return self._error(429, "操作过于频繁，请稍后再试")
        raw = self._remember_cookie_token()
        if not raw:
            return self._error(401, "本机未保存快捷登录凭据，请使用密码登录")
        token_hash = hash_remember_token(raw)
        body = self._read_body()
        with db_connect() as conn:
            row = conn.execute(
                """
                SELECT u.* FROM web_remember_tokens r
                JOIN users u ON u.id = r.user_id
                WHERE r.token_hash = ? AND r.expires_at > ?
                """,
                (token_hash, now_iso()),
            ).fetchone()
            if row is None:
                return self._error(401, "快捷登录凭据已失效，请重新输入密码登录")
            if row["status"] == 0:
                conn.execute("DELETE FROM web_remember_tokens WHERE token_hash = ?", (token_hash,))
                conn.commit()
                return self._error(403, "账号已被禁用")
            conn.execute("DELETE FROM web_remember_tokens WHERE token_hash = ?", (token_hash,))
            token = create_session(conn, row["id"], account_sessions.session_metadata(body, web_session=True))
            next_remember = create_remember_token(conn, row["id"])
        payload, headers = auth_response(token, row, web_session=True, remember_token=next_remember)
        self._send_json(payload, extra_headers=headers)

    def handle_forget_device(self):
        raw = self._remember_cookie_token()
        if raw:
            with db_connect() as conn:
                conn.execute("DELETE FROM web_remember_tokens WHERE token_hash = ?", (hash_remember_token(raw),))
                conn.commit()
        self._send_json(
            {"ok": True},
            extra_headers={"Set-Cookie": format_web_cookie(WEB_REMEMBER_COOKIE_NAME, "", 0)},
        )

    def handle_current_user(self):
        row = self._auth_user()
        if row is None:
            return self._error(401, "登录已失效，请重新登录")
        body = self._read_body()
        cookie_token = self._cookie_token()
        is_cookie_auth = bool(cookie_token) and not bool(self._bearer_token())
        with db_connect() as conn:
            upsert_device(
                conn,
                row["id"],
                str(body.get("id") or ""),
                str(body.get("uuid") or ""),
                body.get("deviceInfo") if isinstance(body.get("deviceInfo"), dict) else {},
            )
            account_sessions.refresh_session_metadata(
                conn, row["id"], self._session_token(), body, now_iso())
            if is_cookie_auth:
                # Sliding renewal keeps active browsers signed in without repeated re-login.
                conn.execute(
                    "UPDATE tokens SET expires_at = ? WHERE token = ? AND user_id = ?",
                    (expires_iso(), cookie_token, row["id"]),
                )
        extra = {}
        if is_cookie_auth:
            extra["Set-Cookie"] = format_web_cookie(WEB_COOKIE_NAME, cookie_token, COOKIE_MAX_AGE)
        self._send_json(user_to_payload(row), extra_headers=extra)

    def handle_device_heartbeat(self):
        # Account ownership comes only from the authenticated session. Native
        # service sysinfo/heartbeat bodies and claimed usernames are not proof.
        has_auth = bool((self.headers.get("Authorization") or "").strip()) or bool(self._cookie_token())
        if not has_auth:
            self._read_body()
            return self._send_json({})
        row = self._auth_user()
        if row is None:
            return self._error(401, "登录已失效，请重新登录")
        body = self._read_body()
        device_id = body_text(body, "id").strip()
        uuid = body_text(body, "uuid").strip()
        info = body.get("deviceInfo", {})
        if (uuid in ("", "0", "NA", "null", "unknown") or len(uuid) > 512 or len(device_id) > 256
                or ("id" in body and not isinstance(body["id"], str))
                or not isinstance(info, dict)
                or any(not isinstance(info.get(key, ""), str)
                       or len(info.get(key, "")) > 512 for key in ("os", "name"))):
            return self._error(400, "设备登记信息无效，请重新登录后重试")
        with db_connect() as conn:
            upsert_device(conn, row["id"], device_id, uuid, info)
            conn.execute(
                "UPDATE devices SET last_ip = ? WHERE user_id = ? AND uuid = ?",
                (self._client_key(), row["id"], uuid),
            )
            account_sessions.refresh_session_metadata(
                conn, row["id"], self._session_token(), body, now_iso())
        self._send_json({"ok": True})

    def handle_logout(self, web_session=False):
        token = self._session_token()
        body = self._read_body() if web_session else {}
        forget_device = bool(body.get("forget_device"))
        if token:
            with db_connect() as conn:
                conn.execute("DELETE FROM tokens WHERE token = ?", (token,))
                if web_session and forget_device:
                    raw_rem = self._remember_cookie_token()
                    if raw_rem:
                        conn.execute("DELETE FROM web_remember_tokens WHERE token_hash = ?", (hash_remember_token(raw_rem),))
                conn.commit()
        headers = {}
        if web_session:
            cookies = [format_web_cookie(WEB_COOKIE_NAME, "", 0)]
            if forget_device:
                cookies.insert(0, format_web_cookie(WEB_REMEMBER_COOKIE_NAME, "", 0))
            headers["Set-Cookie"] = cookies
        self._send_json({"ok": True}, extra_headers=headers)

    def handle_sessions(self):
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        with db_connect() as conn:
            data = account_sessions.list_sessions(conn, user["id"], self._session_token(), now_iso())
        self._send_json({"sessions": data})

    def handle_revoke_session(self, session_id):
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        if not account_sessions.SESSION_ID.fullmatch(session_id):
            return self._error(404, "登录会话不存在")
        try:
            body_size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._error(400, "请求无效")
        if body_size > 4096:
            return self._error(413, "请求内容过大")
        password = body_text(self._read_body(), "password")
        if not password or len(password) > 512:
            return self._error(400, "请输入当前密码")
        limiter_key = (user["id"], self._client_key())
        attempt = _session_revoke_attempts.begin(limiter_key)
        if attempt is None:
            return self._error(429, "密码验证过于频繁，请15分钟后再试")
        password_failed = False
        try:
            with db_connect() as conn:
                # Authentication and target ownership are rechecked under one
                # write transaction; a concurrent logout/reset cannot race it.
                conn.execute("BEGIN IMMEDIATE")
                current_token = self._session_token()
                current = conn.execute(
                    "SELECT u.* FROM tokens t JOIN users u ON u.id=t.user_id "
                    "WHERE t.token=? AND t.user_id=? AND t.expires_at>? AND u.status=1",
                    (current_token, user["id"], now_iso()),
                ).fetchone()
                if current is None:
                    return self._error(401, "登录已失效，请重新登录")
                if not verify_password(password, current["salt"], current["password_hash"]):
                    password_failed = True
                    return self._error(403, "当前密码不正确")
                target = conn.execute(
                    "SELECT token FROM tokens WHERE session_id=? AND user_id=? AND expires_at>?",
                    (session_id, user["id"], now_iso()),
                ).fetchone()
                if target is None:
                    return self._error(404, "登录会话不存在")
                if hmac.compare_digest(target["token"], current_token):
                    return self._error(409, "当前会话请使用退出本账号操作")
                conn.execute("DELETE FROM tokens WHERE session_id=? AND user_id=?",
                             (session_id, user["id"]))
            self._send_json({"revoked": True})
        finally:
            password = ""
            _session_revoke_attempts.finish(limiter_key, attempt, password_failed)

    def handle_peers(self):
        """登录账号下的设备列表（我的设备）。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        with db_connect() as conn:
            rows = conn.execute(
                "SELECT * FROM devices WHERE user_id = ? ORDER BY last_login DESC",
                (user["id"],),
            ).fetchall()
            latest_owner = {}
            for lr in conn.execute(
                "SELECT REPLACE(TRIM(id), ' ', '') AS clean_id, user_id, last_login "
                "FROM devices WHERE TRIM(id) != '' ORDER BY last_login DESC"
            ).fetchall():
                cid = lr["clean_id"]
                if cid not in latest_owner:
                    latest_owner[cid] = (lr["user_id"], lr["last_login"] or "")
        client_ip = self._client_key()
        hbbs_ips = get_hbbs_live_ips()
        raw_items = []
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        for r in rows:
            device_id = r["id"].strip()
            if device_id in ("0", "NA", "null", "unknown"):
                device_id = ""
            alias = ""
            last_ip = ""
            try:
                alias = (r["alias"] or "").strip()
            except (KeyError, IndexError):
                alias = ""
            try:
                last_ip = (r["last_ip"] or "").strip()
            except (KeyError, IndexError):
                last_ip = ""
            info = {
                "os": r["os"],
                "device_name": alias or r["device_name"],
                "original_name": r["device_name"],
            }
            controller_only = r["os"].lower() in ("ios", "ipados")
            clean_id = device_id.replace(" ", "")
            own_last_login = r["last_login"] or ""
            owner_info = latest_owner.get(clean_id)
            switched_account = bool(
                clean_id
                and not controller_only
                and owner_info is not None
                and owner_info[0] != user["id"]
                and owner_info[1] > own_last_login
            )
            last_login = own_last_login
            online = False
            if not controller_only and not switched_account and last_login:
                try:
                    ts = last_login.strip()
                    if ts.endswith("Z"):
                        ts = ts[:-1] + "+00:00"
                    dt = datetime.datetime.fromisoformat(ts)
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=datetime.timezone.utc)
                    online = (now_utc - dt.astimezone(datetime.timezone.utc)).total_seconds() <= 180
                except (ValueError, TypeError):
                    online = False
            # Fallback to authoritative hbbs presence when GUI window is closed
            # (background Windows service stays connected to hbbs without /api/heartbeat).
            if not online and not controller_only and not switched_account and clean_id:
                online = probe_hbbs_online(clean_id)
            raw_items.append(
                {
                    "id": device_id,
                    "uuid": r["uuid"],
                    "info": info,
                    # Derived from authenticated /api/heartbeat freshness (<= 180s).
                    "status": 1 if online else 0,
                    "online": online,
                    "switched_account": switched_account,
                    "is_self": False,
                    "can_connect": bool(device_id) and not controller_only,
                    "controller_only": controller_only,
                    "last_login": last_login,
                    "user": user["email"],
                    "user_name": user["email"],
                    "device_group_name": None,
                    "note": alias,
                    "_ip": hbbs_ips.get(clean_id) or last_ip,
                }
            )
        # Auto-detect "本机" safely: only match when the caller's browser OS family is compatible
        # with the device OS (so an iPhone/Android on the same home WiFi never locks out the PC!).
        ua = (self.headers.get("User-Agent") or "").lower()
        caller_is_mobile = any(k in ua for k in ("iphone", "ipad", "ipod", "android", "harmonyos", "openharmony", "mobile"))
        caller_is_win = (not caller_is_mobile) and ("windows" in ua)
        caller_is_mac = (not caller_is_mobile) and ("macintosh" in ua or "mac os x" in ua)
        caller_is_linux = (not caller_is_mobile) and ("linux" in ua)

        def _ua_matches_device(item) -> bool:
            dev_os = ((item.get("info") or {}).get("os") or "").lower()
            if caller_is_mobile:
                if "android" in ua:
                    return "android" in dev_os
                # iOS/iPadOS are controller-only and cannot be controlled remotely
                return False
            if caller_is_win:
                return "win" in dev_os
            if caller_is_mac:
                return "mac" in dev_os or "darwin" in dev_os
            if caller_is_linux:
                return "linux" in dev_os and "android" not in dev_os
            return False

        ip_matches = [
            item for item in raw_items
            if item["online"] and not item["controller_only"] and item["_ip"] and item["_ip"] == client_ip and _ua_matches_device(item)
        ]
        if len(ip_matches) == 1:
            ip_matches[0]["is_self"] = True
            ip_matches[0]["can_connect"] = False
        for item in raw_items:
            item.pop("_ip", None)
        data = raw_items
        online_first = sorted([d for d in data if d["online"]], key=lambda d: d["last_login"] or "", reverse=True)
        offline_rest = sorted([d for d in data if not d["online"]], key=lambda d: d["last_login"] or "", reverse=True)
        data = online_first + offline_rest
        self._send_json({"total": len(data), "data": data})

    def handle_same_account_issue(self):
        """同账号免密连接：控制端为同一账号已登记目标设备申请一次性短效票据。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        if rate_limited(f"same_account_issue:{user['id']}", limit=30):
            return self._error(429, "操作过于频繁，请稍后再试")
        body = self._read_body()
        target_id = body_text(body, "target_id").replace(" ", "").strip()
        challenge = body_text(body, "challenge").strip()
        salt = body_text(body, "salt").strip()
        if (
            not target_id
            or len(target_id) > 128
            or not challenge
            or len(challenge) > 256
            or not salt
            or len(salt) > 256
        ):
            return self._error(400, "同账号认证参数无效")
        now = now_iso()
        expires_at = expires_in_iso(SAME_ACCOUNT_TICKET_TTL_SECONDS)
        with db_connect() as conn:
            conn.execute("DELETE FROM same_account_tickets WHERE expires_at <= ?", (now,))
            owned = conn.execute(
                "SELECT 1 FROM devices WHERE user_id = ? AND REPLACE(TRIM(id), ' ', '') = ? LIMIT 1",
                (user["id"], target_id),
            ).fetchone()
            if owned is None:
                return self._send_json({"allowed": False})
            ticket = secrets.token_urlsafe(32)
            conn.execute(
                "INSERT INTO same_account_tickets (ticket, user_id, target_id, challenge, salt, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (ticket, user["id"], target_id, challenge, salt, now, expires_at),
            )
            conn.execute(
                """
                DELETE FROM same_account_tickets
                WHERE user_id = ? AND ticket NOT IN (
                    SELECT ticket FROM same_account_tickets
                    WHERE user_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ?
                )
                """,
                (user["id"], user["id"], SAME_ACCOUNT_MAX_TICKETS_PER_USER),
            )
        self._send_json({"allowed": True, "ticket": ticket})

    def handle_same_account_verify(self):
        """同账号免密连接：被控端用自身有效登录态原子核销一次性票据。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        body = self._read_body()
        ticket = body_text(body, "ticket").strip()
        target_id = body_text(body, "target_id").replace(" ", "").strip()
        challenge = body_text(body, "challenge").strip()
        salt = body_text(body, "salt").strip()
        if (
            not ticket
            or len(ticket) > 256
            or not target_id
            or len(target_id) > 128
            or not challenge
            or len(challenge) > 256
            or not salt
            or len(salt) > 256
        ):
            return self._send_json({"verified": False})
        now = now_iso()
        matched = False
        with db_connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM same_account_tickets WHERE expires_at <= ?", (now,))
            row = conn.execute(
                "SELECT * FROM same_account_tickets WHERE ticket = ?", (ticket,)
            ).fetchone()
            if row is not None:
                conn.execute("DELETE FROM same_account_tickets WHERE ticket = ?", (ticket,))
                matched = (
                    row["expires_at"] > now
                    and row["user_id"] == user["id"]
                    and hmac.compare_digest(row["target_id"], target_id)
                    and hmac.compare_digest(row["challenge"], challenge)
                    and hmac.compare_digest(row["salt"], salt)
                )
        self._send_json({"verified": bool(matched)})

    def handle_change_password(self):
        """已登录账号通过原密码直接修改密码。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        if rate_limited(f"change_pwd:{user['id']}", limit=10):
            return self._error(429, "操作过于频繁，请稍后再试")
        body = self._read_body()
        old_password = body_text(body, "old_password")
        new_password = body_text(body, "new_password")
        if not old_password:
            return self._error(400, "请输入当前密码")
        if not verify_password(old_password, user["salt"], user["password_hash"]):
            return self._error(400, "当前密码不正确")
        if len(new_password) < 4:
            return self._error(400, "新密码至少需要 4 位")
        if len(new_password) > 64:
            return self._error(400, "新密码过长，请控制在 64 位以内")
        current_token = self._session_token()
        with db_connect() as conn:
            conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (hash_password(new_password, user["salt"]), user["id"]),
            )
            # Revoke other sessions and all remembered device tokens on password change.
            conn.execute(
                "DELETE FROM tokens WHERE user_id = ? AND token != ?",
                (user["id"], current_token),
            )
            conn.execute("DELETE FROM web_remember_tokens WHERE user_id = ?", (user["id"],))
            conn.commit()
        self._send_json({"ok": True, "message": "密码已修改，其他设备需重新登录"})

    def handle_update_profile(self):
        """更新当前登录账号的昵称与头像。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        body = self._read_body()
        display_name = body.get("display_name")
        avatar = body.get("avatar")
        new_name = user["display_name"]
        new_avatar = user["avatar"]
        if display_name is not None:
            if not isinstance(display_name, str):
                return self._error(400, "昵称格式无效")
            new_name = display_name.strip()
            if len(new_name) > 32:
                return self._error(400, "昵称过长，请控制在 32 个字符以内")
        if avatar is not None:
            if not isinstance(avatar, str):
                return self._error(400, "头像格式无效")
            cleaned = avatar.strip()
            if cleaned and not (
                cleaned.startswith("data:image/png;base64,")
                or cleaned.startswith("data:image/jpeg;base64,")
                or cleaned.startswith("data:image/webp;base64,")
            ):
                return self._error(400, "仅支持 PNG / JPEG / WebP 头像")
            if len(cleaned) > 180_000:
                return self._error(400, "头像图片过大，请换一张小图")
            new_avatar = cleaned
        with db_connect() as conn:
            conn.execute(
                "UPDATE users SET display_name = ?, avatar = ? WHERE id = ?",
                (new_name, new_avatar, user["id"]),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        self._send_json({"ok": True, "user": user_to_payload(row)})

    def handle_rename_device(self, uuid):
        """重命名当前账号下的设备备注名。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        uuid = (uuid or "").strip()
        if not uuid:
            return self._error(400, "缺少设备标识")
        body = self._read_body()
        alias = body_text(body, "name").strip()
        if len(alias) > 64:
            return self._error(400, "设备名称过长，请控制在 64 个字符以内")
        with db_connect() as conn:
            cur = conn.execute(
                "UPDATE devices SET alias = ? WHERE user_id = ? AND uuid = ?",
                (alias, user["id"], uuid),
            )
            conn.commit()
            if cur.rowcount == 0:
                return self._error(404, "未找到该设备")
        self._send_json({"ok": True, "name": alias})

    def handle_delete_device(self, uuid):
        """删除当前账号下的设备记录。"""
        user = self._auth_user()
        if user is None:
            return self._error(401, "登录已失效，请重新登录")
        uuid = (uuid or "").strip()
        if not uuid:
            return self._error(400, "缺少设备标识")
        with db_connect() as conn:
            conn.execute(
                "DELETE FROM devices WHERE user_id = ? AND uuid = ?",
                (user["id"], uuid),
            )
            conn.commit()
        self._send_json({"ok": True})

    def handle_login_options(self):
        self._send_raw("[]")

    def handle_health(self):
        self._send_json({"ok": True, "service": "linkremote-api", "time": now_iso()})

    def handle_version(self, platform):
        try:
            with open(RELEASE_MANIFEST_PATH, "r", encoding="utf-8") as source:
                release = json.load(source)
        except (OSError, ValueError):
            release = {}
        if not isinstance(release, dict):
            release = {}
        key = "windows_x64" if platform == "windows" else "android_arm64"
        url = release.get(key, "") if platform in ("windows", "android", "") else ""
        if not isinstance(url, str) or not url.startswith(
            "https://zperme.top/download/LinkRemote-"
        ) or not url.endswith(".exe" if key == "windows_x64" else ".apk"):
            url = ""
        self._send_json({"url": url}, extra_headers={"Cache-Control": "no-store"})

    def handle_client_config(self):
        cfg = dict(DEFAULT_CLIENT_CONFIG)
        try:
            with open(CLIENT_CONFIG_PATH, "r", encoding="utf-8") as source:
                loaded = json.load(source)
            if isinstance(loaded, dict):
                for key in DEFAULT_CLIENT_CONFIG:
                    if key in loaded and type(loaded[key]) is type(DEFAULT_CLIENT_CONFIG[key]):
                        cfg[key] = loaded[key]
        except (OSError, ValueError):
            pass
        if not str(cfg.get("web_control_url", "")).startswith("https://"):
            cfg["web_control_url"] = DEFAULT_CLIENT_CONFIG["web_control_url"]
        self._send_json(cfg, extra_headers={"Cache-Control": "no-store"})

    def handle_static(self, path):
        entry = STATIC_FILES.get(path)
        if entry is None:
            return self._error(404, "Not Found")
        relative, content_type, cache_control = entry
        try:
            with open(os.path.join(WEB_DIR, relative), "rb") as source:
                body = source.read()
        except OSError:
            return self._error(404, "Not Found")
        self._send(
            body,
            content_type=content_type,
            extra_headers={"Cache-Control": cache_control},
        )

    # ---- routing ----

    def _route(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        # The website shares zperme.top with another app whose /api/ route must
        # remain untouched. Native clients still use the unprefixed API.
        if path == WEB_PREFIX:
            path = "/"
        elif path.startswith(WEB_PREFIX + "/"):
            path = path[len(WEB_PREFIX):]
        method = "GET" if self.command.upper() == "HEAD" else self.command.upper()

        if method == "OPTIONS":
            if not self._origin_allowed():
                return self._error(403, "请求来源不受信任")
            return self._send(b"", status=204, content_type="text/plain")

        if self._requires_origin_check(path, method) and not self._origin_allowed():
            return self._error(403, "请求来源不受信任")

        if path == "/api/health":
            return self.handle_health()
        if path == "/api/version/latest" and method == "GET":
            platform = parse_qs(parsed.query).get("platform", [""])[0].lower()
            return self.handle_version(platform)
        if path == "/api/client-config" and method == "GET":
            return self.handle_client_config()

        if path == "/api/register" and method == "POST":
            return self.handle_register()
        if path == "/api/web/register" and method == "POST":
            return self.handle_register(web_session=True)
        if path == "/api/login" and method == "POST":
            return self.handle_login()
        if path == "/api/web/login" and method == "POST":
            return self.handle_login(web_session=True)
        if path == "/api/web/remembered" and method == "GET":
            return self.handle_remembered()
        if path == "/api/web/quick-login" and method == "POST":
            return self.handle_quick_login()
        if path == "/api/web/forget-device" and method == "POST":
            return self.handle_forget_device()
        if path == "/api/currentUser" and method == "POST":
            return self.handle_current_user()
        if path == "/api/heartbeat" and method == "POST":
            return self.handle_device_heartbeat()
        if path == "/api/sysinfo" and method == "POST":
            self._read_body()
            return self._send_json({})
        if path == "/api/logout" and method == "POST":
            return self.handle_logout()
        if path == "/api/web/logout" and method == "POST":
            return self.handle_logout(web_session=True)
        if path == "/api/send-code" and method == "POST":
            return self.handle_send_code()
        if path == "/api/reset-password" and method == "POST":
            return self.handle_reset_password()
        if path == "/api/change-email" and method == "POST":
            return self.handle_change_email()
        if path == "/api/login-options" and method == "GET":
            return self.handle_login_options()
        if path == "/api/peers" and method == "GET":
            return self.handle_peers()
        if path == "/api/same-account-auth/issue" and method == "POST":
            return self.handle_same_account_issue()
        if path == "/api/same-account-auth/verify" and method == "POST":
            return self.handle_same_account_verify()
        if path == "/api/sessions" and method == "GET":
            return self.handle_sessions()
        if path.startswith("/api/sessions/") and path.endswith("/revoke") and method == "POST":
            return self.handle_revoke_session(unquote(path[len("/api/sessions/"):-len("/revoke")]))
        if path == "/api/profile" and method == "POST":
            return self.handle_update_profile()
        if path == "/api/change-password" and method == "POST":
            return self.handle_change_password()
        if path.startswith("/api/peers/") and path.endswith("/rename") and method == "POST":
            return self.handle_rename_device(unquote(path[len("/api/peers/"):-len("/rename")]))
        if path.startswith("/api/peers/") and method == "DELETE":
            return self.handle_delete_device(unquote(path.rsplit("/", 1)[-1]))

        # 地址簿（兼容客户端契约）
        if path == "/api/ab" or path.startswith("/api/ab/"):
            if method == "GET":
                # GET /api/ab: 空地址簿返回字符串 null（客户端视为正常空 AB）
                if path == "/api/ab":
                    return self._send_raw("null")
                # 其他 /api/ab/* GET 返回空列表结构
                return self._send_json({"total": 0, "data": []})
            if method in ("POST", "PUT", "DELETE"):
                return self._send_raw("null")

        # 分组 / 用户 / 设备列表（客户端拉取失败仅提示，不影响主功能）
        if method == "GET" and (
            path == "/api/users"
            or path == "/api/device-group/accessible"
        ):
            return self._send_json({"total": 0, "data": []})

        if method == "GET" and not path.startswith("/api/"):
            return self.handle_static(path)

        self._error(404, "Not Found")

    def do_GET(self):
        self._route()

    def do_HEAD(self):
        self._route()

    def do_POST(self):
        self._route()

    def do_PUT(self):
        self._route()

    def do_DELETE(self):
        self._route()

    def do_OPTIONS(self):
        self._route()


class LinkRemoteHTTPServer(ThreadingHTTPServer):
    request_queue_size = 64
    allow_reuse_address = True
    daemon_threads = True


def make_server(host=HOST, port=PORT):
    return LinkRemoteHTTPServer((host, port), Handler)


def main():
    init_db()
    server = make_server()
    print(f"LinkRemote API listening on {HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
