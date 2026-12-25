import asyncio
import base64
from collections import defaultdict
import gc
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import string
import time
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from face_metrics import MEDIAPIPE_AVAILABLE, analyze_front_landmarks

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
KB_DIR = BASE_DIR / "knowledge_base"
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
DB_PATH = DATA_DIR / "mog_history.db"

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

RULES_PATH = KB_DIR / "rules_and_cases.json"
SYSTEM_PROMPT_PATH = KB_DIR / "system_prompt.md"

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
EXT_BY_MIME = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10MB

SESSION_COOKIE_NAME = "mog_session"
SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60  # 30 days
RATE_LIMIT_WINDOW_SECONDS = 300  # 5 minutes
RATE_LIMIT_MAX_ATTEMPTS = 12
_FAILED_ATTEMPTS: dict[str, list[float]] = defaultdict(list)

FALLBACK_MODELS = [
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-2.5-flash-lite",
    "gemini-2.5-pro",
]

app = FastAPI(title="Mog Face Analyzer & Roadmap Server", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"detail": f"Lỗi máy chủ nội bộ: {exc}"},
    )


def init_db() -> None:
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS scans (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                age INTEGER,
                gender TEXT,
                goal TEXT,
                overall_score REAL,
                potential_score REAL,
                used_model TEXT,
                front_image_url TEXT,
                side_image_url TEXT,
                landmarks_json TEXT,
                result_json TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS habits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scan_id TEXT,
                title TEXT NOT NULL,
                phase TEXT DEFAULT '7d',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS habit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                habit_id INTEGER NOT NULL,
                log_date TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 1,
                UNIQUE(habit_id, log_date),
                FOREIGN KEY(habit_id) REFERENCES habits(id) ON DELETE CASCADE
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS invite_codes (
                code TEXT PRIMARY KEY,
                label TEXT NOT NULL DEFAULT '',
                max_scans INTEGER NOT NULL DEFAULT 5,
                used_scans INTEGER NOT NULL DEFAULT 0,
                bound_token_hash TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                activated_at TEXT
            )
            """
        )
        # Safe migrations for existing scans & habits tables
        scan_cols = {r[1] for r in conn.execute("PRAGMA table_info(scans)").fetchall()}
        if "owner_code" not in scan_cols:
            conn.execute("ALTER TABLE scans ADD COLUMN owner_code TEXT NOT NULL DEFAULT 'ADMIN'")
        habit_cols = {r[1] for r in conn.execute("PRAGMA table_info(habits)").fetchall()}
        if "owner_code" not in habit_cols:
            conn.execute("ALTER TABLE habits ADD COLUMN owner_code TEXT NOT NULL DEFAULT 'ADMIN'")
        conn.commit()


init_db()


def _get_admin_access_key() -> str:
    return os.getenv("ADMIN_ACCESS_KEY", "").strip()


def _get_session_secret() -> bytes:
    secret = os.getenv("SESSION_SECRET", "").strip()
    if secret:
        return secret.encode("utf-8")
    admin_key = _get_admin_access_key() or "mog-ai-default-dev-secret"
    return hashlib.sha256(f"mog-session::{admin_key}".encode("utf-8")).digest()


def _sha256_hex(val: str) -> str:
    return hashlib.sha256(val.encode("utf-8")).hexdigest()


def _get_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "").strip()
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _check_rate_limit(request: Request) -> None:
    ip = _get_client_ip(request)
    now = time.time()
    recent = [ts for ts in _FAILED_ATTEMPTS[ip] if now - ts < RATE_LIMIT_WINDOW_SECONDS]
    _FAILED_ATTEMPTS[ip] = recent
    if len(recent) >= RATE_LIMIT_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=429,
            detail="Quá nhiều lần thử sai. Vui lòng chờ 5 phút rồi thử lại.",
        )


def _record_failed_attempt(request: Request) -> None:
    ip = _get_client_ip(request)
    _FAILED_ATTEMPTS[ip].append(time.time())


def _is_https_request(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "").lower()
    return proto == "https" or request.url.scheme == "https"


def _sign_session(payload: dict) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii")
    sig = hmac.new(_get_session_secret(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _decode_session(cookie_val: str) -> Optional[dict]:
    if not cookie_val or "." not in cookie_val:
        return None
    b64, sig = cookie_val.rsplit(".", 1)
    expected = hmac.new(_get_session_secret(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(b64.encode("ascii")).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    if float(payload.get("exp", 0)) < time.time():
        return None
    return payload


def _set_session_cookie(response: Response, request: Request, payload: dict) -> None:
    token = _sign_session(payload)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path="/",
    )


def get_current_session(request: Request) -> Optional[dict]:
    cookie_val = request.cookies.get(SESSION_COOKIE_NAME, "")
    payload = _decode_session(cookie_val)
    if not payload:
        return None

    role = payload.get("role")
    code = payload.get("code")
    if role == "admin" and code == "ADMIN":
        return {
            "role": "admin",
            "code": "ADMIN",
            "label": "Admin",
            "max_scans": None,
            "used_scans": 0,
            "remaining_scans": None,
        }

    if role == "guest" and code:
        tok = str(payload.get("tok", ""))
        if not tok:
            return None
        tok_hash = _sha256_hex(tok)
        with sqlite3.connect(DB_PATH) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
                (code,),
            ).fetchone()
        if not row or row["is_active"] != 1 or not row["bound_token_hash"]:
            return None
        if not hmac.compare_digest(str(row["bound_token_hash"]), tok_hash):
            return None
        max_scans = int(row["max_scans"])
        used_scans = int(row["used_scans"])
        return {
            "role": "guest",
            "code": row["code"],
            "label": row["label"] or row["code"],
            "max_scans": max_scans,
            "used_scans": used_scans,
            "remaining_scans": max(0, max_scans - used_scans),
        }

    return None


def require_session(request: Request) -> dict:
    sess = get_current_session(request)
    if not sess:
        raise HTTPException(status_code=401, detail="Vui lòng đăng nhập hoặc mở đường dẫn hợp lệ để tiếp tục.")
    return sess


def require_admin(request: Request) -> dict:
    sess = require_session(request)
    if sess.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Chỉ quản trị viên mới có quyền thực hiện thao tác này.")
    return sess


def _generate_invite_code(length: int = 10) -> str:
    alphabet = string.ascii_lowercase + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(length))


def _render_link_error_html(message: str) -> HTMLResponse:
    html = f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MOG AI — Liên kết không khả dụng</title>
  <style>
    body {{
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: #0b0f17; color: #e6edf7; font-family: system-ui, -apple-system, Segoe UI, sans-serif;
      padding: 20px;
    }}
    .box {{
      max-width: 440px; width: 100%; background: #131a26; border: 1px solid #263248;
      border-radius: 16px; padding: 28px 24px; text-align: center;
    }}
    h1 {{ margin: 0 0 10px; font-size: 1.35rem; color: #fca5a5; }}
    p {{ margin: 0 0 20px; color: #93a4be; line-height: 1.55; font-size: 0.95rem; }}
    a {{
      display: inline-block; padding: 11px 18px; border-radius: 10px; text-decoration: none;
      background: linear-gradient(90deg, #3b82f6, #22d3ee); color: #06101f; font-weight: 700;
    }}
  </style>
</head>
<body>
  <div class="box">
    <h1>Liên kết không khả dụng</h1>
    <p>{message}</p>
    <a href="/">Về trang đăng nhập MOG AI</a>
  </div>
</body>
</html>"""
    return HTMLResponse(content=html, status_code=403)


def get_model_name() -> str:
    model = os.getenv("GEMINI_MODEL", "gemini-3.5-flash").strip()
    if not model or model == "gemini-2.5-flash":
        return "gemini-3.5-flash"
    return model


def load_system_instruction() -> str:
    if not SYSTEM_PROMPT_PATH.exists() or not RULES_PATH.exists():
        raise RuntimeError(
            "Thiếu file trong thư mục knowledge_base/ (system_prompt.md hoặc rules_and_cases.json)."
        )
    prompt_text = SYSTEM_PROMPT_PATH.read_text(encoding="utf-8")
    rules_text = RULES_PATH.read_text(encoding="utf-8")
    return (
        f"{prompt_text}\n\n"
        f"## CƠ SỞ TRI THỨC BẮT BUỘC (rules_and_cases.json)\n"
        f"```json\n{rules_text}\n```"
    )


def load_case_videos_map() -> dict[str, list[dict[str, str]]]:
    if not RULES_PATH.exists():
        return {}
    try:
        data = json.loads(RULES_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}
    mapping: dict[str, list[dict[str, str]]] = {}
    for item in data.get("cases", []):
        cid = item.get("case_id")
        if not cid:
            continue
        videos = item.get("videos")
        if isinstance(videos, list):
            mapping[cid] = [
                {"title": str(v.get("title", "")), "url": str(v.get("url", ""))}
                for v in videos
                if isinstance(v, dict) and v.get("url")
            ]
        else:
            mapping[cid] = []
    return mapping


def attach_videos_to_cases(result: dict, overwrite: bool = True) -> dict:
    cases = result.get("detected_cases")
    if not isinstance(cases, list):
        return result
    videos_map = load_case_videos_map()
    for case in cases:
        if not isinstance(case, dict):
            continue
        cid = case.get("case_id", "")
        if overwrite or not case.get("videos"):
            case["videos"] = videos_map.get(cid, [])
    return result


def get_gemini_client() -> genai.Client:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key or api_key == "your_gemini_api_key_here":
        raise HTTPException(
            status_code=500,
            detail="Chưa cấu hình GEMINI_API_KEY trong file .env.",
        )
    return genai.Client(api_key=api_key)


def compute_habit_streak(conn: sqlite3.Connection, habit_id: int) -> int:
    rows = conn.execute(
        "SELECT log_date FROM habit_logs WHERE habit_id = ? AND completed = 1 ORDER BY log_date DESC",
        (habit_id,),
    ).fetchall()
    dates = {r[0] for r in rows}
    if not dates:
        return 0
    today = date.today()
    cur = today if today.isoformat() in dates else today - timedelta(days=1)
    streak = 0
    while cur.isoformat() in dates:
        streak += 1
        cur -= timedelta(days=1)
    return streak


class NewHabitRequest(BaseModel):
    title: str
    phase: str = "7d"


class LoginRequest(BaseModel):
    access_key: str
    device_id: Optional[str] = None


class ActivateGuestLinkRequest(BaseModel):
    device_id: str = ""


class CreateInviteCodeRequest(BaseModel):
    label: str = ""
    max_scans: int = Field(default=5, ge=1, le=500)


def _render_activate_link_html(code: str, label: str, remaining_scans: int, max_scans: int) -> HTMLResponse:
    safe_label = (label or code).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    safe_code = code.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")
    html = f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0f17" />
  <title>MOG AI — Kích hoạt đường dẫn</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: #0b0f17; color: #e6edf7; font-family: system-ui, -apple-system, Segoe UI, sans-serif;
      padding: 20px;
    }}
    .box {{
      max-width: 440px; width: 100%; background: #131a26; border: 1px solid #263248;
      border-radius: 16px; padding: 28px 22px; text-align: center;
    }}
    h1 {{
      margin: 0 0 8px; font-size: 1.5rem;
      background: linear-gradient(90deg, #60a5fa, #22d3ee);
      -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    }}
    .sub {{ margin: 0 0 16px; color: #93a4be; font-size: 0.94rem; line-height: 1.5; }}
    .pill {{
      display: inline-block; padding: 5px 12px; border-radius: 99px; font-size: 0.84rem; font-weight: 700;
      background: rgba(34, 197, 94, 0.16); border: 1px solid rgba(34, 197, 94, 0.4); color: #86efac;
      margin-bottom: 18px;
    }}
    .btn {{
      width: 100%; min-height: 48px; padding: 13px 18px; border: none; border-radius: 10px;
      background: linear-gradient(90deg, #3b82f6, #22d3ee); color: #06101f;
      font-weight: 700; font-size: 1rem; cursor: pointer;
    }}
    .btn:disabled {{ opacity: 0.6; cursor: not-allowed; }}
    .note {{ margin-top: 12px; font-size: 0.8rem; color: #93a4be; line-height: 1.45; }}
    .err {{
      display: none; margin-top: 14px; padding: 11px 12px; border-radius: 10px;
      background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fecaca; font-size: 0.88rem; text-align: left;
    }}
  </style>
</head>
<body>
  <div class="box">
    <h1>MOG AI</h1>
    <p class="sub">Xin chào <strong>{safe_label}</strong>.<br/>Bấm nút bên dưới để kích hoạt và mở ứng dụng trên thiết bị này.</p>
    <div class="pill">Còn {remaining_scans} / {max_scans} lượt chấm</div>
    <button id="activateBtn" class="btn" type="button">Bắt đầu / Kích hoạt</button>
    <div id="errBox" class="err"></div>
    <p class="note">Liên kết sẽ được gắn với trình duyệt trên thiết bị này (đổi 4G/Wi-Fi hay tải lại trang vẫn vào bình thường).</p>
  </div>
  <script>
    function getOrCreateDeviceId() {{
      const KEY = "mog_device_id";
      try {{
        let id = localStorage.getItem(KEY);
        if (!id || id.length < 16) {{
          const arr = new Uint8Array(24);
          crypto.getRandomValues(arr);
          id = Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
          localStorage.setItem(KEY, id);
        }}
        return id;
      }} catch {{
        return "fallback-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      }}
    }}

    const btn = document.getElementById("activateBtn");
    const errBox = document.getElementById("errBox");
    btn.addEventListener("click", async () => {{
      errBox.style.display = "none";
      btn.disabled = true;
      btn.textContent = "Đang kích hoạt...";
      try {{
        const res = await fetch("/api/k/{safe_code}/activate", {{
          method: "POST",
          headers: {{ "Content-Type": "application/json" }},
          body: JSON.stringify({{ device_id: getOrCreateDeviceId() }}),
        }});
        const data = await res.json().catch(() => ({{}}));
        if (!res.ok) {{
          throw new Error(data.detail || "Không thể kích hoạt đường dẫn này.");
        }}
        window.location.href = data.redirect || "/";
      }} catch (err) {{
        errBox.textContent = err.message;
        errBox.style.display = "block";
        btn.disabled = false;
        btn.textContent = "Bắt đầu / Kích hoạt";
      }}
    }});
  </script>
</body>
</html>"""
    return HTMLResponse(
        content=html,
        status_code=200,
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@app.get("/")
async def serve_index():
    return FileResponse(
        STATIC_DIR / "index.html",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@app.head("/k/{code}")
async def head_guest_link(code: str):
    # Never consume or lock links on HEAD preview requests (Zalo/Messenger/FB bots)
    return Response(status_code=200, headers={"Cache-Control": "no-store"})


@app.get("/k/{code}")
async def view_guest_link(code: str, request: Request):
    # GET never consumes or locks the link (prevents Zalo/Messenger/FB preview bots from burning links)
    clean_code = code.strip()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
            (clean_code,),
        ).fetchone()

    if not row or row["is_active"] != 1:
        return _render_link_error_html(
            "Đường dẫn này không tồn tại hoặc đã hết hiệu lực."
        )

    existing_hash = (row["bound_token_hash"] or "").strip()
    if existing_hash:
        cookie_payload = _decode_session(request.cookies.get(SESSION_COOKIE_NAME, ""))
        if (
            cookie_payload
            and cookie_payload.get("role") == "guest"
            and cookie_payload.get("code") == clean_code
            and hmac.compare_digest(existing_hash, _sha256_hex(str(cookie_payload.get("tok", ""))))
        ):
            return RedirectResponse(url="/", status_code=302)

    max_scans = int(row["max_scans"])
    used_scans = int(row["used_scans"])
    remaining = max(0, max_scans - used_scans)
    return _render_activate_link_html(row["code"], row["label"] or row["code"], remaining, max_scans)


@app.post("/api/k/{code}/activate")
async def activate_guest_link_post(
    code: str,
    payload: ActivateGuestLinkRequest,
    request: Request,
    response: Response,
):
    clean_code = code.strip()
    _check_rate_limit(request)

    device_id = (payload.device_id or "").strip()
    if len(device_id) < 8:
        device_id = secrets.token_urlsafe(32)
    dev_hash = _sha256_hex(device_id)

    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
            (clean_code,),
        ).fetchone()

        if not row or row["is_active"] != 1:
            _record_failed_attempt(request)
            raise HTTPException(
                status_code=403,
                detail="Đường dẫn này không tồn tại hoặc đã bị khóa.",
            )

        existing_hash = (row["bound_token_hash"] or "").strip()
        if not existing_hash:
            now_str = datetime.now().isoformat(timespec="seconds")
            cur = conn.execute(
                """
                UPDATE invite_codes
                SET bound_token_hash = ?, activated_at = ?
                WHERE code = ? AND is_active = 1 AND (bound_token_hash IS NULL OR bound_token_hash = '')
                """,
                (dev_hash, now_str, clean_code),
            )
            conn.commit()
            if cur.rowcount != 1:
                raise HTTPException(
                    status_code=403,
                    detail="Đường dẫn này vừa được kích hoạt trên thiết bị khác.",
                )
            _set_session_cookie(
                response,
                request,
                {
                    "role": "guest",
                    "code": clean_code,
                    "tok": device_id,
                    "exp": time.time() + SESSION_MAX_AGE_SECONDS,
                },
            )
            return {"ok": True, "redirect": "/"}

        # Already bound: allow if localStorage device_id OR current cookie matches bound_token_hash
        cookie_payload = _decode_session(request.cookies.get(SESSION_COOKIE_NAME, ""))
        cookie_matches = (
            cookie_payload
            and cookie_payload.get("role") == "guest"
            and cookie_payload.get("code") == clean_code
            and hmac.compare_digest(existing_hash, _sha256_hex(str(cookie_payload.get("tok", ""))))
        )
        device_matches = hmac.compare_digest(existing_hash, dev_hash)

        if device_matches or cookie_matches:
            valid_tok = device_id if device_matches else str(cookie_payload.get("tok", ""))
            _set_session_cookie(
                response,
                request,
                {
                    "role": "guest",
                    "code": clean_code,
                    "tok": valid_tok,
                    "exp": time.time() + SESSION_MAX_AGE_SECONDS,
                },
            )
            return {"ok": True, "redirect": "/"}

        _record_failed_attempt(request)
        raise HTTPException(
            status_code=403,
            detail="Đường dẫn này đã được sử dụng trên thiết bị khác hoặc đã hết hiệu lực.",
        )


@app.get("/api/auth/me")
async def auth_me(request: Request, response: Response):
    sess = get_current_session(request)
    if not sess:
        if request.cookies.get(SESSION_COOKIE_NAME):
            response.delete_cookie(SESSION_COOKIE_NAME, path="/")
        return {"authenticated": False}
    return {"authenticated": True, **sess}


@app.post("/api/auth/login")
async def auth_login(payload: LoginRequest, request: Request, response: Response):
    _check_rate_limit(request)
    key = payload.access_key.strip()
    if not key:
        _record_failed_attempt(request)
        raise HTTPException(status_code=400, detail="Vui lòng nhập mã truy cập.")

    admin_key = _get_admin_access_key()
    if admin_key and hmac.compare_digest(key, admin_key):
        _set_session_cookie(
            response,
            request,
            {
                "role": "admin",
                "code": "ADMIN",
                "exp": time.time() + SESSION_MAX_AGE_SECONDS,
            },
        )
        return {
            "authenticated": True,
            "role": "admin",
            "code": "ADMIN",
            "label": "Admin",
            "max_scans": None,
            "used_scans": 0,
            "remaining_scans": None,
        }

    # Also allow entering a guest code manually (or full /k/<code> URL)
    guest_code = key
    if "/k/" in guest_code:
        guest_code = guest_code.split("/k/", 1)[1].split("?", 1)[0].strip("/")

    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
            (guest_code,),
        ).fetchone()

        if not row or row["is_active"] != 1:
            _record_failed_attempt(request)
            if not admin_key:
                raise HTTPException(
                    status_code=500,
                    detail="Máy chủ chưa cấu hình ADMIN_ACCESS_KEY và mã khách không hợp lệ.",
                )
            raise HTTPException(status_code=401, detail="Mã truy cập không đúng hoặc đã hết hiệu lực.")

        existing_hash = (row["bound_token_hash"] or "").strip()
        req_device_id = (payload.device_id or "").strip()
        raw_tok = req_device_id if len(req_device_id) >= 8 else secrets.token_urlsafe(32)
        tok_hash = _sha256_hex(raw_tok)

        if not existing_hash:
            now_str = datetime.now().isoformat(timespec="seconds")
            conn.execute(
                "UPDATE invite_codes SET bound_token_hash = ?, activated_at = ? WHERE code = ?",
                (tok_hash, now_str, guest_code),
            )
            conn.commit()
            _set_session_cookie(
                response,
                request,
                {
                    "role": "guest",
                    "code": guest_code,
                    "tok": raw_tok,
                    "exp": time.time() + SESSION_MAX_AGE_SECONDS,
                },
            )
        else:
            cookie_payload = _decode_session(request.cookies.get(SESSION_COOKIE_NAME, ""))
            cookie_matches = (
                cookie_payload
                and cookie_payload.get("role") == "guest"
                and cookie_payload.get("code") == guest_code
                and hmac.compare_digest(existing_hash, _sha256_hex(str(cookie_payload.get("tok", ""))))
            )
            device_matches = bool(req_device_id) and hmac.compare_digest(existing_hash, tok_hash)
            if not (cookie_matches or device_matches):
                _record_failed_attempt(request)
                raise HTTPException(
                    status_code=403,
                    detail="Mã khách này đã được kích hoạt trên thiết bị khác.",
                )
            valid_tok = raw_tok if device_matches else str(cookie_payload.get("tok", ""))
            _set_session_cookie(
                response,
                request,
                {
                    "role": "guest",
                    "code": guest_code,
                    "tok": valid_tok,
                    "exp": time.time() + SESSION_MAX_AGE_SECONDS,
                },
            )

        max_scans = int(row["max_scans"])
        used_scans = int(row["used_scans"])
        return {
            "authenticated": True,
            "role": "guest",
            "code": row["code"],
            "label": row["label"] or row["code"],
            "max_scans": max_scans,
            "used_scans": used_scans,
            "remaining_scans": max(0, max_scans - used_scans),
        }


@app.post("/api/auth/logout")
async def auth_logout(response: Response):
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@app.get("/api/admin/codes")
async def admin_list_codes(session: dict = Depends(require_admin)):
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT code, label, max_scans, used_scans, bound_token_hash, is_active, created_at, activated_at
            FROM invite_codes
            ORDER BY created_at DESC
            """
        ).fetchall()
    items = []
    for r in rows:
        is_active = bool(r["is_active"])
        is_bound = bool((r["bound_token_hash"] or "").strip())
        status = "revoked" if not is_active else ("bound" if is_bound else "unused")
        items.append(
            {
                "code": r["code"],
                "invite_path": f"/k/{r['code']}",
                "label": r["label"],
                "max_scans": int(r["max_scans"]),
                "used_scans": int(r["used_scans"]),
                "remaining_scans": max(0, int(r["max_scans"]) - int(r["used_scans"])),
                "is_active": is_active,
                "status": status,
                "created_at": r["created_at"],
                "activated_at": r["activated_at"],
            }
        )
    return items


@app.post("/api/admin/codes")
async def admin_create_code(
    payload: CreateInviteCodeRequest,
    session: dict = Depends(require_admin),
):
    label = payload.label.strip() or "Khách mới"
    max_scans = int(payload.max_scans)
    now_str = datetime.now().isoformat(timespec="seconds")

    with sqlite3.connect(DB_PATH) as conn:
        code = _generate_invite_code(10)
        while conn.execute("SELECT 1 FROM invite_codes WHERE code = ?", (code,)).fetchone():
            code = _generate_invite_code(10)
        conn.execute(
            """
            INSERT INTO invite_codes (code, label, max_scans, used_scans, bound_token_hash, is_active, created_at, activated_at)
            VALUES (?, ?, ?, 0, NULL, 1, ?, NULL)
            """,
            (code, label, max_scans, now_str),
        )
        conn.commit()

    return {
        "code": code,
        "invite_path": f"/k/{code}",
        "label": label,
        "max_scans": max_scans,
        "used_scans": 0,
        "remaining_scans": max_scans,
        "is_active": True,
        "status": "unused",
        "created_at": now_str,
        "activated_at": None,
    }


@app.post("/api/admin/codes/{code}/revoke")
async def admin_revoke_code(code: str, session: dict = Depends(require_admin)):
    with sqlite3.connect(DB_PATH) as conn:
        cur = conn.execute("UPDATE invite_codes SET is_active = 0 WHERE code = ?", (code,))
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách này.")
    return {"revoked": code, "is_active": False}


@app.post("/api/admin/codes/{code}/unlock")
async def admin_unlock_code(code: str, session: dict = Depends(require_admin)):
    with sqlite3.connect(DB_PATH) as conn:
        cur = conn.execute(
            "UPDATE invite_codes SET bound_token_hash = NULL, activated_at = NULL, is_active = 1 WHERE code = ?",
            (code,),
        )
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách này.")
    return {"unlocked": code, "is_active": True, "status": "unused"}


@app.delete("/api/admin/codes/{code}")
async def admin_delete_code(code: str, session: dict = Depends(require_admin)):
    image_urls: list[str] = []
    with sqlite3.connect(DB_PATH) as conn:
        exists = conn.execute("SELECT 1 FROM invite_codes WHERE code = ?", (code,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách để xóa.")

        scan_rows = conn.execute(
            "SELECT front_image_url, side_image_url FROM scans WHERE owner_code = ?",
            (code,),
        ).fetchall()
        for r in scan_rows:
            for u in r:
                if u:
                    image_urls.append(u)

        habit_ids = [
            r[0] for r in conn.execute("SELECT id FROM habits WHERE owner_code = ?", (code,)).fetchall()
        ]
        for hid in habit_ids:
            conn.execute("DELETE FROM habit_logs WHERE habit_id = ?", (hid,))
        conn.execute("DELETE FROM habits WHERE owner_code = ?", (code,))
        conn.execute("DELETE FROM scans WHERE owner_code = ?", (code,))
        conn.execute("DELETE FROM invite_codes WHERE code = ?", (code,))
        conn.commit()

    for url in image_urls:
        file_path = UPLOADS_DIR / Path(url).name
        if file_path.exists():
            file_path.unlink(missing_ok=True)
    return {"deleted": code, "deleted_images": len(image_urls)}


@app.get("/api/admin/scans")
async def admin_list_all_scans(session: dict = Depends(require_admin)):
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT s.id, s.created_at, s.age, s.gender, s.overall_score, s.potential_score,
                   s.owner_code,
                   COALESCE(i.label, CASE WHEN s.owner_code = 'ADMIN' THEN 'Admin' ELSE s.owner_code END) AS owner_label,
                   i.is_active AS link_is_active,
                   i.bound_token_hash AS link_bound_hash,
                   i.used_scans AS link_used_scans,
                   i.max_scans AS link_max_scans
            FROM scans s
            LEFT JOIN invite_codes i ON i.code = s.owner_code
            ORDER BY s.created_at DESC
            """
        ).fetchall()
    items = []
    for r in rows:
        if r["owner_code"] == "ADMIN":
            link_status = "admin"
        elif r["link_is_active"] is None:
            link_status = "deleted"
        elif r["link_is_active"] != 1:
            link_status = "revoked"
        elif (r["link_bound_hash"] or "").strip():
            link_status = "bound"
        else:
            link_status = "unused"
        items.append(
            {
                "id": r["id"],
                "created_at": r["created_at"],
                "age": r["age"],
                "gender": r["gender"],
                "overall_score": r["overall_score"],
                "potential_score": r["potential_score"],
                "owner_code": r["owner_code"],
                "owner_label": r["owner_label"],
                "link_status": link_status,
                "link_used_scans": r["link_used_scans"],
                "link_max_scans": r["link_max_scans"],
            }
        )
    return items


@app.delete("/api/admin/scans/{scan_id}")
async def admin_delete_any_scan(scan_id: str, session: dict = Depends(require_admin)):
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            "SELECT front_image_url, side_image_url FROM scans WHERE id = ?",
            (scan_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi phân tích để xóa.")
        conn.execute("DELETE FROM scans WHERE id = ?", (scan_id,))
        conn.commit()

    for url in row:
        if url:
            file_path = UPLOADS_DIR / Path(url).name
            if file_path.exists():
                file_path.unlink(missing_ok=True)
    return {"deleted": scan_id}


@app.get("/manifest.json")
async def serve_manifest():
    return FileResponse(
        STATIC_DIR / "manifest.json",
        media_type="application/manifest+json",
    )


@app.get("/sw.js")
async def serve_service_worker():
    return FileResponse(
        STATIC_DIR / "sw.js",
        media_type="application/javascript",
        headers={
            "Service-Worker-Allowed": "/",
            "Cache-Control": "no-cache",
        },
    )


VIDEO_GROUP_BY_CASE = {
    "eye_lazy_convergence": "Mắt",
    "jaw_recessed_downswung": "Hàm & Cằm",
    "jaw_gonial_ramus_chin": "Hàm & Cằm",
    "face_asymmetry_posture": "Tư thế & Lệch mặt",
    "posture_breathing_back_chain": "Tư thế & Lệch mặt",
    "mouth_tongue_tie": "Lưỡi & Thở",
}


def load_all_videos() -> list[dict]:
    if not RULES_PATH.exists():
        return []
    try:
        data = json.loads(RULES_PATH.read_text(encoding="utf-8"))
    except Exception:
        return []

    seen_urls: set[str] = set()
    items: list[dict] = []
    for case in data.get("cases", []):
        cid = case.get("case_id", "")
        cat = case.get("category", "")
        group = VIDEO_GROUP_BY_CASE.get(cid)
        if not group:
            if cat == "eyes":
                group = "Mắt"
            elif cat == "jaw_lower_third":
                group = "Hàm & Cằm"
            elif cat == "posture_harmony" or cat == "proportions_symmetry":
                group = "Tư thế & Lệch mặt"
            else:
                group = "Lưỡi & Thở"

        condition_name = str(case.get("condition_name", ""))
        source_docs = case.get("source_docs") if isinstance(case.get("source_docs"), list) else []
        for v in case.get("videos", []) or []:
            if not isinstance(v, dict):
                continue
            url = str(v.get("url", "")).strip()
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            items.append(
                {
                    "title": str(v.get("title", "")).strip(),
                    "url": url,
                    "group": group,
                    "condition_name": condition_name,
                    "source_docs": source_docs,
                }
            )
    return items


@app.get("/api/health")
async def health_check():
    return {
        "status": "ok",
        "model": get_model_name(),
        "mediapipe_available": MEDIAPIPE_AVAILABLE,
        "knowledge_base_loaded": RULES_PATH.exists() and SYSTEM_PROMPT_PATH.exists(),
    }


@app.post("/api/measure")
async def measure_landmarks_only(
    front_image: UploadFile = File(..., description="Ảnh chụp thẳng để đo 478 điểm mốc MediaPipe"),
    session: dict = Depends(require_session),
):
    front_bytes = None
    try:
        if front_image.content_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(status_code=400, detail="Chỉ hỗ trợ ảnh JPG, PNG hoặc WebP.")
        front_bytes = await front_image.read()
        if len(front_bytes) > MAX_FILE_SIZE_BYTES:
            raise HTTPException(status_code=400, detail="Ảnh vượt quá 10MB.")
        return analyze_front_landmarks(front_bytes)
    except HTTPException:
        raise
    except Exception as exc:
        return JSONResponse(
            status_code=500,
            content={"detail": f"Lỗi khi đo 478 điểm mốc MediaPipe: {exc}"},
        )
    finally:
        del front_bytes
        gc.collect()


@app.post("/api/analyze")
async def analyze_face(
    front_image: UploadFile = File(..., description="Ảnh chụp thẳng khuôn mặt (bắt buộc)"),
    side_image: Optional[UploadFile] = File(None, description="Ảnh chụp góc nghiêng 90° (tùy chọn)"),
    age: int = Form(19, ge=10, le=90),
    gender: str = Form("nam"),
    goal: str = Form("Cải thiện tổng thể khuôn mặt và lộ trình phát triển bền vững"),
    session: dict = Depends(require_session),
):
    if session["role"] == "guest":
        if session["used_scans"] >= session["max_scans"]:
            raise HTTPException(
                status_code=403,
                detail=f"Bạn đã sử dụng hết {session['used_scans']}/{session['max_scans']} lượt chấm của đường dẫn này.",
            )

    owner_code = session["code"]
    front_bytes = None
    side_bytes = None
    parts = None
    try:
        if front_image.content_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(status_code=400, detail="Ảnh chụp thẳng chỉ hỗ trợ JPG, PNG hoặc WebP.")

        front_bytes = await front_image.read()
        if len(front_bytes) > MAX_FILE_SIZE_BYTES:
            raise HTTPException(status_code=400, detail="Ảnh chụp thẳng vượt quá 10MB.")

        landmarks_data = analyze_front_landmarks(front_bytes)
        gc.collect()
        landmarks_summary_for_ai = {
            k: v for k, v in landmarks_data.items() if k != "overlay_points"
        }

        parts = [
            types.Part.from_bytes(data=front_bytes, mime_type=front_image.content_type),
        ]

        has_side = False
        if side_image and side_image.filename:
            if side_image.content_type not in ALLOWED_IMAGE_TYPES:
                raise HTTPException(status_code=400, detail="Ảnh góc nghiêng chỉ hỗ trợ JPG, PNG hoặc WebP.")
            side_bytes = await side_image.read()
            if len(side_bytes) > MAX_FILE_SIZE_BYTES:
                raise HTTPException(status_code=400, detail="Ảnh góc nghiêng vượt quá 10MB.")
            if side_bytes:
                parts.append(types.Part.from_bytes(data=side_bytes, mime_type=side_image.content_type))
                has_side = True

        user_context = (
            f"Hãy phân tích khuôn mặt dựa trên {'2 ảnh (ảnh 1: góc thẳng, ảnh 2: góc nghiêng)' if has_side else '1 ảnh góc thẳng (chưa có ảnh góc nghiêng)'}.\n"
            f"- Độ tuổi người dùng: {age}\n"
            f"- Giới tính: {gender}\n"
            f"- Mục tiêu ưu tiên: {goal}\n"
            f"- Chỉ số đo hình học MediaPipe (478 điểm mốc): {json.dumps(landmarks_summary_for_ai, ensure_ascii=False)}\n\n"
            "Yêu cầu bắt buộc:\n"
            "1. Kiểm tra chất lượng ảnh trước: nếu ảnh thẳng bị lệch góc nặng, quá tối/ngược sáng, mờ nhòe hoặc che khuất không đủ rõ để đo chính xác, đặt photo_gradable=false, overall_score=0.0, potential_score=0.0 và báo thẳng lý do trong photo_quality_note thay vì đoán mò.\n"
            "2. Chấm điểm trung thực theo phân phối chuẩn: mức trung bình của số đông là 5.0–5.5/10 (tuyệt đối không nới tay đẩy lên 7–8/10), trên 7.5 phải thực sự xuất sắc theo đúng tỉ lệ trong bộ 25 tài liệu. Cấm khen xã giao, nói giảm nói tránh hay động viên chung chung.\n"
            "3. Trích dẫn trực tiếp số đo MediaPipe (ESR, độ đối xứng %, 3 tầng mặt, Canthal Tilt, fWHR) và chỉ thẳng từng điểm yếu thực tế trên ảnh (lệch tỉ lệ, góc hàm, mỡ mặt/bloat, vùng mắt, da, tư thế) kèm giải pháp thực tế.\n"
            "4. Tự động tạo 3–5 đề xuất mục tiêu ưu tiên (recommended_goals) dựa trên các chỉ số yếu nhất từ 478 điểm mốc MediaPipe + phân tích trực quan, mỗi mục gồm title, priority (high/medium), reason ngắn gọn, concrete_action cụ thể và source_doc.\n"
            "5. Phát hiện cụ thể các trường hợp (case_id) khớp với rules_and_cases.json, nêu bằng chứng, lời khuyên từng bước và tên tài liệu gốc.\n"
            "6. Lập lộ trình phát triển 3 giai đoạn (7 ngày đầu, 30-90 ngày, thói quen dài hạn) phù hợp độ tuổi và tuân thủ nghiêm ngặt quy tắc an toàn.\n"
            "7. Trả về DUY NHẤT JSON hợp lệ đúng schema đã quy định trong System Prompt."
        )
        parts.append(user_context)

        client = get_gemini_client()
        primary_model = get_model_name()
        candidate_models = [primary_model] + [m for m in FALLBACK_MODELS if m != primary_model]
        system_instruction = load_system_instruction()

        last_error = None
        result = None
        used_model = primary_model

        for idx, model_name in enumerate(candidate_models):
            attempts = 2 if idx == 0 else 1
            for attempt in range(attempts):
                try:
                    response = client.models.generate_content(
                        model=model_name,
                        contents=parts,
                        config=types.GenerateContentConfig(
                            system_instruction=system_instruction,
                            response_mime_type="application/json",
                            temperature=0.15,
                        ),
                    )
                    raw_text = (response.text or "").strip()
                    result = json.loads(raw_text)
                    used_model = model_name
                    break
                except json.JSONDecodeError as exc:
                    raise HTTPException(
                        status_code=502,
                        detail=f"Gemini ({model_name}) trả về dữ liệu không phải JSON hợp lệ: {exc}",
                    )
                except Exception as exc:
                    last_error = exc
                    err_str = str(exc)
                    if "404" in err_str or "NOT_FOUND" in err_str:
                        break
                    if ("503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str) and attempt + 1 < attempts:
                        await asyncio.sleep(1.5)
                        continue
                    break
            if result is not None:
                break

        if result is None:
            raise HTTPException(
                status_code=503,
                detail=f"Các model Gemini đều đang quá tải tạm thời. Vui lòng thử lại sau vài giây. Chi tiết: {last_error}",
            )

        attach_videos_to_cases(result, overwrite=True)

        scan_id = uuid.uuid4().hex[:12]
        created_at = datetime.now().isoformat(timespec="seconds")

        # Privacy rule: NEVER save guest photos to disk or DB; drop from RAM immediately after Gemini returns
        front_url = None
        side_url = None
        if session["role"] == "admin":
            front_ext = EXT_BY_MIME.get(front_image.content_type, ".jpg")
            front_filename = f"{scan_id}_front{front_ext}"
            (UPLOADS_DIR / front_filename).write_bytes(front_bytes)
            front_url = f"/uploads/{front_filename}"

            if has_side and side_bytes:
                side_ext = EXT_BY_MIME.get(side_image.content_type, ".jpg")
                side_filename = f"{scan_id}_side{side_ext}"
                (UPLOADS_DIR / side_filename).write_bytes(side_bytes)
                side_url = f"/uploads/{side_filename}"

        # Release raw image buffers from RAM immediately
        front_bytes = None
        side_bytes = None
        parts = None
        gc.collect()

        photo_gradable = bool(result.get("photo_gradable", True))
        if not photo_gradable:
            overall_score = 0.0
            potential_score = 0.0
        else:
            overall_score = float(result.get("overall_score", 0.0))
            potential_score = float(result.get("potential_score", min(9.5, round(overall_score + 1.0, 1))))
            if potential_score < overall_score:
                potential_score = overall_score

        result["photo_gradable"] = photo_gradable
        result["scan_id"] = scan_id
        result["created_at"] = created_at
        result["used_model"] = used_model
        result["overall_score"] = round(overall_score, 1)
        result["potential_score"] = round(potential_score, 1)
        result["front_image_url"] = front_url
        result["side_image_url"] = side_url
        result["landmarks_metrics"] = landmarks_data

        with sqlite3.connect(DB_PATH) as conn:
            conn.execute(
                """
                INSERT INTO scans (
                    id, created_at, age, gender, goal, overall_score, potential_score,
                    used_model, front_image_url, side_image_url, landmarks_json, result_json, owner_code
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id,
                    created_at,
                    age,
                    gender,
                    goal,
                    overall_score,
                    potential_score,
                    used_model,
                    front_url,
                    side_url,
                    json.dumps(landmarks_data, ensure_ascii=False),
                    json.dumps(result, ensure_ascii=False),
                    owner_code,
                ),
            )
            if session["role"] == "guest":
                conn.execute(
                    "UPDATE invite_codes SET used_scans = used_scans + 1 WHERE code = ?",
                    (owner_code,),
                )
                q_row = conn.execute(
                    "SELECT used_scans, max_scans FROM invite_codes WHERE code = ?",
                    (owner_code,),
                ).fetchone()
                if q_row:
                    result["quota"] = {
                        "used_scans": int(q_row[0]),
                        "max_scans": int(q_row[1]),
                        "remaining_scans": max(0, int(q_row[1]) - int(q_row[0])),
                    }
            conn.commit()

        return result
    except HTTPException:
        raise
    except Exception as exc:
        return JSONResponse(
            status_code=500,
            content={"detail": f"Lỗi khi phân tích ảnh trên máy chủ: {exc}"},
        )
    finally:
        del front_bytes, side_bytes, parts
        gc.collect()


@app.get("/api/videos")
async def list_videos(session: dict = Depends(require_session)):
    return load_all_videos()


@app.get("/api/history")
async def list_history(session: dict = Depends(require_session)):
    owner_code = session["code"]
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT id, created_at, age, gender, goal, overall_score, potential_score,
                   used_model, front_image_url, side_image_url
            FROM scans
            WHERE owner_code = ?
            ORDER BY created_at DESC
            """,
            (owner_code,),
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/history/{scan_id}")
async def get_history_item(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            "SELECT result_json FROM scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi lịch sử.")
    data = json.loads(row[0])
    attach_videos_to_cases(data, overwrite=False)
    return data


@app.delete("/api/history/{scan_id}")
async def delete_history_item(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            "SELECT front_image_url, side_image_url FROM scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi để xóa.")
        conn.execute("DELETE FROM scans WHERE id = ? AND owner_code = ?", (scan_id, owner_code))
        conn.commit()

    for url in row:
        if url:
            file_path = UPLOADS_DIR / Path(url).name
            if file_path.exists():
                file_path.unlink(missing_ok=True)
    return {"deleted": scan_id}


@app.get("/api/habits")
async def list_habits(session: dict = Depends(require_session)):
    owner_code = session["code"]
    today_str = date.today().isoformat()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, scan_id, title, phase, created_at FROM habits WHERE owner_code = ? ORDER BY id ASC",
            (owner_code,),
        ).fetchall()
        items = []
        for r in rows:
            hid = r["id"]
            done_today = conn.execute(
                "SELECT completed FROM habit_logs WHERE habit_id = ? AND log_date = ?",
                (hid, today_str),
            ).fetchone()
            items.append(
                {
                    "id": hid,
                    "scan_id": r["scan_id"],
                    "title": r["title"],
                    "phase": r["phase"],
                    "completed_today": bool(done_today and done_today[0] == 1),
                    "streak": compute_habit_streak(conn, hid),
                }
            )
    return {"date": today_str, "habits": items}


@app.post("/api/habits")
async def add_habit(payload: NewHabitRequest, session: dict = Depends(require_session)):
    owner_code = session["code"]
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Tên thói quen không được để trống.")
    now_str = datetime.now().isoformat(timespec="seconds")
    with sqlite3.connect(DB_PATH) as conn:
        cur = conn.execute(
            "INSERT INTO habits (scan_id, title, phase, created_at, owner_code) VALUES (?, ?, ?, ?, ?)",
            (None, title, payload.phase, now_str, owner_code),
        )
        conn.commit()
        return {"id": cur.lastrowid, "title": title, "phase": payload.phase}


@app.post("/api/habits/from-scan/{scan_id}")
async def import_habits_from_scan(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            "SELECT result_json FROM scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy lần chấm này.")
        data = json.loads(row[0])
        plan = data.get("priority_action_plan", {})
        existing = {
            r[0].strip().lower()
            for r in conn.execute("SELECT title FROM habits WHERE owner_code = ?", (owner_code,)).fetchall()
        }
        now_str = datetime.now().isoformat(timespec="seconds")
        added = 0
        for phase_key, phase_label in [
            ("quick_wins_7_days", "7d"),
            ("medium_term_30_90_days", "30d"),
            ("long_term_habits", "long"),
        ]:
            for item in plan.get(phase_key, []):
                clean = str(item).strip()
                if clean and clean.lower() not in existing:
                    conn.execute(
                        "INSERT INTO habits (scan_id, title, phase, created_at, owner_code) VALUES (?, ?, ?, ?, ?)",
                        (scan_id, clean, phase_label, now_str, owner_code),
                    )
                    existing.add(clean.lower())
                    added += 1
        conn.commit()
    return {"added": added}


@app.post("/api/habits/{habit_id}/toggle")
async def toggle_habit(habit_id: int, session: dict = Depends(require_session)):
    owner_code = session["code"]
    today_str = date.today().isoformat()
    with sqlite3.connect(DB_PATH) as conn:
        owned = conn.execute(
            "SELECT 1 FROM habits WHERE id = ? AND owner_code = ?",
            (habit_id, owner_code),
        ).fetchone()
        if not owned:
            raise HTTPException(status_code=404, detail="Không tìm thấy thói quen này.")
        row = conn.execute(
            "SELECT completed FROM habit_logs WHERE habit_id = ? AND log_date = ?",
            (habit_id, today_str),
        ).fetchone()
        if row and row[0] == 1:
            conn.execute(
                "UPDATE habit_logs SET completed = 0 WHERE habit_id = ? AND log_date = ?",
                (habit_id, today_str),
            )
            completed = False
        elif row:
            conn.execute(
                "UPDATE habit_logs SET completed = 1 WHERE habit_id = ? AND log_date = ?",
                (habit_id, today_str),
            )
            completed = True
        else:
            conn.execute(
                "INSERT INTO habit_logs (habit_id, log_date, completed) VALUES (?, ?, 1)",
                (habit_id, today_str),
            )
            completed = True
        conn.commit()
        streak = compute_habit_streak(conn, habit_id)
    return {"habit_id": habit_id, "completed_today": completed, "streak": streak}


@app.delete("/api/habits/{habit_id}")
async def delete_habit(habit_id: int, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with sqlite3.connect(DB_PATH) as conn:
        owned = conn.execute(
            "SELECT 1 FROM habits WHERE id = ? AND owner_code = ?",
            (habit_id, owner_code),
        ).fetchone()
        if not owned:
            raise HTTPException(status_code=404, detail="Không tìm thấy thói quen này.")
        conn.execute("DELETE FROM habit_logs WHERE habit_id = ?", (habit_id,))
        conn.execute("DELETE FROM habits WHERE id = ? AND owner_code = ?", (habit_id, owner_code))
        conn.commit()
    return {"deleted": habit_id}


@app.get("/uploads/{filename}")
async def serve_protected_upload(filename: str, session: dict = Depends(require_session)):
    safe_name = Path(filename).name
    expected_url = f"/uploads/{safe_name}"
    owner_code = session["code"]
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            """
            SELECT 1 FROM scans
            WHERE owner_code = ? AND (front_image_url = ? OR side_image_url = ?)
            LIMIT 1
            """,
            (owner_code, expected_url, expected_url),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="Bạn không có quyền xem ảnh này.")
    file_path = UPLOADS_DIR / safe_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy tệp ảnh.")
    return FileResponse(file_path)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    reload_enabled = os.getenv("RELOAD", "false").lower() in {"1", "true", "yes"}
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=reload_enabled)
