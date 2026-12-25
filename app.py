import asyncio
import gc
import json
import os
import sqlite3
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types
from pydantic import BaseModel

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
        conn.commit()


init_db()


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


@app.get("/")
async def serve_index():
    return FileResponse(
        STATIC_DIR / "index.html",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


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
):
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

        front_ext = EXT_BY_MIME.get(front_image.content_type, ".jpg")
        front_filename = f"{scan_id}_front{front_ext}"
        (UPLOADS_DIR / front_filename).write_bytes(front_bytes)
        front_url = f"/uploads/{front_filename}"

        side_url = None
        if has_side and side_bytes:
            side_ext = EXT_BY_MIME.get(side_image.content_type, ".jpg")
            side_filename = f"{scan_id}_side{side_ext}"
            (UPLOADS_DIR / side_filename).write_bytes(side_bytes)
            side_url = f"/uploads/{side_filename}"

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
                    used_model, front_image_url, side_image_url, landmarks_json, result_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                ),
            )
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
async def list_videos():
    return load_all_videos()


@app.get("/api/history")
async def list_history():
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT id, created_at, age, gender, goal, overall_score, potential_score,
                   used_model, front_image_url, side_image_url
            FROM scans
            ORDER BY created_at DESC
            """
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/history/{scan_id}")
async def get_history_item(scan_id: str):
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute("SELECT result_json FROM scans WHERE id = ?", (scan_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi lịch sử.")
    data = json.loads(row[0])
    attach_videos_to_cases(data, overwrite=False)
    return data


@app.delete("/api/history/{scan_id}")
async def delete_history_item(scan_id: str):
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            "SELECT front_image_url, side_image_url FROM scans WHERE id = ?", (scan_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy bản ghi để xóa.")
        conn.execute("DELETE FROM scans WHERE id = ?", (scan_id,))
        conn.commit()

    for url in row:
        if url:
            file_path = UPLOADS_DIR / Path(url).name
            if file_path.exists():
                file_path.unlink(missing_ok=True)
    return {"deleted": scan_id}


@app.get("/api/habits")
async def list_habits():
    today_str = date.today().isoformat()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT id, scan_id, title, phase, created_at FROM habits ORDER BY id ASC").fetchall()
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
async def add_habit(payload: NewHabitRequest):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Tên thói quen không được để trống.")
    now_str = datetime.now().isoformat(timespec="seconds")
    with sqlite3.connect(DB_PATH) as conn:
        cur = conn.execute(
            "INSERT INTO habits (scan_id, title, phase, created_at) VALUES (?, ?, ?, ?)",
            (None, title, payload.phase, now_str),
        )
        conn.commit()
        return {"id": cur.lastrowid, "title": title, "phase": payload.phase}


@app.post("/api/habits/from-scan/{scan_id}")
async def import_habits_from_scan(scan_id: str):
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute("SELECT result_json FROM scans WHERE id = ?", (scan_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy lần chấm này.")
        data = json.loads(row[0])
        plan = data.get("priority_action_plan", {})
        existing = {
            r[0].strip().lower()
            for r in conn.execute("SELECT title FROM habits").fetchall()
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
                        "INSERT INTO habits (scan_id, title, phase, created_at) VALUES (?, ?, ?, ?)",
                        (scan_id, clean, phase_label, now_str),
                    )
                    existing.add(clean.lower())
                    added += 1
        conn.commit()
    return {"added": added}


@app.post("/api/habits/{habit_id}/toggle")
async def toggle_habit(habit_id: int):
    today_str = date.today().isoformat()
    with sqlite3.connect(DB_PATH) as conn:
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
async def delete_habit(habit_id: int):
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("DELETE FROM habit_logs WHERE habit_id = ?", (habit_id,))
        conn.execute("DELETE FROM habits WHERE id = ?", (habit_id,))
        conn.commit()
    return {"deleted": habit_id}


app.mount("/uploads", StaticFiles(directory=UPLOADS_DIR), name="uploads")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    reload_enabled = os.getenv("RELOAD", "false").lower() in {"1", "true", "yes"}
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=reload_enabled)
