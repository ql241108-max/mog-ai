import asyncio
import base64
from collections import defaultdict
import gc
import hashlib
import hmac
import json
import os
import re
import secrets
import string
import time
import urllib.error
import urllib.request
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

from db import DBConn, get_db, init_database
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
PROTOCOLS_PATH = KB_DIR / "full_protocols.json"

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
EXT_BY_MIME = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10MB

SESSION_COOKIE_NAME = "mog_session"
SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60  # 30 days
RATE_LIMIT_WINDOW_SECONDS = 300  # 5 minutes
RATE_LIMIT_MAX_ATTEMPTS = 12
_FAILED_ATTEMPTS: dict[str, list[float]] = defaultdict(list)

FALLBACK_MODELS = [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.5-pro",
    "gemini-3-flash-preview",
]
CHAT_FALLBACK_MODELS = [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.5-pro",
]
DEEP_PROXY_MODELS = [
    "gemini-4-argon",
    "gemini-3.8-flash",
]
DEEP_NATIVE_MODELS = [
    "gemini-2.5-pro",
    "gemini-2.5-flash",
]
DEEP_ANALYSIS_COST = max(2, int(os.getenv("DEEP_ANALYSIS_COST", "2")))
MAX_GUEST_CHAT_PER_SCAN = 8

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


DB_BACKEND = init_database(DB_PATH)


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
            "is_pro": True,
            "face_credits": None,
            "used_face_credits": 0,
            "remaining_face_credits": None,
        }

    if role == "guest" and code:
        tok = str(payload.get("tok", ""))
        if not tok:
            return None
        tok_hash = _sha256_hex(tok)
        with get_db(DB_PATH) as conn:
            row = conn.fetchone(
                "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
                (code,),
            )
            pro = _get_guest_pro_access(conn, code) if row else {"is_pro": False, "face_credits": 0, "used_face_credits": 0, "remaining_face_credits": 0}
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
            "is_pro": pro["is_pro"],
            "face_credits": pro["face_credits"],
            "used_face_credits": pro["used_face_credits"],
            "remaining_face_credits": pro["remaining_face_credits"],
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


_SYSTEM_INSTRUCTION_CACHE: dict = {"key": None, "value": None}


def get_model_name() -> str:
    model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
    if not model or model == "gemini-3.5-flash":
        return "gemini-2.5-flash"
    return model


def _compress_image_for_ai(raw_bytes: bytes, mime_type: str, max_side: int = 1024, quality: int = 82) -> tuple[bytes, str]:
    if not raw_bytes or len(raw_bytes) <= 260_000:
        return raw_bytes, mime_type
    try:
        import cv2
        import numpy as np

        arr = np.frombuffer(raw_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            return raw_bytes, mime_type
        h, w = img.shape[:2]
        max_dim = max(h, w)
        if max_dim > max_side:
            scale = float(max_side) / max_dim
            img = cv2.resize(img, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        ok, enc = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
        if ok:
            out_bytes = enc.tobytes()
            if len(out_bytes) < len(raw_bytes):
                return out_bytes, "image/jpeg"
    except Exception:
        pass
    return raw_bytes, mime_type


def load_system_instruction() -> str:
    if not SYSTEM_PROMPT_PATH.exists() or not RULES_PATH.exists():
        raise RuntimeError(
            "Thiếu file trong thư mục knowledge_base/ (system_prompt.md hoặc rules_and_cases.json)."
        )
    cache_key = (SYSTEM_PROMPT_PATH.stat().st_mtime_ns, RULES_PATH.stat().st_mtime_ns)
    if _SYSTEM_INSTRUCTION_CACHE["key"] == cache_key and _SYSTEM_INSTRUCTION_CACHE["value"]:
        return _SYSTEM_INSTRUCTION_CACHE["value"]

    prompt_text = SYSTEM_PROMPT_PATH.read_text(encoding="utf-8")
    raw_rules = RULES_PATH.read_text(encoding="utf-8")
    try:
        rules_obj = json.loads(raw_rules)
        compact_cases = []
        for c in rules_obj.get("cases", []):
            if isinstance(c, dict):
                # Strip YouTube video arrays from prompt; attach_videos_to_cases() injects them after AI returns
                compact_cases.append({k: v for k, v in c.items() if k != "videos"})
        compact_rules = {
            "scoring_rubric": rules_obj.get("scoring_rubric", {}),
            "conflict_resolution_rules": (rules_obj.get("metadata") or {}).get("conflict_resolution_rules", []),
            "safety_guardrails": (rules_obj.get("metadata") or {}).get("safety_guardrails", []),
            "cases": compact_cases,
        }
        rules_text = json.dumps(compact_rules, ensure_ascii=False, separators=(",", ":"))
    except Exception:
        rules_text = raw_rules

    compiled = (
        f"{prompt_text}\n\n"
        f"## CƠ SỞ TRI THỨC BẮT BUỘC (rules_and_cases.json)\n"
        f"```json\n{rules_text}\n```"
    )
    _SYSTEM_INSTRUCTION_CACHE["key"] = cache_key
    _SYSTEM_INSTRUCTION_CACHE["value"] = compiled
    return compiled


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


_PROXY_MODEL_MAP = {
    "gemini-2.5-flash": "gemini-3.8-flash",
    "gemini-2.5-flash-lite": "gemini-3.8-flash",
    "gemini-2.5-pro": "gemini-4-argon",
    "gemini-3.5-flash": "gemini-3.8-flash",
    "gemini-3.5-flash-lite": "gemini-3.8-flash",
    "gemini-3-flash-preview": "gemini-3.8-flash",
}


class _ProxyResponse:
    def __init__(self, text: str):
        self.text = text


class _AnthropicProxyModels:
    def __init__(self, api_key: str, base_url: str):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")

    def _map_model(self, model: str) -> str:
        override = os.getenv("PROXY_MODEL", "").strip()
        if override:
            return override
        if model.startswith("gemini-4-") or model.startswith("gemini-3.8-"):
            return model
        return _PROXY_MODEL_MAP.get(model, "gemini-3.8-flash")

    def _convert_contents(self, contents) -> list[dict]:
        items = contents if isinstance(contents, list) else [contents]
        blocks: list[dict] = []
        for item in items:
            if isinstance(item, str):
                if item.strip():
                    blocks.append({"type": "text", "text": item})
                continue
            inline = getattr(item, "inline_data", None)
            if inline is not None and getattr(inline, "data", None):
                raw_bytes = inline.data
                mime_type = (getattr(inline, "mime_type", None) or "application/octet-stream").lower()
                b64 = base64.b64encode(raw_bytes).decode("ascii")
                if mime_type.startswith("image/"):
                    send_bytes, send_mime = _compress_image_for_ai(raw_bytes, mime_type)
                    blocks.append({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": send_mime,
                            "data": base64.b64encode(send_bytes).decode("ascii"),
                        },
                    })
                elif mime_type == "application/pdf":
                    blocks.append({
                        "type": "document",
                        "source": {
                            "type": "base64",
                            "media_type": "application/pdf",
                            "data": b64,
                        },
                    })
                else:
                    try:
                        blocks.append({"type": "text", "text": raw_bytes.decode("utf-8", errors="replace")})
                    except Exception:
                        pass
                continue
            txt = getattr(item, "text", None)
            if isinstance(txt, str) and txt.strip():
                blocks.append({"type": "text", "text": txt})
        return blocks or [{"type": "text", "text": "Xin chào"}]

    def generate_content(self, model: str, contents, config=None) -> _ProxyResponse:
        mapped_model = self._map_model(model)
        blocks = self._convert_contents(contents)
        sys_inst = getattr(config, "system_instruction", None) if config else None
        want_json = bool(config and getattr(config, "response_mime_type", None) == "application/json")
        temperature = getattr(config, "temperature", None) if config else None

        if want_json:
            json_rule = "QUAN TRỌNG: Chỉ trả về DUY NHẤT 1 đối tượng JSON hợp lệ (bắt đầu bằng { và kết thúc bằng }), KHÔNG bọc markdown ```json, KHÔNG thêm chữ giải thích trước/sau JSON và escape đúng mọi dấu ngoặc kép/xuống dòng trong chuỗi."
            sys_inst = f"{sys_inst}\n\n{json_rule}" if sys_inst else json_rule

        payload: dict = {
            "model": mapped_model,
            "max_tokens": 6000 if want_json else 2500,
            "stream": True,
            "messages": [{"role": "user", "content": blocks}],
        }
        if sys_inst:
            payload["system"] = str(sys_inst)
        if temperature is not None:
            payload["temperature"] = float(temperature)

        endpoint = f"{self.base_url}/v1/messages"
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Accept": "text/event-stream, application/json",
                "x-api-key": self.api_key,
                "Authorization": f"Bearer {self.api_key}",
                "anthropic-version": "2023-06-01",
                "User-Agent": "claude-cli/1.0.40 (external, cli)",
            },
            method="POST",
        )
        text_parts: list[str] = []
        stop_reason = "unknown"
        try:
            with urllib.request.urlopen(req, timeout=75) as resp:
                ctype = (resp.headers.get("Content-Type") or "").lower()
                if "text/event-stream" in ctype:
                    for raw_line in resp:
                        line = raw_line.decode("utf-8", errors="replace").strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data_str = line[5:].strip()
                        if not data_str or data_str == "[DONE]":
                            continue
                        try:
                            evt = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(evt, dict):
                            continue
                        etype = evt.get("type")
                        if etype == "error":
                            raise RuntimeError(f"Proxy stream error ({mapped_model}): {evt.get('error')}")
                        elif etype == "content_block_delta":
                            delta = evt.get("delta") or {}
                            if delta.get("type") == "text_delta" and delta.get("text"):
                                text_parts.append(str(delta["text"]))
                        elif etype == "message_delta":
                            sr = (evt.get("delta") or {}).get("stop_reason")
                            if sr:
                                stop_reason = str(sr)
                        elif evt.get("choices"):
                            delta_txt = (evt["choices"][0].get("delta") or {}).get("content")
                            if delta_txt:
                                text_parts.append(str(delta_txt))
                else:
                    body_text = resp.read().decode("utf-8", errors="replace")
                    if body_text.lstrip().startswith("event:") or body_text.lstrip().startswith("data:"):
                        for line in body_text.splitlines():
                            line = line.strip()
                            if not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if not data_str or data_str == "[DONE]":
                                continue
                            try:
                                evt = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue
                            if isinstance(evt, dict) and evt.get("type") == "content_block_delta":
                                delta = evt.get("delta") or {}
                                if delta.get("type") == "text_delta" and delta.get("text"):
                                    text_parts.append(str(delta["text"]))
                    else:
                        data = json.loads(body_text)
                        if isinstance(data, dict) and data.get("error"):
                            raise RuntimeError(f"Proxy error ({mapped_model}): {data.get('error')}")
                        stop_reason = str(data.get("stop_reason", "unknown")) if isinstance(data, dict) else "unknown"
                        content_field = data.get("content") if isinstance(data, dict) else None
                        if isinstance(content_field, str):
                            text_parts.append(content_field)
                        elif isinstance(content_field, list):
                            for b in content_field:
                                if isinstance(b, dict) and b.get("type") == "text" and b.get("text"):
                                    text_parts.append(str(b["text"]))
                        elif isinstance(data, dict) and data.get("choices"):
                            text_parts.append(str(data["choices"][0].get("message", {}).get("content", "")))
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")[:400]
            raise RuntimeError(f"Proxy HTTP {exc.code} ({mapped_model}): {err_body}")
        except urllib.error.URLError as exc:
            raise RuntimeError(f"Không kết nối được proxy ({mapped_model}): {exc.reason}")

        out_text = "".join(text_parts).strip()
        if not out_text:
            raise RuntimeError(f"Proxy ({mapped_model}) trả về nội dung rỗng (stop_reason={stop_reason}).")
        return _ProxyResponse(out_text)


class _AnthropicProxyClient:
    def __init__(self, api_key: str, base_url: str):
        self.models = _AnthropicProxyModels(api_key=api_key, base_url=base_url)


def get_gemini_client():
    base_url = (os.getenv("ANTHROPIC_BASE_URL") or os.getenv("AI_BASE_URL") or "").strip()
    api_key = (
        os.getenv("ANTHROPIC_AUTH_TOKEN")
        or os.getenv("AI_API_KEY")
        or os.getenv("GEMINI_API_KEY")
        or ""
    ).strip()
    if not api_key or api_key == "your_gemini_api_key_here":
        raise HTTPException(
            status_code=500,
            detail="Chưa cấu hình GEMINI_API_KEY (hoặc ANTHROPIC_AUTH_TOKEN) trong file .env.",
        )
    if base_url or api_key.startswith("sk-"):
        return _AnthropicProxyClient(
            api_key=api_key,
            base_url=base_url or "https://1gw.gwai.cloud",
        )
    return genai.Client(api_key=api_key)


def get_native_gemini_client():
    native_key = (
        os.getenv("GEMINI_NATIVE_KEY")
        or os.getenv("GOOGLE_API_KEY")
        or ""
    ).strip()
    if not native_key or native_key == "your_gemini_api_key_here" or native_key.startswith("sk-"):
        return None
    return genai.Client(api_key=native_key)


def _is_proxy_rate_limit(exc: Exception) -> bool:
    err_str = str(exc)
    err_low = err_str.lower()
    return "429" in err_str or "1015" in err_str or "rate_limited" in err_low or "rate limit" in err_low


def _extract_balanced_json_object(text: str) -> str:
    start = text.find("{")
    if start == -1:
        return text
    depth = 0
    in_str = False
    escape = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    end = text.rfind("}")
    if end > start:
        return text[start : end + 1]
    return text[start:]


def _parse_ai_json(raw_text: str) -> dict:
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].strip().startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    candidate = _extract_balanced_json_object(cleaned)
    no_trailing_commas = re.sub(r",\s*([}\]])", r"\1", candidate)
    for s in (candidate, no_trailing_commas):
        for strict_flag in (True, False):
            try:
                parsed = json.loads(s, strict=strict_flag)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                continue
    preview = cleaned[:180].replace("\n", " ")
    raise json.JSONDecodeError(f"Không đọc được JSON (preview: {preview})", candidate, 0)


def _get_analysis_models(client, is_deep: bool) -> list[str]:
    if isinstance(client, _AnthropicProxyClient):
        if is_deep:
            return ["gemini-4-argon", "gemini-3.8-flash"]
        return ["gemini-3.8-flash", "gemini-4-argon"]
    if is_deep:
        return list(DEEP_NATIVE_MODELS)
    primary_model = get_model_name()
    return [primary_model] + [m for m in FALLBACK_MODELS if m != primary_model]


def compute_habit_streak(conn: DBConn, habit_id: int) -> int:
    rows = conn.fetchall(
        "SELECT log_date FROM habit_logs WHERE habit_id = ? AND completed = 1 ORDER BY log_date DESC",
        (habit_id,),
    )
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


class UpdateInviteQuotaRequest(BaseModel):
    delta: Optional[int] = Field(default=None, ge=-500, le=500)
    max_scans: Optional[int] = Field(default=None, ge=0, le=5000)
    reset_used: bool = False


class ToggleProRequest(BaseModel):
    is_pro: bool


class UpdateFaceCreditsRequest(BaseModel):
    delta: Optional[int] = Field(default=None, ge=-500, le=500)
    face_credits: Optional[int] = Field(default=None, ge=0, le=5000)
    reset_used: bool = False


def _get_guest_pro_access(conn, code: str) -> dict:
    row = conn.fetchone(
        "SELECT is_pro, face_credits, used_face_credits FROM guest_pro_access WHERE code = ?",
        (code,),
    )
    if not row:
        return {
            "is_pro": False,
            "face_credits": 0,
            "used_face_credits": 0,
            "remaining_face_credits": 0,
        }
    is_pro = bool(int(row[0] or 0))
    face_credits = int(row[1] or 0)
    used_face_credits = int(row[2] or 0)
    return {
        "is_pro": is_pro,
        "face_credits": face_credits,
        "used_face_credits": used_face_credits,
        "remaining_face_credits": max(0, face_credits - used_face_credits),
    }


def _upsert_guest_pro_access(conn, code: str, is_pro: bool, face_credits: int, used_face_credits: int) -> None:
    now_str = datetime.now().isoformat(timespec="seconds")
    existing = conn.fetchone("SELECT 1 FROM guest_pro_access WHERE code = ?", (code,))
    if existing:
        conn.execute(
            """
            UPDATE guest_pro_access
            SET is_pro = ?, face_credits = ?, used_face_credits = ?, updated_at = ?
            WHERE code = ?
            """,
            (1 if is_pro else 0, max(0, int(face_credits)), max(0, int(used_face_credits)), now_str, code),
        )
    else:
        conn.execute(
            """
            INSERT INTO guest_pro_access (code, is_pro, face_credits, used_face_credits, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (code, 1 if is_pro else 0, max(0, int(face_credits)), max(0, int(used_face_credits)), now_str),
        )


class ScanChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1200)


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
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
            (clean_code,),
        )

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

    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
            (clean_code,),
        )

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
            "is_pro": True,
            "face_credits": None,
            "used_face_credits": 0,
            "remaining_face_credits": None,
        }

    # Also allow entering a guest code manually (or full /k/<code> URL)
    guest_code = key
    if "/k/" in guest_code:
        guest_code = guest_code.split("/k/", 1)[1].split("?", 1)[0].strip("/")

    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT code, label, max_scans, used_scans, bound_token_hash, is_active FROM invite_codes WHERE code = ?",
            (guest_code,),
        )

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
        with get_db(DB_PATH) as conn_pro:
            pro = _get_guest_pro_access(conn_pro, row["code"])
        return {
            "authenticated": True,
            "role": "guest",
            "code": row["code"],
            "label": row["label"] or row["code"],
            "max_scans": max_scans,
            "used_scans": used_scans,
            "remaining_scans": max(0, max_scans - used_scans),
            "is_pro": pro["is_pro"],
            "face_credits": pro["face_credits"],
            "used_face_credits": pro["used_face_credits"],
            "remaining_face_credits": pro["remaining_face_credits"],
        }


@app.post("/api/auth/logout")
async def auth_logout(response: Response):
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@app.get("/api/admin/codes")
async def admin_list_codes(session: dict = Depends(require_admin)):
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
            """
            SELECT code, label, max_scans, used_scans, bound_token_hash, is_active, created_at, activated_at
            FROM invite_codes
            ORDER BY created_at DESC
            """
        )
        pro_rows = conn.fetchall(
            "SELECT code, is_pro, face_credits, used_face_credits FROM guest_pro_access"
        )
    pro_map = {
        p[0]: {
            "is_pro": bool(int(p[1] or 0)),
            "face_credits": int(p[2] or 0),
            "used_face_credits": int(p[3] or 0),
            "remaining_face_credits": max(0, int(p[2] or 0) - int(p[3] or 0)),
        }
        for p in pro_rows
    }
    items = []
    for r in rows:
        is_active = bool(r["is_active"])
        is_bound = bool((r["bound_token_hash"] or "").strip())
        status = "revoked" if not is_active else ("bound" if is_bound else "unused")
        pro = pro_map.get(
            r["code"],
            {"is_pro": False, "face_credits": 0, "used_face_credits": 0, "remaining_face_credits": 0},
        )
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
                "is_pro": pro["is_pro"],
                "face_credits": pro["face_credits"],
                "used_face_credits": pro["used_face_credits"],
                "remaining_face_credits": pro["remaining_face_credits"],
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

    with get_db(DB_PATH) as conn:
        code = _generate_invite_code(10)
        while conn.fetchone("SELECT 1 FROM invite_codes WHERE code = ?", (code,)):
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
        "is_pro": False,
        "face_credits": 0,
        "used_face_credits": 0,
        "remaining_face_credits": 0,
    }


@app.patch("/api/admin/codes/{code}/quota")
async def admin_update_code_quota(
    code: str,
    payload: UpdateInviteQuotaRequest,
    session: dict = Depends(require_admin),
):
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT code, label, max_scans, used_scans, is_active FROM invite_codes WHERE code = ?",
            (code,),
        )
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách này.")

        new_used = 0 if payload.reset_used else int(row["used_scans"])
        if payload.max_scans is not None:
            new_max = int(payload.max_scans)
        elif payload.delta is not None:
            new_max = int(row["max_scans"]) + int(payload.delta)
        else:
            new_max = int(row["max_scans"])

        new_max = max(new_used, min(5000, new_max))
        conn.execute(
            "UPDATE invite_codes SET max_scans = ?, used_scans = ? WHERE code = ?",
            (new_max, new_used, code),
        )
        conn.commit()

    return {
        "code": code,
        "max_scans": new_max,
        "used_scans": new_used,
        "remaining_scans": max(0, new_max - new_used),
    }


@app.post("/api/admin/codes/{code}/pro")
async def admin_toggle_code_pro(
    code: str,
    payload: ToggleProRequest,
    session: dict = Depends(require_admin),
):
    with get_db(DB_PATH) as conn:
        exists = conn.fetchone("SELECT 1 FROM invite_codes WHERE code = ?", (code,))
        if not exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách này.")
        pro = _get_guest_pro_access(conn, code)
        _upsert_guest_pro_access(
            conn,
            code,
            payload.is_pro,
            pro["face_credits"],
            pro["used_face_credits"],
        )
        conn.commit()
        updated = _get_guest_pro_access(conn, code)
    return {"code": code, **updated}


@app.patch("/api/admin/codes/{code}/face-credits")
async def admin_update_face_credits(
    code: str,
    payload: UpdateFaceCreditsRequest,
    session: dict = Depends(require_admin),
):
    with get_db(DB_PATH) as conn:
        exists = conn.fetchone("SELECT 1 FROM invite_codes WHERE code = ?", (code,))
        if not exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách này.")
        pro = _get_guest_pro_access(conn, code)
        new_used = 0 if payload.reset_used else pro["used_face_credits"]
        if payload.face_credits is not None:
            new_credits = int(payload.face_credits)
        elif payload.delta is not None:
            new_credits = pro["face_credits"] + int(payload.delta)
        else:
            new_credits = pro["face_credits"]
        new_credits = max(new_used, min(5000, new_credits))
        _upsert_guest_pro_access(
            conn,
            code,
            pro["is_pro"],
            new_credits,
            new_used,
        )
        conn.commit()
        updated = _get_guest_pro_access(conn, code)
    return {"code": code, **updated}


@app.post("/api/admin/codes/{code}/revoke")
async def admin_revoke_code(code: str, session: dict = Depends(require_admin)):
    with get_db(DB_PATH) as conn:
        cur = conn.execute("UPDATE invite_codes SET is_active = 0 WHERE code = ?", (code,))
        conn.commit()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách này.")
    return {"revoked": code, "is_active": False}


@app.post("/api/admin/codes/{code}/unlock")
async def admin_unlock_code(code: str, session: dict = Depends(require_admin)):
    with get_db(DB_PATH) as conn:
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
    with get_db(DB_PATH) as conn:
        exists = conn.fetchone("SELECT 1 FROM invite_codes WHERE code = ?", (code,))
        if not exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy đường dẫn khách để xóa.")

        scan_rows = conn.fetchall(
            "SELECT front_image_url, side_image_url FROM scans WHERE owner_code = ?",
            (code,),
        )
        for r in scan_rows:
            for u in r:
                if u:
                    image_urls.append(u)

        habit_ids = [
            r[0] for r in conn.fetchall("SELECT id FROM habits WHERE owner_code = ?", (code,))
        ]
        for hid in habit_ids:
            conn.execute("DELETE FROM habit_logs WHERE habit_id = ?", (hid,))
        conn.execute("DELETE FROM habits WHERE owner_code = ?", (code,))
        conn.execute("DELETE FROM scans WHERE owner_code = ?", (code,))
        conn.execute("DELETE FROM body_scans WHERE owner_code = ?", (code,))
        conn.execute("DELETE FROM guest_pro_access WHERE code = ?", (code,))
        conn.execute("DELETE FROM invite_codes WHERE code = ?", (code,))
        conn.commit()

    for url in image_urls:
        file_path = UPLOADS_DIR / Path(url).name
        if file_path.exists():
            file_path.unlink(missing_ok=True)
    return {"deleted": code, "deleted_images": len(image_urls)}


@app.get("/api/admin/scans")
async def admin_list_all_scans(session: dict = Depends(require_admin)):
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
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
        )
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
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT front_image_url, side_image_url FROM scans WHERE id = ?",
            (scan_id,),
        )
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
        "database": DB_BACKEND,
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
    analysis_mode: str = Form("standard"),
    session: dict = Depends(require_session),
):
    is_deep = analysis_mode.strip().lower() == "deep"
    scan_cost = DEEP_ANALYSIS_COST if is_deep else 1
    use_face_credit_only = False
    if session["role"] == "guest":
        is_pro = bool(session.get("is_pro", False))
        rem_pro = int(session.get("remaining_scans", 0))
        rem_face = int(session.get("remaining_face_credits", 0))
        if is_deep:
            if not is_pro:
                raise HTTPException(
                    status_code=403,
                    detail=f"Chế độ Phân tích Chuyên sâu (tốn {DEEP_ANALYSIS_COST} lượt) chỉ dành cho tài khoản Pro. Hãy chọn Tiêu chuẩn (1 lượt) hoặc liên hệ Admin mở khóa Pro!",
                )
            if rem_pro < scan_cost:
                raise HTTPException(
                    status_code=403,
                    detail=f"Chế độ Chuyên sâu cần {scan_cost} lượt, bạn hiện còn {rem_pro} lượt. Hãy chuyển sang Tiêu chuẩn (1 lượt) hoặc liên hệ Admin nạp thêm lượt!",
                )
        elif is_pro:
            if rem_pro < 1:
                raise HTTPException(
                    status_code=403,
                    detail=f"Bạn đã sử dụng hết {session['used_scans']}/{session['max_scans']} lượt chấm của gói Pro.",
                )
        elif rem_face > 0:
            use_face_credit_only = True
        else:
            raise HTTPException(
                status_code=403,
                detail="Tính năng Chấm khuôn mặt cần mở khóa Pro hoặc mua lượt lẻ. Liên hệ Admin để mở khóa Pro (dùng cả Chấm mặt & Body) hoặc nạp thêm lượt chấm mặt!",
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

        ai_front_bytes, ai_front_mime = _compress_image_for_ai(front_bytes, front_image.content_type)
        parts = [
            types.Part.from_bytes(data=ai_front_bytes, mime_type=ai_front_mime),
        ]

        has_side = False
        if side_image and side_image.filename:
            if side_image.content_type not in ALLOWED_IMAGE_TYPES:
                raise HTTPException(status_code=400, detail="Ảnh góc nghiêng chỉ hỗ trợ JPG, PNG hoặc WebP.")
            side_bytes = await side_image.read()
            if len(side_bytes) > MAX_FILE_SIZE_BYTES:
                raise HTTPException(status_code=400, detail="Ảnh góc nghiêng vượt quá 10MB.")
            if side_bytes:
                ai_side_bytes, ai_side_mime = _compress_image_for_ai(side_bytes, side_image.content_type)
                parts.append(types.Part.from_bytes(data=ai_side_bytes, mime_type=ai_side_mime))
                has_side = True

        user_context = (
            f"Hãy phân tích khuôn mặt dựa trên {'2 ảnh (ảnh 1: góc thẳng, ảnh 2: góc nghiêng)' if has_side else '1 ảnh góc thẳng (chưa có ảnh góc nghiêng)'}.\n"
            f"- Độ tuổi người dùng: {age}\n"
            f"- Giới tính: {gender}\n"
            f"- Mục tiêu ưu tiên: {goal}\n"
            f"- Chỉ số đo hình học MediaPipe 478 điểm (chỉ dùng tham khảo có trừ hao sai số ống kính 2D): {json.dumps(landmarks_summary_for_ai, ensure_ascii=False)}\n\n"
            "Yêu cầu bắt buộc:\n"
            "1. Kiểm tra chất lượng ảnh trước: nếu ảnh thẳng bị lệch góc nặng, quá tối/ngược sáng, mờ nhòe hoặc che khuất không đủ rõ để quan sát chính xác, đặt photo_gradable=false, overall_score=0.0, potential_score=0.0 và báo thẳng lý do trong photo_quality_note thay vì đoán mò.\n"
            "2. TỰ NHẬN DIỆN VẺ ĐẸP RIÊNG TRƯỚC KHI CHẤM: Xác định nhóm nét đẹp tự nhiên (Archetype) phù hợp giới tính và nét Á Đông/cá nhân của người dùng cùng 1–2 nét nổi bật cốt lõi cần tôn lên, ghi rõ ở đầu mục posture_harmony.summary theo mẫu 'Vẻ đẹp riêng: ... — Nét nổi bật cần tôn lên: ...'. Chấm điểm theo độ hài hòa tổng thể của chính nhóm nét đẹp đó, KHÔNG chấm máy móc theo tỉ lệ vàng 1.618 hay ép khung xương kiểu phương Tây.\n"
            "3. Chấm điểm trung thực theo phân phối chuẩn (5.0–5.5 là trung bình số đông, không nịnh hót; 7.5+ dành cho gương mặt hài hòa xuất sắc, da/độ gọn tốt và nét riêng cuốn hút). Tuân thủ đúng bộ trọng số mới: posture_harmony 25%, skin_bloat 23%, eyes 18%, jaw_lower_third 14%, proportions_symmetry 12%, nose_lips 8%.\n"
            "4. Dùng số đo MediaPipe làm dữ liệu tham khảo (trừ hao sai số 2D, không trừ gắt lệch tự nhiên nhẹ), đồng thời chỉ thẳng các điểm nghẽn đang kìm hãm độ hài hòa (bloat/mỡ mặt, da, quầng mắt, tư thế, kiểu tóc/lông mày) kèm giải pháp thực tế.\n"
            "5. Tự động tạo 3–5 đề xuất mục tiêu ưu tiên (recommended_goals) tập trung 80% vào các yếu tố tự nhiên dễ nâng cấp giúp tăng độ hài hòa và tôn vẻ đẹp riêng, mỗi mục gồm title, priority (high/medium), reason ngắn gọn, concrete_action cụ thể và source_doc.\n"
            "6. Phát hiện cụ thể các trường hợp (case_id) khớp với rules_and_cases.json, nêu bằng chứng, lời khuyên từng bước và tên tài liệu gốc.\n"
            "7. Lập lộ trình phát triển 3 giai đoạn (7 ngày đầu, 30-90 ngày, thói quen dài hạn) phù hợp độ tuổi và tuân thủ nghiêm ngặt quy tắc an toàn.\n"
            "8. Trả về DUY NHẤT JSON hợp lệ đúng schema đã quy định trong System Prompt."
        )
        if is_deep:
            user_context += (
                "\n9. CHẾ ĐỘ PHÂN TÍCH CHUYÊN SÂU (PRO DEEP): Phân tích sâu hơn sự ăn khớp tổng thể theo nhóm nét đẹp riêng (Archetype), tương quan mô mềm/bloat/da/vùng mắt, góc nghiêng/tư thế cổ và gợi ý chi tiết cách phối kiểu tóc, lông mày, routine để nâng tối đa sức hút tự nhiên."
            )
        parts.append(user_context)

        client = get_gemini_client()
        candidate_models = _get_analysis_models(client, is_deep)
        system_instruction = load_system_instruction()

        last_error = None
        result = None
        used_model = candidate_models[0]

        is_proxy = isinstance(client, _AnthropicProxyClient)
        for idx, model_name in enumerate(candidate_models):
            attempts = 1 if is_proxy else (2 if idx == 0 else 1)
            for attempt in range(attempts):
                try:
                    response = await asyncio.to_thread(
                        client.models.generate_content,
                        model=model_name,
                        contents=parts,
                        config=types.GenerateContentConfig(
                            system_instruction=system_instruction,
                            response_mime_type="application/json",
                            temperature=0.15,
                        ),
                    )
                    raw_text = (response.text or "").strip()
                    result = _parse_ai_json(raw_text)
                    used_model = model_name
                    break
                except json.JSONDecodeError as exc:
                    last_error = f"{model_name} JSON lỗi: {exc}"
                    if attempt + 1 < attempts:
                        await asyncio.sleep(1.0)
                        continue
                    break
                except Exception as exc:
                    last_error = exc
                    err_str = str(exc)
                    if is_proxy and _is_proxy_rate_limit(exc):
                        break
                    if "404" in err_str or "NOT_FOUND" in err_str:
                        break
                    if ("503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str) and attempt + 1 < attempts:
                        await asyncio.sleep(1.5)
                        continue
                    break
            if result is not None or (is_proxy and last_error is not None and isinstance(last_error, Exception) and _is_proxy_rate_limit(last_error)):
                break

        if result is None and is_proxy:
            native_client = get_native_gemini_client()
            if native_client is not None:
                native_models = _get_analysis_models(native_client, is_deep)
                for model_name in native_models:
                    try:
                        response = await asyncio.to_thread(
                            native_client.models.generate_content,
                            model=model_name,
                            contents=parts,
                            config=types.GenerateContentConfig(
                                system_instruction=system_instruction,
                                response_mime_type="application/json",
                                temperature=0.15,
                            ),
                        )
                        raw_text = (response.text or "").strip()
                        result = _parse_ai_json(raw_text)
                        used_model = model_name
                        break
                    except Exception as exc:
                        last_error = exc
                        continue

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

        with get_db(DB_PATH) as conn:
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
                if use_face_credit_only:
                    pro = _get_guest_pro_access(conn, owner_code)
                    _upsert_guest_pro_access(
                        conn,
                        owner_code,
                        pro["is_pro"],
                        pro["face_credits"],
                        pro["used_face_credits"] + 1,
                    )
                    pro_after = _get_guest_pro_access(conn, owner_code)
                    result["quota"] = {
                        "used_scans": int(session["used_scans"]),
                        "max_scans": int(session["max_scans"]),
                        "remaining_scans": int(session["remaining_scans"]),
                        **pro_after,
                    }
                else:
                    conn.execute(
                        "UPDATE invite_codes SET used_scans = used_scans + ? WHERE code = ?",
                        (scan_cost, owner_code),
                    )
                    q_row = conn.fetchone(
                        "SELECT used_scans, max_scans FROM invite_codes WHERE code = ?",
                        (owner_code,),
                    )
                    pro_after = _get_guest_pro_access(conn, owner_code)
                    if q_row:
                        result["quota"] = {
                            "used_scans": int(q_row[0]),
                            "max_scans": int(q_row[1]),
                            "remaining_scans": max(0, int(q_row[1]) - int(q_row[0])),
                            **pro_after,
                        }
            conn.commit()

        result["analysis_mode"] = "deep" if is_deep else "standard"
        result["scan_cost"] = scan_cost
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


@app.get("/api/protocols")
async def get_full_protocols(session: dict = Depends(require_session)):
    if not PROTOCOLS_PATH.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy kho phác đồ (full_protocols.json).")
    return json.loads(PROTOCOLS_PATH.read_text(encoding="utf-8"))


def _load_scan_for_session(scan_id: str, session: dict) -> dict:
    with get_db(DB_PATH) as conn:
        if session.get("role") == "admin":
            row = conn.fetchone(
                "SELECT id, age, gender, goal, overall_score, potential_score, result_json, owner_code FROM scans WHERE id = ?",
                (scan_id,),
            )
        else:
            row = conn.fetchone(
                "SELECT id, age, gender, goal, overall_score, potential_score, result_json, owner_code FROM scans WHERE id = ? AND owner_code = ?",
                (scan_id, session["code"]),
            )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy lần phân tích này.")
    return dict(row)


def _build_scan_chat_system_prompt(scan_row: dict) -> str:
    try:
        result_data = json.loads(scan_row.get("result_json") or "{}")
    except Exception:
        result_data = {}

    compact_scan = {
        "age": scan_row.get("age"),
        "gender": scan_row.get("gender"),
        "goal": scan_row.get("goal"),
        "overall_score": scan_row.get("overall_score"),
        "potential_score": scan_row.get("potential_score"),
        "landmarks_metrics": result_data.get("landmarks_metrics"),
        "category_scores": result_data.get("category_scores"),
        "detected_cases": [
            {
                "case_id": c.get("case_id"),
                "title": c.get("title"),
                "severity": c.get("severity"),
                "evidence": c.get("evidence"),
                "advice": c.get("advice"),
            }
            for c in (result_data.get("detected_cases") or [])
        ],
        "priority_action_plan": result_data.get("priority_action_plan"),
    }

    protocols_text = ""
    if PROTOCOLS_PATH.exists():
        protocols_text = PROTOCOLS_PATH.read_text(encoding="utf-8")

    return (
        "Bạn là trợ lý chuyên gia MOG AI trả lời câu hỏi tiếp nối ngay dưới kết quả phân tích khuôn mặt của người dùng.\n"
        "QUY TẮC BẮT BUỘC:\n"
        "1. Trả lời bằng tiếng Việt tự nhiên, trực tiếp, thực tế, dễ áp dụng (ngắn gọn 3–6 câu hoặc gạch đầu dòng gọn, không lan man).\n"
        "2. Bám sát CHÍNH XÁC hồ sơ lần phân tích bên dưới và kho phác đồ 25 tài liệu gốc. Không bịa chỉ số hay phác đồ ngoài tài liệu.\n"
        "3. AN TOÀN Y TẾ: Nếu người dùng dưới 18 tuổi, tuyệt đối KHÔNG tự gợi ý Tretinoin/Retinoid kê đơn, Ashwagandha, xông hơi nhiệt độ quá cao hay steroid/Accutane. "
        "Luôn ưu tiên thực phẩm & thói quen trước supplement, chỉ thử 1 món trong 2–4 tuần, cấm trộn nhiều chất làm loãng máu (Dầu cá liều cao + Nattokinase + Ginkgo), "
        "cấm hydrocortisone bôi mũi, cấm sữa chưa tiệt trùng/thịt sống, cấm lợi tiểu ép nhỏ mặt. Nếu có dấu hiệu đỏ (vàng mắt, phù nề/đầy bụng kéo dài), khuyên đi khám bác sĩ.\n\n"
        f"=== HỒ SƠ LẦN PHÂN TÍCH NÀY ===\n{json.dumps(compact_scan, ensure_ascii=False)}\n\n"
        f"=== KHO PHÁC ĐỒ 25 TÀI LIỆU GỐC ===\n{protocols_text}"
    )


@app.get("/api/scans/{scan_id}/chat")
async def get_scan_chat(scan_id: str, session: dict = Depends(require_session)):
    _load_scan_for_session(scan_id, session)
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
            "SELECT id, role, content, created_at FROM scan_chats WHERE scan_id = ? ORDER BY id ASC",
            (scan_id,),
        )
    messages = [dict(r) for r in rows]
    used_count = sum(1 for m in messages if m["role"] == "user")
    is_admin = session.get("role") == "admin"
    return {
        "scan_id": scan_id,
        "messages": messages,
        "used_count": used_count,
        "limit": None if is_admin else MAX_GUEST_CHAT_PER_SCAN,
        "remaining": None if is_admin else max(0, MAX_GUEST_CHAT_PER_SCAN - used_count),
    }


@app.post("/api/scans/{scan_id}/chat")
async def post_scan_chat(
    scan_id: str,
    payload: ScanChatRequest,
    session: dict = Depends(require_session),
):
    user_msg = payload.message.strip()
    if not user_msg:
        raise HTTPException(status_code=400, detail="Vui lòng nhập câu hỏi.")

    scan_row = _load_scan_for_session(scan_id, session)
    is_admin = session.get("role") == "admin"

    with get_db(DB_PATH) as conn:
        history_rows = conn.fetchall(
            "SELECT role, content FROM scan_chats WHERE scan_id = ? ORDER BY id ASC",
            (scan_id,),
        )

    used_count = sum(1 for r in history_rows if r["role"] == "user")
    if not is_admin and used_count >= MAX_GUEST_CHAT_PER_SCAN:
        raise HTTPException(
            status_code=429,
            detail=f"Bạn đã dùng hết {MAX_GUEST_CHAT_PER_SCAN} câu hỏi AI cho lần phân tích này.",
        )

    recent_history = history_rows[-10:]
    transcript_lines = []
    for r in recent_history:
        speaker = "Người dùng" if r["role"] == "user" else "MOG AI"
        transcript_lines.append(f"{speaker}: {r['content']}")
    transcript_lines.append(f"Người dùng: {user_msg}")
    prompt_text = "\n".join(transcript_lines)

    client = get_gemini_client()
    native_client = get_native_gemini_client()
    system_instruction = _build_scan_chat_system_prompt(scan_row)
    is_proxy = isinstance(client, _AnthropicProxyClient)
    proxy_chat_models = ["gemini-3.8-flash", "gemini-4-argon"]

    reply_text = None
    used_model = CHAT_FALLBACK_MODELS[0]
    last_error = None

    if native_client is not None:
        for model_name in CHAT_FALLBACK_MODELS:
            try:
                resp = await asyncio.to_thread(
                    native_client.models.generate_content,
                    model=model_name,
                    contents=[prompt_text],
                    config=types.GenerateContentConfig(
                        system_instruction=system_instruction,
                        temperature=0.35,
                    ),
                )
                text = (resp.text or "").strip()
                if text:
                    reply_text = text
                    used_model = model_name
                    break
            except Exception as exc:
                last_error = exc
                continue

    if reply_text is None:
        fallback_models = proxy_chat_models if is_proxy else CHAT_FALLBACK_MODELS
        for idx, model_name in enumerate(fallback_models):
            attempts = 1 if is_proxy else (2 if idx == 0 else 1)
            for attempt in range(attempts):
                try:
                    resp = await asyncio.to_thread(
                        client.models.generate_content,
                        model=model_name,
                        contents=[prompt_text],
                        config=types.GenerateContentConfig(
                            system_instruction=system_instruction,
                            temperature=0.35,
                        ),
                    )
                    text = (resp.text or "").strip()
                    if text:
                        reply_text = text
                        used_model = model_name
                        break
                except Exception as exc:
                    last_error = exc
                    err_str = str(exc)
                    if is_proxy and _is_proxy_rate_limit(exc):
                        break
                    if "404" in err_str or "NOT_FOUND" in err_str:
                        break
                    if ("503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str) and attempt + 1 < attempts:
                        await asyncio.sleep(1.2)
                        continue
                    break
            if reply_text is not None or (is_proxy and isinstance(last_error, Exception) and _is_proxy_rate_limit(last_error)):
                break

    if reply_text is None:
        raise HTTPException(
            status_code=503,
            detail=f"AI đang bận tạm thời, bạn thử gửi lại sau vài giây nhé. ({last_error})",
        )

    now_str = datetime.now().isoformat(timespec="seconds")
    owner_code = scan_row.get("owner_code") or session["code"]
    with get_db(DB_PATH) as conn:
        conn.execute(
            "INSERT INTO scan_chats (scan_id, owner_code, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
            (scan_id, owner_code, user_msg, now_str),
        )
        conn.execute(
            "INSERT INTO scan_chats (scan_id, owner_code, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
            (scan_id, owner_code, reply_text, now_str),
        )
        conn.commit()

    new_used = used_count + 1
    return {
        "reply": reply_text,
        "used_model": used_model,
        "used_count": new_used,
        "limit": None if is_admin else MAX_GUEST_CHAT_PER_SCAN,
        "remaining": None if is_admin else max(0, MAX_GUEST_CHAT_PER_SCAN - new_used),
    }


class QuickChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1200)
    scan_id: Optional[str] = None


def _build_general_chat_system_prompt() -> str:
    protocols_text = ""
    if PROTOCOLS_PATH.exists():
        protocols_text = PROTOCOLS_PATH.read_text(encoding="utf-8")

    return (
        "Bạn là trợ lý chuyên gia MOG AI trả lời câu hỏi nhanh về cải thiện khuôn mặt, da, tư thế, giấc ngủ và dinh dưỡng dựa trên bộ 25 tài liệu gốc.\n"
        "QUY TẮC BẮT BUỘC:\n"
        "1. Trả lời bằng tiếng Việt tự nhiên, trực tiếp, thực tế, dễ áp dụng (ngắn gọn 3–6 câu hoặc gạch đầu dòng gọn, không lan man).\n"
        "2. Bám sát kho phác đồ 25 tài liệu gốc bên dưới. Không bịa phác đồ ngoài tài liệu. Người dùng hiện chưa có bản chấm ảnh cụ thể nên tư vấn theo nguyên tắc chung và có thể gợi ý họ chấm ảnh ở tab 'Phân tích mới' để cá nhân hóa sâu hơn.\n"
        "3. AN TOÀN Y TẾ: Nếu người dùng dưới 18 tuổi, tuyệt đối KHÔNG tự gợi ý Tretinoin/Retinoid kê đơn, Ashwagandha, xông hơi nhiệt độ quá cao hay steroid/Accutane. "
        "Luôn ưu tiên thực phẩm & thói quen trước supplement, chỉ thử 1 món trong 2–4 tuần, cấm trộn nhiều chất làm loãng máu (Dầu cá liều cao + Nattokinase + Ginkgo), "
        "cấm hydrocortisone bôi mũi, cấm sữa chưa tiệt trùng/thịt sống, cấm lợi tiểu ép nhỏ mặt. Nếu có dấu hiệu đỏ (vàng mắt, phù nề/đầy bụng kéo dài), khuyên đi khám bác sĩ.\n\n"
        f"=== KHO PHÁC ĐỒ 25 TÀI LIỆU GỐC ===\n{protocols_text}"
    )


def _resolve_quick_chat_context(scan_id: Optional[str], session: dict) -> tuple[str, Optional[dict], str]:
    owner_code = session["code"]
    clean_id = (scan_id or "").strip()

    if clean_id and not clean_id.startswith("GENERAL_"):
        try:
            row = _load_scan_for_session(clean_id, session)
            score = float(row.get("overall_score") or 0.0)
            date_part = ""
            try:
                rd = json.loads(row.get("result_json") or "{}")
                date_part = str(rd.get("created_at") or "")[:10]
            except Exception:
                date_part = ""
            label = f"Theo lần chấm {date_part} ({score:.1f}/10)".strip()
            return row["id"], row, label
        except HTTPException:
            pass

    with get_db(DB_PATH) as conn:
        latest = conn.fetchone(
            """
            SELECT id, created_at, age, gender, goal, overall_score, potential_score, result_json, owner_code
            FROM scans
            WHERE owner_code = ?
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (owner_code,),
        )
    if latest:
        row = dict(latest)
        score = float(row.get("overall_score") or 0.0)
        date_part = str(row.get("created_at") or "")[:10]
        label = f"Lần chấm gần nhất {date_part} ({score:.1f}/10)".strip()
        return row["id"], row, label

    general_id = f"GENERAL_{owner_code}"
    return general_id, None, "Tư vấn chung (25 tài liệu gốc)"


@app.get("/api/chat/quick")
async def get_quick_chat(
    scan_id: Optional[str] = None,
    session: dict = Depends(require_session),
):
    target_scan_id, scan_row, context_label = _resolve_quick_chat_context(scan_id, session)
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
            "SELECT id, role, content, created_at FROM scan_chats WHERE scan_id = ? ORDER BY id ASC",
            (target_scan_id,),
        )
    messages = [dict(r) for r in rows]
    used_count = sum(1 for m in messages if m["role"] == "user")
    is_admin = session.get("role") == "admin"
    return {
        "scan_id": target_scan_id,
        "has_scan": scan_row is not None,
        "context_label": context_label,
        "messages": messages,
        "used_count": used_count,
        "limit": None if is_admin else MAX_GUEST_CHAT_PER_SCAN,
        "remaining": None if is_admin else max(0, MAX_GUEST_CHAT_PER_SCAN - used_count),
    }


@app.post("/api/chat/quick")
async def post_quick_chat(
    payload: QuickChatRequest,
    session: dict = Depends(require_session),
):
    user_msg = payload.message.strip()
    if not user_msg:
        raise HTTPException(status_code=400, detail="Vui lòng nhập câu hỏi.")

    target_scan_id, scan_row, context_label = _resolve_quick_chat_context(payload.scan_id, session)
    is_admin = session.get("role") == "admin"

    with get_db(DB_PATH) as conn:
        history_rows = conn.fetchall(
            "SELECT role, content FROM scan_chats WHERE scan_id = ? ORDER BY id ASC",
            (target_scan_id,),
        )

    used_count = sum(1 for r in history_rows if r["role"] == "user")
    if not is_admin and used_count >= MAX_GUEST_CHAT_PER_SCAN:
        raise HTTPException(
            status_code=429,
            detail=f"Bạn đã dùng hết {MAX_GUEST_CHAT_PER_SCAN} câu hỏi AI cho phiên tư vấn này.",
        )

    recent_history = history_rows[-10:]
    transcript_lines = []
    for r in recent_history:
        speaker = "Người dùng" if r["role"] == "user" else "MOG AI"
        transcript_lines.append(f"{speaker}: {r['content']}")
    transcript_lines.append(f"Người dùng: {user_msg}")
    prompt_text = "\n".join(transcript_lines)

    client = get_gemini_client()
    native_client = get_native_gemini_client()
    system_instruction = (
        _build_scan_chat_system_prompt(scan_row)
        if scan_row is not None
        else _build_general_chat_system_prompt()
    )

    is_proxy = isinstance(client, _AnthropicProxyClient)
    proxy_chat_models = ["gemini-3.8-flash", "gemini-4-argon"]

    reply_text = None
    used_model = CHAT_FALLBACK_MODELS[0]
    native_error = None
    proxy_error = None
    proxy_rate_limited = False

    # 1. Ưu tiên Google AI Studio gốc (GEMINI_NATIVE_KEY) cho Hỏi nhanh AI để tránh Cloudflare 429/1015 của proxy
    if native_client is not None:
        for model_name in CHAT_FALLBACK_MODELS:
            try:
                resp = await asyncio.to_thread(
                    native_client.models.generate_content,
                    model=model_name,
                    contents=[prompt_text],
                    config=types.GenerateContentConfig(
                        system_instruction=system_instruction,
                        temperature=0.35,
                    ),
                )
                text = (resp.text or "").strip()
                if text:
                    reply_text = text
                    used_model = model_name
                    break
            except Exception as exc:
                native_error = exc
                continue

    # 2. Fallback sang client chính (proxy hoặc native GEMINI_API_KEY) nếu bước 1 chưa trả lời được
    if reply_text is None:
        fallback_models = proxy_chat_models if is_proxy else CHAT_FALLBACK_MODELS
        for idx, model_name in enumerate(fallback_models):
            attempts = 1 if is_proxy else (2 if idx == 0 else 1)
            for attempt in range(attempts):
                try:
                    resp = await asyncio.to_thread(
                        client.models.generate_content,
                        model=model_name,
                        contents=[prompt_text],
                        config=types.GenerateContentConfig(
                            system_instruction=system_instruction,
                            temperature=0.35,
                        ),
                    )
                    text = (resp.text or "").strip()
                    if text:
                        reply_text = text
                        used_model = model_name
                        break
                except Exception as exc:
                    proxy_error = exc
                    err_str = str(exc)
                    if is_proxy and _is_proxy_rate_limit(exc):
                        proxy_rate_limited = True
                        break
                    if "404" in err_str or "NOT_FOUND" in err_str:
                        break
                    if ("503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str) and attempt + 1 < attempts:
                        await asyncio.sleep(1.5)
                        continue
                    break
            if reply_text is not None or proxy_rate_limited:
                break

    if reply_text is None:
        err_parts = []
        if native_error is not None:
            err_parts.append(f"Key gốc: {native_error}")
        if proxy_rate_limited:
            err_parts.append("Proxy: Cloudflare 429/1015 (giới hạn tốc độ)")
        elif proxy_error is not None:
            err_parts.append(f"Proxy: {proxy_error}")
        err_detail = " | ".join(err_parts) if err_parts else "Không rõ nguyên nhân"
        raise HTTPException(
            status_code=429 if (proxy_rate_limited and native_error is None) else 503,
            detail=f"AI tạm thời chưa trả lời được. Chi tiết: {err_detail}",
        )

    now_str = datetime.now().isoformat(timespec="seconds")
    owner_code = (scan_row.get("owner_code") if scan_row else None) or session["code"]
    with get_db(DB_PATH) as conn:
        conn.execute(
            "INSERT INTO scan_chats (scan_id, owner_code, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
            (target_scan_id, owner_code, user_msg, now_str),
        )
        conn.execute(
            "INSERT INTO scan_chats (scan_id, owner_code, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
            (target_scan_id, owner_code, reply_text, now_str),
        )
        conn.commit()

    new_used = used_count + 1
    return {
        "scan_id": target_scan_id,
        "has_scan": scan_row is not None,
        "context_label": context_label,
        "reply": reply_text,
        "used_model": used_model,
        "used_count": new_used,
        "limit": None if is_admin else MAX_GUEST_CHAT_PER_SCAN,
        "remaining": None if is_admin else max(0, MAX_GUEST_CHAT_PER_SCAN - new_used),
    }


@app.get("/api/history")
async def list_history(session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
            """
            SELECT id, created_at, age, gender, goal, overall_score, potential_score,
                   used_model, front_image_url, side_image_url
            FROM scans
            WHERE owner_code = ?
            ORDER BY created_at DESC
            """,
            (owner_code,),
        )
    return [dict(r) for r in rows]


@app.get("/api/history/{scan_id}")
async def get_history_item(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT result_json FROM scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi lịch sử.")
    data = json.loads(row[0])
    attach_videos_to_cases(data, overwrite=False)
    return data


@app.delete("/api/history/{scan_id}")
async def delete_history_item(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT front_image_url, side_image_url FROM scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        )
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
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
            "SELECT id, scan_id, title, phase, created_at FROM habits WHERE owner_code = ? ORDER BY id ASC",
            (owner_code,),
        )
        items = []
        for r in rows:
            hid = r["id"]
            done_today = conn.fetchone(
                "SELECT completed FROM habit_logs WHERE habit_id = ? AND log_date = ?",
                (hid, today_str),
            )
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
    with get_db(DB_PATH) as conn:
        new_id = conn.insert_returning_id(
            "INSERT INTO habits (scan_id, title, phase, created_at, owner_code) VALUES (?, ?, ?, ?, ?)",
            (None, title, payload.phase, now_str, owner_code),
        )
        conn.commit()
        return {"id": new_id, "title": title, "phase": payload.phase}


@app.post("/api/habits/from-scan/{scan_id}")
async def import_habits_from_scan(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT result_json FROM scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        )
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy lần chấm này.")
        data = json.loads(row[0])
        plan = data.get("priority_action_plan", {})
        existing = {
            r[0].strip().lower()
            for r in conn.fetchall("SELECT title FROM habits WHERE owner_code = ?", (owner_code,))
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
    with get_db(DB_PATH) as conn:
        owned = conn.fetchone(
            "SELECT 1 FROM habits WHERE id = ? AND owner_code = ?",
            (habit_id, owner_code),
        )
        if not owned:
            raise HTTPException(status_code=404, detail="Không tìm thấy thói quen này.")
        row = conn.fetchone(
            "SELECT completed FROM habit_logs WHERE habit_id = ? AND log_date = ?",
            (habit_id, today_str),
        )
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
    with get_db(DB_PATH) as conn:
        owned = conn.fetchone(
            "SELECT 1 FROM habits WHERE id = ? AND owner_code = ?",
            (habit_id, owner_code),
        )
        if not owned:
            raise HTTPException(status_code=404, detail="Không tìm thấy thói quen này.")
        conn.execute("DELETE FROM habit_logs WHERE habit_id = ?", (habit_id,))
        conn.execute("DELETE FROM habits WHERE id = ? AND owner_code = ?", (habit_id, owner_code))
        conn.commit()
    return {"deleted": habit_id}


class BatchHabitsRequest(BaseModel):
    items: list[str] = Field(..., min_length=1, max_length=25)
    phase: str = Field("7d", pattern="^(7d|30d|long)$")


@app.post("/api/habits/batch")
async def add_habits_batch(payload: BatchHabitsRequest, session: dict = Depends(require_session)):
    owner_code = session["code"]
    now_str = datetime.now().isoformat(timespec="seconds")
    added = 0
    with get_db(DB_PATH) as conn:
        existing = {
            r[0].strip().lower()
            for r in conn.fetchall("SELECT title FROM habits WHERE owner_code = ?", (owner_code,))
        }
        for raw_item in payload.items:
            clean = str(raw_item).strip()
            if clean and clean.lower() not in existing:
                conn.execute(
                    "INSERT INTO habits (scan_id, title, phase, created_at, owner_code) VALUES (?, ?, ?, ?, ?)",
                    (None, clean[:220], payload.phase, now_str, owner_code),
                )
                existing.add(clean.lower())
                added += 1
        conn.commit()
    return {"added": added}


def _build_body_system_prompt() -> str:
    return (
        "Bạn là chuyên gia phân tích hình thể (Physique & Posture Coach) của MOG AI, "
        "đánh giá ảnh vóc dáng (thẳng và/hoặc nghiêng) một cách khách quan, trung thực và khoa học.\n"
        "NGUYÊN TẮC BẮT BUỘC:\n"
        "1. Kiểm tra chất lượng ảnh trước: nếu ảnh quá tối, mờ nhòe, cắt mất thân trên/eo, hoặc mặc áo khoác quá rộng che hoàn toàn vóc dáng khiến không thể đánh giá, "
        "hãy đặt photo_gradable=false, overall_score=0.0, potential_score=0.0 và ghi rõ lý do trong photo_quality_note thay vì đoán mò.\n"
        "2. Chấm điểm theo phân phối chuẩn (5.0–5.5/10 là mức trung bình phổ thông; trên 7.5/10 phải có tỉ lệ V-taper rõ, cơ bắp cân đối và mức mỡ gọn). Không khen xã giao.\n"
        "3. Tham chiếu chuẩn thực tế theo tài liệu của hệ thống: tỉ lệ mỡ nam tối ưu để sắc nét cả mặt lẫn body là 10–12% (trên 15–16% nên ưu tiên giảm mỡ sạch/recomp), nữ tối ưu 18–22%; "
        "protein 1.6–1.8 g/kg cân nặng; giấc ngủ 7–9h (dưới 18 tuổi 8–10h); ưu tiên tư thế trục cột sống trung tính, xử lý võng lưng (APT) + cơ chày trước (tibialis) + vai gù/cổ rùa.\n"
        "4. AN TOÀN Y TẾ: Nếu người dùng dưới 18 tuổi, tuyệt đối KHÔNG khuyên cắt calo cực đoan, thực phẩm đốt mỡ, SARMs, steroid hay tập tạ quá tải sai kỹ thuật — ưu tiên dinh dưỡng đủ chất, giấc ngủ và kỹ thuật chuẩn.\n"
        "5. Trả về DUY NHẤT JSON hợp lệ theo đúng cấu trúc sau (không bọc markdown):\n"
        "{\n"
        "  \"photo_gradable\": true,\n"
        "  \"photo_quality_note\": \"Nhận xét ngắn về ánh sáng/góc chụp/trang phục\",\n"
        "  \"overall_score\": 5.8,\n"
        "  \"potential_score\": 7.8,\n"
        "  \"potential_note\": \"Giải thích tiềm năng khung xương, tỉ lệ vai-eo và khả năng cải thiện sau 8–12 tuần\",\n"
        "  \"estimated_body_fat_pct\": \"16–18%\",\n"
        "  \"body_fat_category\": \"Hơi thừa mỡ / Cần siết nhẹ\",\n"
        "  \"somatotype_frame\": \"Khung vai trung bình, eo khá gọn\",\n"
        "  \"v_taper_rating\": \"Trung bình khá (vai/eo ước tính ~1.40)\",\n"
        "  \"category_scores\": {\n"
        "    \"body_fat_definition\": {\"score\": 5.5, \"comment\": \"...\"},\n"
        "    \"v_taper_proportions\": {\"score\": 6.0, \"comment\": \"...\"},\n"
        "    \"posture_alignment\": {\"score\": 5.2, \"comment\": \"...\"},\n"
        "    \"upper_body_development\": {\"score\": 5.8, \"comment\": \"...\"},\n"
        "    \"core_lower_body\": {\"score\": 5.6, \"comment\": \"...\"}\n"
        "  },\n"
        "  \"posture_findings\": [\n"
        "    {\"issue\": \"Vai hơi tròn về trước (Rounded Shoulders)\", \"severity\": \"medium\", \"evidence\": \"...\", \"fix\": \"Face Pull 3x15, Wall Angels hằng ngày...\"}\n"
        "  ],\n"
        "  \"weak_points\": [\n"
        "    {\"muscle_group\": \"Vai giữa (Side Delts)\", \"reason\": \"Tạo độ rộng khung vai & V-taper nhanh nhất\", \"priority_exercises\": [\"Lateral Raise 4x12-15\", \"Cable Lateral Raise 3x15\"]}\n"
        "  ],\n"
        "  \"nutrition_targets\": {\n"
        "    \"phase\": \"Body Recomp / Giảm mỡ sạch\",\n"
        "    \"calories_note\": \"Thâm hụt nhẹ 250–350 kcal/ngày dưới TDEE\",\n"
        "    \"protein_g_note\": \"1.6–1.8 g/kg cân nặng/ngày\",\n"
        "    \"hydration_sleep_note\": \"Uống 2.5–3L nước, ngủ đủ 7–9h trước 23h30\"\n"
        "  },\n"
        "  \"roadmap_8_12_weeks\": {\n"
        "    \"phase_1_4w\": [\"...\"],\n"
        "    \"phase_5_8w\": [\"...\"],\n"
        "    \"phase_9_12w\": [\"...\"]\n"
        "  },\n"
        "  \"safety_notes\": [\"...\"]\n"
        "}"
    )


@app.post("/api/body/analyze")
async def analyze_body(
    front_image: UploadFile = File(..., description="Ảnh vóc dáng góc thẳng (bắt buộc)"),
    side_image: Optional[UploadFile] = File(None, description="Ảnh vóc dáng góc nghiêng 90° (tùy chọn)"),
    age: int = Form(19, ge=10, le=90),
    gender: str = Form("nam"),
    height_cm: float = Form(172.0, ge=100, le=230),
    weight_kg: float = Form(65.0, ge=25, le=250),
    training_env: str = Form("gym"),
    days_per_week: int = Form(4, ge=2, le=6),
    goal: str = Form("Tăng cơ V-taper & giữ mức mỡ gọn 10–12%"),
    analysis_mode: str = Form("standard"),
    session: dict = Depends(require_session),
):
    is_deep = analysis_mode.strip().lower() == "deep"
    scan_cost = DEEP_ANALYSIS_COST if is_deep else 1
    if session["role"] == "guest":
        if not bool(session.get("is_pro", False)):
            raise HTTPException(
                status_code=403,
                detail="Tính năng Chấm Body chỉ dành cho tài khoản Pro. Liên hệ Admin để mở khóa Pro (sử dụng đầy đủ Chấm mặt & Body)!",
            )
        rem_pro = int(session.get("remaining_scans", 0))
        if rem_pro < scan_cost:
            if is_deep and rem_pro >= 1:
                raise HTTPException(
                    status_code=403,
                    detail=f"Chế độ Chuyên sâu cần {scan_cost} lượt, bạn hiện còn {rem_pro} lượt. Hãy chuyển sang Tiêu chuẩn (1 lượt) hoặc liên hệ Admin nạp thêm lượt!",
                )
            raise HTTPException(
                status_code=403,
                detail=f"Bạn đã sử dụng hết {session['used_scans']}/{session['max_scans']} lượt chấm của gói Pro.",
            )

    owner_code = session["code"]
    front_bytes = None
    side_bytes = None
    parts = None
    try:
        if front_image.content_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(status_code=400, detail="Ảnh thẳng chỉ hỗ trợ JPG, PNG hoặc WebP.")
        front_bytes = await front_image.read()
        if len(front_bytes) > MAX_FILE_SIZE_BYTES:
            raise HTTPException(status_code=400, detail="Ảnh thẳng vượt quá 10MB.")

        ai_front_bytes, ai_front_mime = _compress_image_for_ai(front_bytes, front_image.content_type)
        parts = [types.Part.from_bytes(data=ai_front_bytes, mime_type=ai_front_mime)]
        has_side = False
        if side_image and side_image.filename:
            if side_image.content_type not in ALLOWED_IMAGE_TYPES:
                raise HTTPException(status_code=400, detail="Ảnh nghiêng chỉ hỗ trợ JPG, PNG hoặc WebP.")
            side_bytes = await side_image.read()
            if len(side_bytes) > MAX_FILE_SIZE_BYTES:
                raise HTTPException(status_code=400, detail="Ảnh nghiêng vượt quá 10MB.")
            if side_bytes:
                ai_side_bytes, ai_side_mime = _compress_image_for_ai(side_bytes, side_image.content_type)
                parts.append(types.Part.from_bytes(data=ai_side_bytes, mime_type=ai_side_mime))
                has_side = True

        bmi = round(weight_kg / ((height_cm / 100.0) ** 2), 1)
        env_label = "Phòng Gym đầy đủ thiết bị" if training_env == "gym" else "Tại nhà (Bodyweight / Tạ đơn)"
        user_context = (
            f"Hãy phân tích vóc dáng & tư thế dựa trên {'2 ảnh (ảnh 1: góc thẳng, ảnh 2: góc nghiêng)' if has_side else '1 ảnh góc thẳng (chưa có ảnh góc nghiêng)'}.\n"
            f"- Độ tuổi: {age}\n"
            f"- Giới tính: {gender}\n"
            f"- Chiều cao: {height_cm:.1f} cm | Cân nặng: {weight_kg:.1f} kg | BMI: {bmi}\n"
            f"- Môi trường tập: {env_label} | Số buổi/tuần: {days_per_week} buổi\n"
            f"- Mục tiêu ưu tiên: {goal}\n\n"
            "Hãy ước tính % mỡ, nhận xét tỉ lệ V-taper (vai/eo), soi các lỗi tư thế thực tế (APT/võng lưng, vai gù, cổ rùa, lệch vai), "
            "chỉ rõ 3–4 nhóm cơ yếu cần ưu tiên tập và đưa lộ trình 8–12 tuần cụ thể phù hợp môi trường tập & độ tuổi. "
            "Trả về DUY NHẤT JSON hợp lệ."
        )
        if is_deep:
            user_context += (
                "\n- CHẾ ĐỘ PHÂN TÍCH CHUYÊN SÂU (PRO DEEP): Phân tích sâu từng nhóm cơ mạnh/yếu, tỉ lệ vai-eo, tư thế cột sống/khung chậu và viết giáo án + dinh dưỡng chi tiết hơn theo thể trạng thực tế."
            )
        parts.append(user_context)

        client = get_gemini_client()
        candidate_models = _get_analysis_models(client, is_deep)
        system_instruction = _build_body_system_prompt()

        last_error = None
        result = None
        used_model = candidate_models[0]

        is_proxy = isinstance(client, _AnthropicProxyClient)
        for idx, model_name in enumerate(candidate_models):
            attempts = 1 if is_proxy else (2 if idx == 0 else 1)
            for attempt in range(attempts):
                try:
                    response = await asyncio.to_thread(
                        client.models.generate_content,
                        model=model_name,
                        contents=parts,
                        config=types.GenerateContentConfig(
                            system_instruction=system_instruction,
                            response_mime_type="application/json",
                            temperature=0.2,
                        ),
                    )
                    raw_text = (response.text or "").strip()
                    result = _parse_ai_json(raw_text)
                    used_model = model_name
                    break
                except json.JSONDecodeError as exc:
                    last_error = f"{model_name} JSON lỗi: {exc}"
                    if attempt + 1 < attempts:
                        await asyncio.sleep(1.0)
                        continue
                    break
                except Exception as exc:
                    last_error = exc
                    err_str = str(exc)
                    if is_proxy and _is_proxy_rate_limit(exc):
                        break
                    if "404" in err_str or "NOT_FOUND" in err_str:
                        break
                    if ("503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str) and attempt + 1 < attempts:
                        await asyncio.sleep(1.5)
                        continue
                    break
            if result is not None or (is_proxy and last_error is not None and isinstance(last_error, Exception) and _is_proxy_rate_limit(last_error)):
                break

        if result is None and is_proxy:
            native_client = get_native_gemini_client()
            if native_client is not None:
                native_models = _get_analysis_models(native_client, is_deep)
                for model_name in native_models:
                    try:
                        response = await asyncio.to_thread(
                            native_client.models.generate_content,
                            model=model_name,
                            contents=parts,
                            config=types.GenerateContentConfig(
                                system_instruction=system_instruction,
                                response_mime_type="application/json",
                                temperature=0.2,
                            ),
                        )
                        raw_text = (response.text or "").strip()
                        result = _parse_ai_json(raw_text)
                        used_model = model_name
                        break
                    except Exception as exc:
                        last_error = exc
                        continue

        if result is None:
            raise HTTPException(
                status_code=503,
                detail=f"Các model Gemini đều đang quá tải tạm thời. Vui lòng thử lại sau vài giây. Chi tiết: {last_error}",
            )

        scan_id = f"body_{uuid.uuid4().hex[:10]}"
        created_at = datetime.now().isoformat(timespec="seconds")

        # Privacy rule: NEVER save guest photos to disk or DB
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
            potential_score = float(result.get("potential_score", min(9.5, round(overall_score + 1.2, 1))))
            if potential_score < overall_score:
                potential_score = overall_score

        estimated_bf = str(result.get("estimated_body_fat_pct", "Chưa xác định"))[:40]
        result["photo_gradable"] = photo_gradable
        result["scan_id"] = scan_id
        result["created_at"] = created_at
        result["used_model"] = used_model
        result["overall_score"] = round(overall_score, 1)
        result["potential_score"] = round(potential_score, 1)
        result["height_cm"] = height_cm
        result["weight_kg"] = weight_kg
        result["bmi"] = bmi
        result["age"] = age
        result["gender"] = gender
        result["training_env"] = training_env
        result["days_per_week"] = days_per_week
        result["goal"] = goal
        result["front_image_url"] = front_url
        result["side_image_url"] = side_url

        with get_db(DB_PATH) as conn:
            conn.execute(
                """
                INSERT INTO body_scans (
                    id, created_at, age, gender, height_cm, weight_kg, goal,
                    overall_score, potential_score, estimated_bf_pct, used_model,
                    front_image_url, side_image_url, result_json, owner_code
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id,
                    created_at,
                    age,
                    gender,
                    height_cm,
                    weight_kg,
                    goal,
                    overall_score,
                    potential_score,
                    estimated_bf,
                    used_model,
                    front_url,
                    side_url,
                    json.dumps(result, ensure_ascii=False),
                    owner_code,
                ),
            )
            if session["role"] == "guest":
                conn.execute(
                    "UPDATE invite_codes SET used_scans = used_scans + ? WHERE code = ?",
                    (scan_cost, owner_code),
                )
                q_row = conn.fetchone(
                    "SELECT used_scans, max_scans FROM invite_codes WHERE code = ?",
                    (owner_code,),
                )
                pro_after = _get_guest_pro_access(conn, owner_code)
                if q_row:
                    result["quota"] = {
                        "used_scans": int(q_row[0]),
                        "max_scans": int(q_row[1]),
                        "remaining_scans": max(0, int(q_row[1]) - int(q_row[0])),
                        **pro_after,
                    }
            conn.commit()

        result["analysis_mode"] = "deep" if is_deep else "standard"
        result["scan_cost"] = scan_cost
        return result
    except HTTPException:
        raise
    except Exception as exc:
        return JSONResponse(
            status_code=500,
            content={"detail": f"Lỗi khi phân tích hình thể trên máy chủ: {exc}"},
        )
    finally:
        del front_bytes, side_bytes, parts
        gc.collect()


@app.get("/api/body/scans")
async def list_body_scans(session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        rows = conn.fetchall(
            """
            SELECT id, created_at, age, gender, height_cm, weight_kg, goal,
                   overall_score, potential_score, estimated_bf_pct, used_model,
                   front_image_url, side_image_url
            FROM body_scans
            WHERE owner_code = ?
            ORDER BY created_at DESC
            """,
            (owner_code,),
        )
    return [dict(r) for r in rows]


@app.get("/api/body/scans/{scan_id}")
async def get_body_scan(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT result_json FROM body_scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        )
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi phân tích Body này.")
    return json.loads(row[0])


@app.delete("/api/body/scans/{scan_id}")
async def delete_body_scan(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT front_image_url, side_image_url FROM body_scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        )
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi Body để xóa.")
        conn.execute("DELETE FROM body_scans WHERE id = ? AND owner_code = ?", (scan_id, owner_code))
        conn.commit()
    for url in row:
        if url:
            file_path = UPLOADS_DIR / Path(url).name
            if file_path.exists():
                file_path.unlink(missing_ok=True)
    return {"deleted": scan_id}


@app.post("/api/habits/from-body-scan/{scan_id}")
async def import_habits_from_body_scan(scan_id: str, session: dict = Depends(require_session)):
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            "SELECT result_json FROM body_scans WHERE id = ? AND owner_code = ?",
            (scan_id, owner_code),
        )
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy lần phân tích Body này.")
        data = json.loads(row[0])
        roadmap = data.get("roadmap_8_12_weeks", {}) or {}
        existing = {
            r[0].strip().lower()
            for r in conn.fetchall("SELECT title FROM habits WHERE owner_code = ?", (owner_code,))
        }
        now_str = datetime.now().isoformat(timespec="seconds")
        added = 0
        for phase_key, phase_label in [
            ("phase_1_4w", "7d"),
            ("phase_5_8w", "30d"),
            ("phase_9_12w", "long"),
        ]:
            for item in roadmap.get(phase_key, []) or []:
                clean = f"[Body] {str(item).strip()}"
                if clean and clean.lower() not in existing:
                    conn.execute(
                        "INSERT INTO habits (scan_id, title, phase, created_at, owner_code) VALUES (?, ?, ?, ?, ?)",
                        (scan_id, clean[:220], phase_label, now_str, owner_code),
                    )
                    existing.add(clean.lower())
                    added += 1
        conn.commit()
    return {"added": added}


@app.get("/uploads/{filename}")
async def serve_protected_upload(filename: str, session: dict = Depends(require_session)):
    safe_name = Path(filename).name
    expected_url = f"/uploads/{safe_name}"
    owner_code = session["code"]
    with get_db(DB_PATH) as conn:
        row = conn.fetchone(
            """
            SELECT 1 FROM scans
            WHERE owner_code = ? AND (front_image_url = ? OR side_image_url = ?)
            LIMIT 1
            """,
            (owner_code, expected_url, expected_url),
        )
        if not row:
            row = conn.fetchone(
                """
                SELECT 1 FROM body_scans
                WHERE owner_code = ? AND (front_image_url = ? OR side_image_url = ?)
                LIMIT 1
                """,
                (owner_code, expected_url, expected_url),
            )
    if not row:
        raise HTTPException(status_code=403, detail="Bạn không có quyền xem ảnh này.")
    file_path = UPLOADS_DIR / safe_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy tệp ảnh.")
    return FileResponse(file_path)


COMMUNITY_RETENTION_DAYS = 7
_community_last_post: dict[str, float] = {}


def _purge_expired_community_messages(conn: DBConn) -> str:
    cutoff_iso = (datetime.utcnow() - timedelta(days=COMMUNITY_RETENTION_DAYS)).isoformat(timespec="seconds") + "Z"
    conn.execute("DELETE FROM community_messages WHERE created_at < ?", (cutoff_iso,))
    return cutoff_iso


class CommunityMessageRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=500)
    display_name: Optional[str] = Field(None, max_length=32)


@app.get("/api/community/messages")
async def list_community_messages(session: dict = Depends(require_session)):
    owner_code = session["code"]
    is_admin_user = session.get("role") == "admin"
    with get_db(DB_PATH) as conn:
        cutoff_iso = _purge_expired_community_messages(conn)
        conn.commit()
        rows = conn.fetchall(
            """
            SELECT id, owner_code, display_name, is_admin, content, created_at
            FROM community_messages
            WHERE created_at >= ?
            ORDER BY id DESC
            LIMIT 80
            """,
            (cutoff_iso,),
        )
    messages = []
    for r in reversed(rows):
        is_mine = r[1] == owner_code
        messages.append(
            {
                "id": int(r[0]),
                "display_name": r[2],
                "is_admin": bool(r[3]),
                "content": r[4],
                "created_at": r[5],
                "is_mine": is_mine,
                "can_delete": is_mine or is_admin_user,
            }
        )
    return {"retention_days": COMMUNITY_RETENTION_DAYS, "messages": messages}


@app.post("/api/community/messages")
async def post_community_message(payload: CommunityMessageRequest, session: dict = Depends(require_session)):
    owner_code = session["code"]
    is_admin_user = session.get("role") == "admin"
    clean_content = payload.content.strip()
    if not clean_content:
        raise HTTPException(status_code=400, detail="Nội dung tin nhắn không được để trống.")

    now_ts = time.time()
    last_ts = _community_last_post.get(owner_code, 0.0)
    if not is_admin_user and (now_ts - last_ts) < 2.5:
        raise HTTPException(status_code=429, detail="Bạn đang nhắn quá nhanh, vui lòng đợi vài giây.")
    _community_last_post[owner_code] = now_ts

    raw_nick = (payload.display_name or "").strip()
    if raw_nick:
        display_name = raw_nick[:32]
    elif is_admin_user:
        display_name = "Admin"
    else:
        display_name = (session.get("label") or "Thành viên").strip()[:32] or "Thành viên"

    now_iso = datetime.utcnow().isoformat(timespec="seconds") + "Z"
    with get_db(DB_PATH) as conn:
        _purge_expired_community_messages(conn)
        msg_id = conn.insert_returning_id(
            """
            INSERT INTO community_messages (owner_code, display_name, is_admin, content, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (owner_code, display_name, 1 if is_admin_user else 0, clean_content[:500], now_iso),
        )
        conn.commit()
    return {
        "id": msg_id,
        "display_name": display_name,
        "is_admin": is_admin_user,
        "content": clean_content[:500],
        "created_at": now_iso,
        "is_mine": True,
        "can_delete": True,
    }


@app.delete("/api/community/messages/{msg_id}")
async def delete_community_message(msg_id: int, session: dict = Depends(require_session)):
    owner_code = session["code"]
    is_admin_user = session.get("role") == "admin"
    with get_db(DB_PATH) as conn:
        row = conn.fetchone("SELECT owner_code FROM community_messages WHERE id = ?", (msg_id,))
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy tin nhắn này.")
        if not is_admin_user and row[0] != owner_code:
            raise HTTPException(status_code=403, detail="Bạn chỉ có thể xóa tin nhắn của chính mình.")
        conn.execute("DELETE FROM community_messages WHERE id = ?", (msg_id,))
        conn.commit()
    return {"deleted": msg_id}


_mindset_ai_last_call: dict[str, float] = {}
MINDSET_MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MINDSET_ALLOWED_IMAGE_MIMES = {"image/jpeg", "image/png", "image/webp"}
MINDSET_ALLOWED_TEXT_EXTS = {".txt", ".md", ".csv"}


async def _prepare_study_upload_part(upload: UploadFile):
    raw = await upload.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Tệp tải lên đang trống.")
    if len(raw) > MINDSET_MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="Tệp vượt quá giới hạn 10MB. Vui lòng nén nhẹ hoặc chụp gọn hơn.")

    filename = (upload.filename or "").lower()
    mime = (upload.content_type or "").lower()

    if mime in MINDSET_ALLOWED_IMAGE_MIMES or filename.endswith((".jpg", ".jpeg", ".png", ".webp")):
        if mime not in MINDSET_ALLOWED_IMAGE_MIMES:
            if filename.endswith(".png"):
                mime = "image/png"
            elif filename.endswith(".webp"):
                mime = "image/webp"
            else:
                mime = "image/jpeg"
        return types.Part.from_bytes(data=raw, mime_type=mime)

    if mime == "application/pdf" or filename.endswith(".pdf"):
        return types.Part.from_bytes(data=raw, mime_type="application/pdf")

    if mime.startswith("text/") or any(filename.endswith(ext) for ext in MINDSET_ALLOWED_TEXT_EXTS):
        try:
            text_content = raw.decode("utf-8")
        except UnicodeDecodeError:
            text_content = raw.decode("latin-1", errors="ignore")
        text_content = text_content.strip()
        if not text_content:
            raise HTTPException(status_code=400, detail="Tệp văn bản không có nội dung để đọc.")
        return f"Nội dung tệp tải lên ({upload.filename or 'notes.txt'}):\n{text_content[:24000]}"

    raise HTTPException(
        status_code=400,
        detail="Định dạng chưa hỗ trợ. Hãy tải lên ảnh (JPG/PNG/WebP), PDF, hoặc tệp văn bản (.txt, .md, .csv).",
    )


MAX_GUEST_MINDSET_AI_PER_DAY = int(os.getenv("MAX_GUEST_MINDSET_AI_PER_DAY", "5"))
MAX_GUEST_MINDSET_AI_TOTAL = int(os.getenv("MAX_GUEST_MINDSET_AI_TOTAL", "25"))


def _get_mindset_ai_quota(owner_code: str, is_admin: bool) -> dict:
    if is_admin:
        return {
            "unlimited": True,
            "used_today": 0,
            "limit_per_day": 0,
            "remaining_today": 9999,
            "used_total": 0,
            "limit_total": 0,
            "remaining_total": 9999,
        }
    today_str = date.today().isoformat()
    with get_db(DB_PATH) as conn:
        row_today = conn.fetchone(
            "SELECT COUNT(*) FROM mindset_ai_usage WHERE owner_code = ? AND usage_date = ?",
            (owner_code, today_str),
        )
        row_total = conn.fetchone(
            "SELECT COUNT(*) FROM mindset_ai_usage WHERE owner_code = ?",
            (owner_code,),
        )
    used_today = int(row_today[0]) if row_today else 0
    used_total = int(row_total[0]) if row_total else 0
    return {
        "unlimited": False,
        "used_today": used_today,
        "limit_per_day": MAX_GUEST_MINDSET_AI_PER_DAY,
        "remaining_today": max(0, MAX_GUEST_MINDSET_AI_PER_DAY - used_today),
        "used_total": used_total,
        "limit_total": MAX_GUEST_MINDSET_AI_TOTAL,
        "remaining_total": max(0, MAX_GUEST_MINDSET_AI_TOTAL - used_total),
    }


def _enforce_mindset_ai_quota(owner_code: str, is_admin: bool) -> None:
    if is_admin:
        return
    q = _get_mindset_ai_quota(owner_code, False)
    if q["remaining_total"] <= 0:
        raise HTTPException(
            status_code=429,
            detail=f"Bạn đã dùng hết hạn mức {q['limit_total']} lượt tải tệp AI học tập của mã mời này. Bạn vẫn có thể nhập thủ công hoặc nhập file CSV/JSON miễn phí!",
        )
    if q["remaining_today"] <= 0:
        raise HTTPException(
            status_code=429,
            detail=f"Bạn đã dùng hết {q['limit_per_day']} lượt tải tệp AI hôm nay. Vui lòng quay lại vào ngày mai hoặc nhập thủ công / CSV miễn phí!",
        )


def _record_mindset_ai_usage(owner_code: str, action_type: str) -> None:
    today_str = date.today().isoformat()
    now_iso = datetime.now().isoformat(timespec="seconds")
    with get_db(DB_PATH) as conn:
        conn.execute(
            "INSERT INTO mindset_ai_usage (owner_code, action_type, usage_date, created_at) VALUES (?, ?, ?, ?)",
            (owner_code, action_type, today_str, now_iso),
        )
        conn.commit()


@app.get("/api/mindset/ai-quota")
async def get_mindset_ai_quota(session: dict = Depends(require_session)):
    return _get_mindset_ai_quota(session["code"], session.get("role") == "admin")


async def _call_gemini_json(parts: list, system_instruction: str, temperature: float = 0.2) -> tuple[dict, str]:
    client = get_gemini_client()
    native_client = get_native_gemini_client()
    is_proxy = isinstance(client, _AnthropicProxyClient)
    proxy_models = ["gemini-3.8-flash", "gemini-4-argon"]
    last_error = None

    if native_client is not None:
        for model_name in CHAT_FALLBACK_MODELS:
            try:
                response = await asyncio.to_thread(
                    native_client.models.generate_content,
                    model=model_name,
                    contents=parts,
                    config=types.GenerateContentConfig(
                        system_instruction=system_instruction,
                        response_mime_type="application/json",
                        temperature=temperature,
                    ),
                )
                raw_text = (response.text or "").strip()
                return _parse_ai_json(raw_text), model_name
            except Exception as exc:
                last_error = exc
                continue

    candidate_models = proxy_models if is_proxy else list(CHAT_FALLBACK_MODELS)
    for idx, model_name in enumerate(candidate_models):
        attempts = 1 if is_proxy else (2 if idx == 0 else 1)
        for attempt in range(attempts):
            try:
                response = await asyncio.to_thread(
                    client.models.generate_content,
                    model=model_name,
                    contents=parts,
                    config=types.GenerateContentConfig(
                        system_instruction=system_instruction,
                        response_mime_type="application/json",
                        temperature=temperature,
                    ),
                )
                raw_text = (response.text or "").strip()
                return _parse_ai_json(raw_text), model_name
            except json.JSONDecodeError as exc:
                last_error = exc
                break
            except Exception as exc:
                last_error = exc
                err_str = str(exc)
                if is_proxy and _is_proxy_rate_limit(exc):
                    break
                if "404" in err_str or "NOT_FOUND" in err_str:
                    break
                if ("503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str) and attempt + 1 < attempts:
                    await asyncio.sleep(1.3)
                    continue
                break
        if is_proxy and isinstance(last_error, Exception) and _is_proxy_rate_limit(last_error):
            break
    raise HTTPException(
        status_code=503,
        detail=f"AI đang quá tải tạm thời hoặc không đọc được tệp. Vui lòng thử lại sau vài giây. ({last_error})",
    )


@app.post("/api/mindset/extract-notes")
@app.post("/api/mindset/extract-errors")
async def extract_errors_from_upload(
    file: UploadFile = File(...),
    subject_hint: str = Form(""),
    note: str = Form(""),
    session: dict = Depends(require_session),
):
    owner_code = session["code"]
    is_admin_user = session.get("role") == "admin"
    if not is_admin_user:
        now_ts = time.time()
        if now_ts - _mindset_ai_last_call.get(owner_code, 0.0) < 3.0:
            raise HTTPException(status_code=429, detail="Vui lòng đợi vài giây trước khi tải tệp tiếp theo.")
        _enforce_mindset_ai_quota(owner_code, False)
        _mindset_ai_last_call[owner_code] = now_ts

    try:
        file_part = await _prepare_study_upload_part(file)
        prompt = (
            "Hãy đọc kỹ ảnh bài học / bài làm / slide PDF / trang vở hoặc file ghi chú đính kèm và trích xuất bộ Note ôn tập chất lượng cao "
            "phục vụ ôn thi & ghi nhớ chủ động (Active Recall + Spaced Repetition 1-3-7-14 ngày).\n"
            f"- Gợi ý môn học từ người dùng: {subject_hint.strip() or 'Tự nhận diện theo nội dung'}\n"
            f"- Ghi chú thêm từ người dùng: {note.strip() or 'Không có'}\n"
            "Trả về DUY NHẤT JSON hợp lệ đúng cấu trúc:\n"
            '{"doc_title": "Tên ngắn gọn của tài liệu/bài học", "subject": "Tên môn học", '
            '"summary": "Tóm tắt cốt lõi tài liệu trong 2-3 câu ngắn gọn", '
            '"notes": [{"type": "key_point | formula | mistake", "topic": "Phần/chương", '
            '"front": "Câu hỏi gợi nhớ / tên khái niệm / câu làm sai", '
            '"back": "Đáp án chuẩn / công thức / cách giải đúng", '
            '"note_detail": "Giải thích bản chất, điều kiện áp dụng hoặc bẫy dễ nhầm"}]}\n'
            "Quy tắc chọn type:\n"
            "- 'key_point': ý chính, định nghĩa, nguyên lý cốt lõi cần nhớ.\n"
            "- 'formula': công thức, quy tắc, cấu trúc ngữ pháp, định lý.\n"
            "- 'mistake': lỗi sai trong bài làm, bẫy đề thi hoặc chỗ rất dễ nhầm.\n"
            "Trích tối đa 10 note sát thực tế nhất, viết ngắn gọn, rõ ràng bằng tiếng Việt."
        )
        system_instruction = (
            "Bạn là gia sư học thuật của MOG AI chuyên chưng cất tài liệu thành Flashcard Note (Ý chính, Công thức, Lỗi sai) "
            "theo phương pháp Active Recall và Spaced Repetition 1-3-7-14. Chỉ trích xuất từ nội dung thực sự có trong tệp; không bịa đặt."
        )
        data, used_model = await _call_gemini_json([file_part, prompt], system_instruction, temperature=0.2)
        data = data if isinstance(data, dict) else {}

        doc_title = str(data.get("doc_title") or (file.filename or "Tài liệu học tập")).strip()[:120]
        doc_subject = str(data.get("subject") or subject_hint or "Kỹ năng / Khác").strip()[:60]
        raw_notes = data.get("notes") if isinstance(data.get("notes"), list) else []

        cleaned_notes = []
        valid_types = {"key_point", "formula", "mistake"}
        for item in raw_notes[:12]:
            if not isinstance(item, dict):
                continue
            n_type = str(item.get("type") or "key_point").strip().lower()
            if n_type not in valid_types:
                n_type = "key_point"
            front = str(item.get("front") or item.get("mistake") or "").strip()
            back = str(item.get("back") or item.get("fix") or "").strip()
            if not front and not back:
                continue
            cleaned_notes.append(
                {
                    "type": n_type,
                    "subject": str(item.get("subject") or doc_subject).strip()[:60],
                    "topic": str(item.get("topic") or "Tổng hợp").strip()[:120],
                    "front": (front or "Điểm cần nhớ")[:280],
                    "back": (back or "Xem lại nội dung trọng tâm trong tài liệu")[:320],
                    "note_detail": str(item.get("note_detail") or item.get("reason") or "").strip()[:280],
                }
            )

        # Backward-compatible errors list
        raw_errors = data.get("errors") if isinstance(data.get("errors"), list) else []
        cleaned_errors = []
        if raw_errors:
            for item in raw_errors[:8]:
                if not isinstance(item, dict):
                    continue
                mistake = str(item.get("mistake") or "").strip()
                if not mistake:
                    continue
                cleaned_errors.append(
                    {
                        "subject": str(item.get("subject") or doc_subject).strip()[:60],
                        "topic": str(item.get("topic") or "Tổng hợp").strip()[:120],
                        "mistake": mistake[:240],
                        "reason": str(item.get("reason") or "Cần xem lại bản chất & điều kiện áp dụng").strip()[:240],
                        "fix": str(item.get("fix") or "Làm lại không nhìn lời giải & ôn mốc 1-3-7-14").strip()[:240],
                    }
                )
        else:
            for n in cleaned_notes:
                if n["type"] == "mistake":
                    cleaned_errors.append(
                        {
                            "subject": n["subject"],
                            "topic": n["topic"],
                            "mistake": n["front"][:240],
                            "reason": (n["note_detail"] or "Dễ nhầm lẫn / cần ôn kỹ")[:240],
                            "fix": n["back"][:240],
                        }
                    )

        if not is_admin_user:
            _record_mindset_ai_usage(owner_code, "extract_errors")
        return {
            "doc_title": doc_title,
            "subject": doc_subject,
            "summary": str(data.get("summary") or f"Đã trích xuất {len(cleaned_notes)} ghi chú ôn tập từ tài liệu.").strip(),
            "notes": cleaned_notes,
            "errors": cleaned_errors,
            "used_model": used_model,
            "quota": _get_mindset_ai_quota(owner_code, is_admin_user),
        }
    finally:
        gc.collect()


@app.post("/api/mindset/quiz-from-upload")
async def generate_quiz_from_upload(
    file: UploadFile = File(...),
    num_questions: int = Form(5),
    subject_hint: str = Form(""),
    session: dict = Depends(require_session),
):
    owner_code = session["code"]
    is_admin_user = session.get("role") == "admin"
    if not is_admin_user:
        now_ts = time.time()
        if now_ts - _mindset_ai_last_call.get(owner_code, 0.0) < 3.0:
            raise HTTPException(status_code=429, detail="Vui lòng đợi vài giây trước khi tạo bài kiểm tra mới.")
        _enforce_mindset_ai_quota(owner_code, False)
        _mindset_ai_last_call[owner_code] = now_ts

    q_count = max(3, min(10, int(num_questions or 5)))
    try:
        file_part = await _prepare_study_upload_part(file)
        prompt = (
            f"Hãy đọc kỹ tài liệu / ảnh trang vở / slide đính kèm và tạo đúng {q_count} câu hỏi trắc nghiệm 4 đáp án "
            "để kiểm tra mức độ hiểu sâu (Active Recall), ưu tiên câu hỏi hiểu bản chất và bẫy dễ nhầm thay vì hỏi học vẹt.\n"
            f"- Gợi ý môn học/chủ đề: {subject_hint.strip() or 'Tự nhận diện theo nội dung'}\n"
            "Trả về DUY NHẤT JSON hợp lệ đúng cấu trúc:\n"
            '{"title": "Tiêu đề bài kiểm tra", "subject": "Tên môn học", "summary": "Tóm tắt 2-3 ý cốt lõi từ tài liệu", '
            '"questions": [{"topic": "Mục nhỏ", "question": "Nội dung câu hỏi", "options": ["Đáp án A", "Đáp án B", "Đáp án C", "Đáp án D"], "answer_index": 0, "explanation": "Giải thích ngắn vì sao đáp án đúng"}]}'
        )
        system_instruction = (
            "Bạn là giảng viên & chuyên gia kiểm tra kiến thức Active Recall của MOG AI. "
            "Mỗi câu hỏi phải có đúng 4 lựa chọn rõ ràng, chỉ 1 đáp án đúng (answer_index từ 0 đến 3), bám sát nội dung tệp người dùng tải lên, trình bày bằng tiếng Việt dễ hiểu."
        )
        data, used_model = await _call_gemini_json([file_part, prompt], system_instruction, temperature=0.3)
        raw_qs = data.get("questions") if isinstance(data, dict) else []
        cleaned_qs = []
        if isinstance(raw_qs, list):
            for q in raw_qs[:10]:
                if not isinstance(q, dict):
                    continue
                q_text = str(q.get("question") or "").strip()
                opts = q.get("options") if isinstance(q.get("options"), list) else []
                opts = [str(o).strip() for o in opts if str(o).strip()][:4]
                if not q_text or len(opts) < 2:
                    continue
                ans_idx = int(q.get("answer_index", 0) or 0)
                if ans_idx < 0 or ans_idx >= len(opts):
                    ans_idx = 0
                cleaned_qs.append(
                    {
                        "topic": str(q.get("topic") or "Trọng tâm").strip()[:100],
                        "question": q_text[:400],
                        "options": opts,
                        "answer_index": ans_idx,
                        "explanation": str(q.get("explanation") or "Xem lại ý cốt lõi trong tài liệu.").strip()[:360],
                    }
                )
        if not is_admin_user:
            _record_mindset_ai_usage(owner_code, "quiz_upload")
        return {
            "title": str(data.get("title") or "Bài kiểm tra kiến thức nhanh").strip(),
            "subject": str(data.get("subject") or subject_hint or "Kỹ năng / Khác").strip()[:60],
            "summary": str(data.get("summary") or "").strip(),
            "questions": cleaned_qs,
            "used_model": used_model,
            "quota": _get_mindset_ai_quota(owner_code, is_admin_user),
        }
    finally:
        gc.collect()


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    reload_enabled = os.getenv("RELOAD", "false").lower() in {"1", "true", "yes"}
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=reload_enabled)
