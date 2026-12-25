"""
Module đo đạc hình học khuôn mặt bằng MediaPipe FaceLandmarker (478 điểm mốc).
Hỗ trợ cả MediaPipe Tasks API mới (0.10.20+) lẫn solutions.face_mesh cũ.
"""

from __future__ import annotations

import gc
import math
from pathlib import Path
from typing import Any, Dict, List

try:
    import cv2
    import mediapipe as mp
    import numpy as np

    MEDIAPIPE_AVAILABLE = True
except Exception:
    MEDIAPIPE_AVAILABLE = False

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
MODEL_CANDIDATES = [
    DATA_DIR / "face_landmarker.task",
    BASE_DIR / "face_landmarker.task",
]


def _dist(p1: tuple[float, float], p2: tuple[float, float]) -> float:
    return math.hypot(p1[0] - p2[0], p1[1] - p2[1])


def _find_model_file() -> Path | None:
    for p in MODEL_CANDIDATES:
        if p.exists() and p.stat().st_size > 100_000:
            return p
    return None


def _extract_landmarks(img_rgb: Any) -> tuple[List[Any] | None, str | None]:
    """Trả về (danh sách 478 landmark, thông báo lỗi nếu có)."""
    # Ưu tiên 1: MediaPipe Tasks API mới (mediapipe >= 0.10.20)
    try:
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision as mp_vision

        model_path = _find_model_file()
        if model_path is None:
            return (
                None,
                "Thiếu file model data/face_landmarker.task cho MediaPipe bản mới. Hãy bảo Antigravity tải face_landmarker.task vào thư mục data/.",
            )

        base_options = mp_python.BaseOptions(model_asset_path=str(model_path))
        options = mp_vision.FaceLandmarkerOptions(
            base_options=base_options,
            running_mode=mp_vision.RunningMode.IMAGE,
            num_faces=1,
            min_face_detection_confidence=0.5,
        )
        with mp_vision.FaceLandmarker.create_from_options(options) as landmarker:
            mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=img_rgb)
            detection = landmarker.detect(mp_image)
        if not detection.face_landmarks:
            return None, "Không phát hiện rõ khuôn mặt trong ảnh chụp thẳng để đo hình học."
        return detection.face_landmarks[0], None
    except ImportError:
        pass
    except Exception as exc:
        # Nếu Tasks API lỗi ngoài ý muốn, thử fallback sang solutions.face_mesh
        tasks_err = str(exc)
    else:
        tasks_err = None

    # Ưu tiên 2: Legacy solutions.face_mesh (mediapipe cũ hơn)
    if hasattr(mp, "solutions") and hasattr(mp.solutions, "face_mesh"):
        with mp.solutions.face_mesh.FaceMesh(
            static_image_mode=True,
            max_num_faces=1,
            refine_landmarks=True,
            min_detection_confidence=0.5,
        ) as face_mesh:
            results = face_mesh.process(img_rgb)
        if not results.multi_face_landmarks:
            return None, "Không phát hiện rõ khuôn mặt trong ảnh chụp thẳng để đo hình học."
        return results.multi_face_landmarks[0].landmark, None

    return None, f"Không thể khởi chạy MediaPipe FaceLandmarker: {tasks_err or 'thiếu API phù hợp'}"


def analyze_front_landmarks(image_bytes: bytes) -> Dict[str, Any]:
    """
    Trích xuất các chỉ số hình học chính từ ảnh chụp thẳng:
    - ESR (Eye Separation Ratio): chuẩn 0.45 - 0.47
    - Symmetry Score (%): độ cân đối trái/phải của mắt, lông mày, miệng, hàm
    - Facial Thirds (%): tỷ lệ trán (ước lượng), giữa mặt, 1/3 dưới
    - Canthal Tilt (°): góc nghiêng khóe mắt trái & phải
    - fWHR: tỷ lệ rộng/cao tầng mặt trên
    - overlay_points: tọa độ chuẩn hóa [0..1] để vẽ khung đo trực quan trên Frontend
    """
    if not MEDIAPIPE_AVAILABLE:
        return {
            "available": False,
            "reason": "Chưa cài mediapipe/opencv-python-headless. Chạy `pip install -r requirements.txt` để bật đo 478 điểm mốc.",
        }

    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    img_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    del arr
    if img_bgr is None:
        return {"available": False, "reason": "Không thể giải mã ảnh để đo landmark."}

    h, w = img_bgr.shape[:2]
    max_dim = max(h, w)
    if max_dim > 1024:
        scale = 1024.0 / max_dim
        img_bgr = cv2.resize(
            img_bgr,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
        h, w = img_bgr.shape[:2]

    img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
    del img_bgr

    try:
        lm, err = _extract_landmarks(img_rgb)
    finally:
        del img_rgb
        gc.collect()

    if err or not lm:
        return {"available": False, "reason": err or "Không đo được landmark."}

    def px(idx: int) -> tuple[float, float]:
        return (lm[idx].x * w, lm[idx].y * h)

    def norm(idx: int) -> dict[str, float]:
        return {"x": round(lm[idx].x, 4), "y": round(lm[idx].y, 4)}

    left_face = px(234)
    right_face = px(454)
    bizygomatic_w = _dist(left_face, right_face)

    if len(lm) >= 474:
        left_pupil = px(468)
        right_pupil = px(473)
        left_pupil_n = norm(468)
        right_pupil_n = norm(473)
    else:
        left_pupil = ((px(33)[0] + px(133)[0]) / 2, (px(33)[1] + px(133)[1]) / 2)
        right_pupil = ((px(362)[0] + px(263)[0]) / 2, (px(362)[1] + px(263)[1]) / 2)
        left_pupil_n = {"x": round(left_pupil[0] / w, 4), "y": round(left_pupil[1] / h, 4)}
        right_pupil_n = {"x": round(right_pupil[0] / w, 4), "y": round(right_pupil[1] / h, 4)}

    ipd = _dist(left_pupil, right_pupil)
    esr = round(ipd / bizygomatic_w, 3) if bizygomatic_w > 1 else None

    top_forehead = px(10)
    glabella = px(9)
    subnasale = px(2)
    chin = px(152)

    upper_h = abs(glabella[1] - top_forehead[1])
    mid_h = abs(subnasale[1] - glabella[1])
    lower_h = abs(chin[1] - subnasale[1])
    total_h = upper_h + mid_h + lower_h

    if total_h > 1:
        thirds = {
            "upper_pct": round(upper_h / total_h * 100, 1),
            "mid_pct": round(mid_h / total_h * 100, 1),
            "lower_pct": round(lower_h / total_h * 100, 1),
        }
    else:
        thirds = None

    upper_lip = px(0)
    upper_face_h = abs(upper_lip[1] - glabella[1])
    fwhr = round(bizygomatic_w / upper_face_h, 2) if upper_face_h > 1 else None

    l_outer, l_inner = px(33), px(133)
    left_tilt = math.degrees(math.atan2(l_inner[1] - l_outer[1], abs(l_inner[0] - l_outer[0]) + 1e-6))
    r_inner, r_outer = px(362), px(263)
    right_tilt = math.degrees(math.atan2(r_inner[1] - r_outer[1], abs(r_outer[0] - r_inner[0]) + 1e-6))
    avg_canthal_tilt = round((left_tilt + right_tilt) / 2, 1)

    face_height = _dist(top_forehead, chin)
    if face_height > 1:
        pairs = [
            (70, 300),
            (33, 263),
            (61, 291),
            (172, 397),
        ]
        head_roll = math.atan2(right_pupil[1] - left_pupil[1], right_pupil[0] - left_pupil[0])
        cos_r, sin_r = math.cos(-head_roll), math.sin(-head_roll)

        def rot_y(p: tuple[float, float]) -> float:
            return p[0] * sin_r + p[1] * cos_r

        diffs = [abs(rot_y(px(a)) - rot_y(px(b))) / face_height for a, b in pairs]
        mean_diff = sum(diffs) / len(diffs)
        symmetry_pct = round(max(0.0, min(100.0, (1.0 - mean_diff * 4.5) * 100.0)), 1)
    else:
        symmetry_pct = None

    esr_status = "chuẩn (0.45 - 0.47)"
    if esr is not None:
        if esr < 0.45:
            esr_status = "thấp (< 0.45 — nên áp dụng styling tóc/lông mày theo tài liệu)"
        elif esr > 0.47:
            esr_status = "cao (> 0.47)"

    return {
        "available": True,
        "esr": esr,
        "esr_status": esr_status,
        "symmetry_pct": symmetry_pct,
        "facial_thirds": thirds,
        "canthal_tilt_deg": avg_canthal_tilt,
        "fwhr": fwhr,
        "overlay_points": {
            "left_face": norm(234),
            "right_face": norm(454),
            "left_pupil": left_pupil_n,
            "right_pupil": right_pupil_n,
            "top_forehead": norm(10),
            "glabella": norm(9),
            "subnasale": norm(2),
            "chin": norm(152),
            "left_eye_outer": norm(33),
            "left_eye_inner": norm(133),
            "right_eye_inner": norm(362),
            "right_eye_outer": norm(263),
            "left_jaw": norm(172),
            "right_jaw": norm(397),
            "left_brow": norm(70),
            "right_brow": norm(300),
            "left_mouth": norm(61),
            "right_mouth": norm(291),
        },
    }
