const CATEGORY_LABELS = {
  proportions_symmetry: "Tỉ lệ & Độ đối xứng",
  jaw_lower_third: "Hàm & 1/3 mặt dưới",
  eyes: "Vùng mắt",
  skin_bloat: "Làn da & Độ gọn (Bloat)",
  nose_lips: "Mũi & Môi",
  posture_harmony: "Tư thế & Hài hòa tổng thể",
};

const PHASE_LABELS = {
  "7d": "7 ngày đầu",
  "30d": "30–90 ngày",
  long: "Dài hạn",
};

let frontFileObj = null;
let sideFileObj = null;
let latestLandmarks = null;
let latestResult = null;
let showOverlay = true;

let cameraStream = null;
let cameraTarget = "front";
let cameraFacingMode = "user";
let cameraMirror = true;
let lightTimer = null;

let videoLibraryCache = [];
let activeVideoGroup = "Tất cả";
let currentSession = null;

// ==================== AUTH & SESSION MANAGEMENT ====================
function updateSessionHeader(sess) {
  currentSession = sess;
  const badge = document.getElementById("sessionBadge");
  const quotaBadge = document.getElementById("quotaBadge");
  const adminTabBtn = document.getElementById("adminTabBtn");

  if (!sess || !sess.authenticated) return;

  if (sess.role === "admin") {
    badge.textContent = "Quyền: Admin";
    badge.className = "pill";
    quotaBadge.style.display = "none";
    if (adminTabBtn) adminTabBtn.style.display = "inline-flex";
  } else {
    badge.textContent = `Khách: ${sess.label || sess.code}`;
    badge.className = "pill";
    const rem = Number(sess.remaining_scans ?? 0);
    const maxS = Number(sess.max_scans ?? 0);
    quotaBadge.textContent = `Còn ${rem}/${maxS} lượt chấm`;
    quotaBadge.className = rem > 0 ? "pill ok" : "pill warn";
    quotaBadge.style.display = "inline-block";
    if (adminTabBtn) adminTabBtn.style.display = "none";
  }
}

function showAuthenticatedApp(sess) {
  document.getElementById("authGate").style.display = "none";
  document.getElementById("mainApp").style.display = "block";
  updateSessionHeader(sess);
}

function showAuthGate() {
  currentSession = null;
  document.getElementById("mainApp").style.display = "none";
  document.getElementById("authGate").style.display = "flex";
}

async function checkAuthSession() {
  try {
    const res = await fetch("/api/auth/me");
    const data = await parseApiResponse(res, "Không kiểm tra được phiên đăng nhập");
    if (data && data.authenticated) {
      showAuthenticatedApp(data);
    } else {
      showAuthGate();
    }
  } catch {
    showAuthGate();
  }
}

function getOrCreateDeviceId() {
  const KEY = "mog_device_id";
  try {
    let id = localStorage.getItem(KEY);
    if (!id || id.length < 16) {
      const arr = new Uint8Array(24);
      crypto.getRandomValues(arr);
      id = Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("accessKeyInput");
  const btn = document.getElementById("loginBtn");
  const errBox = document.getElementById("loginError");
  errBox.style.display = "none";
  btn.disabled = true;
  btn.textContent = "Đang xác thực...";
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        access_key: input.value.trim(),
        device_id: getOrCreateDeviceId(),
      }),
    });
    const data = await parseApiResponse(res, "Đăng nhập thất bại");
    input.value = "";
    showAuthenticatedApp(data);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.style.display = "block";
  } finally {
    btn.disabled = false;
    btn.textContent = "Đăng nhập";
  }
});

document.getElementById("logoutBtn")?.addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  videoLibraryCache = [];
  latestResult = null;
  document.getElementById("results").style.display = "none";
  showAuthGate();
});

checkAuthSession();

function extractYoutubeId(url) {
  if (!url || typeof url !== "string") return null;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0];
      return id || null;
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
      if (parsed.pathname === "/watch") {
        return parsed.searchParams.get("v") || null;
      }
      const parts = parsed.pathname.split("/").filter(Boolean);
      if ((parts[0] === "embed" || parts[0] === "shorts") && parts[1]) {
        return parts[1];
      }
    }
  } catch {
    const match = url.match(/(?:youtu\.be\/|v=|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/);
    if (match) return match[1];
  }
  return null;
}

// ==================== GOAL CHIPS MULTI-SELECT ====================
function syncGoalChipsFromInput() {
  const input = document.getElementById("goalInput");
  if (!input) return;
  const selected = input.value
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  document.querySelectorAll("#goalChips .goal-chip").forEach((chip) => {
    const val = (chip.dataset.goal || "").trim().toLowerCase();
    chip.classList.toggle("active", selected.includes(val));
  });
}

document.querySelectorAll("#goalChips .goal-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const input = document.getElementById("goalInput");
    const goalText = (chip.dataset.goal || "").trim();
    if (!input || !goalText) return;
    const parts = input.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const idx = parts.findIndex((p) => p.toLowerCase() === goalText.toLowerCase());
    if (idx >= 0) {
      parts.splice(idx, 1);
    } else {
      parts.push(goalText);
    }
    input.value = parts.join(", ");
    syncGoalChipsFromInput();
  });
});

document.getElementById("goalInput")?.addEventListener("input", syncGoalChipsFromInput);
syncGoalChipsFromInput();

// ==================== TABS ====================
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    document.getElementById(`tab-${target}`).classList.add("active");
    if (target === "body" && typeof initBodyTabOnOpen === "function") initBodyTabOnOpen();
    if (target === "history") loadHistory();
    if (target === "habits") loadHabits();
    if (target === "videos") loadVideoLibrary();
    if (target === "protocols") loadProtocols();
    if (target === "admin") {
      loadAdminCodes();
      loadAdminScans();
    }
  });
});

// ==================== IMAGE COMPRESSION & SAFE API PARSE ====================
async function compressImageFile(file, maxSide = 1024, quality = 0.85) {
  try {
    const imgUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = imgUrl;
    });
    URL.revokeObjectURL(imgUrl);

    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (!width || !height) return file;

    const longest = Math.max(width, height);
    if (longest > maxSide) {
      const scale = maxSide / longest;
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (!blob) return file;

    const baseName = (file.name || "photo").replace(/\.[^.]+$/, "");
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

async function parseApiResponse(res, fallbackMsg = "Yêu cầu thất bại.") {
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `${fallbackMsg} (HTTP ${res.status})`);
    }
    return data;
  }

  // Server returned non-JSON (e.g. Render 502/503/504 HTML error page)
  await res.text().catch(() => "");
  if (res.status === 502 || res.status === 503) {
    throw new Error(
      `Lỗi máy chủ (HTTP ${res.status}): Server đang khởi động lại hoặc quá tải tạm thời. Vui lòng thử lại sau 10–15 giây.`
    );
  }
  if (res.status === 504) {
    throw new Error(
      `Lỗi máy chủ (HTTP 504): Quá thời gian xử lý (Timeout). Hãy thử lại hoặc dùng ảnh nhẹ hơn.`
    );
  }
  throw new Error(
    `${fallbackMsg} (HTTP ${res.status} — máy chủ trả về dữ liệu không phải JSON).`
  );
}

// ==================== FILE INPUT & LIVE MEDIAPIPE MEASURE ====================
document.getElementById("frontInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) setFrontFile(file);
});

document.getElementById("sideInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) setSideFile(file);
});

document.getElementById("toggleOverlayBtn").addEventListener("click", () => {
  showOverlay = !showOverlay;
  drawLandmarkOverlay();
});

async function setFrontFile(file) {
  const compressed = await compressImageFile(file, 1024, 0.85);
  frontFileObj = compressed;
  const img = document.getElementById("frontPreview");
  const wrap = document.getElementById("frontPreviewWrap");
  img.onload = () => {
    wrap.style.display = "flex";
    measureFrontLandmarks(compressed);
  };
  img.src = URL.createObjectURL(compressed);
}

async function setSideFile(file) {
  const compressed = await compressImageFile(file, 1024, 0.85);
  sideFileObj = compressed;
  const img = document.getElementById("sidePreview");
  const wrap = document.getElementById("sidePreviewWrap");
  img.onload = () => {
    wrap.style.display = "flex";
  };
  img.src = URL.createObjectURL(compressed);
}

async function measureFrontLandmarks(file) {
  const pillsEl = document.getElementById("liveMetricsPills");
  pillsEl.innerHTML = `<span class="pill">Đang đo 478 điểm mốc...</span>`;
  const fd = new FormData();
  fd.append("front_image", file);
  try {
    const res = await fetch("/api/measure", { method: "POST", body: fd });
    const data = await parseApiResponse(res, "Không thể đo 478 điểm mốc");
    latestLandmarks = data;
    renderMetricsPills(data, pillsEl);
    if (data.available) {
      document.getElementById("toggleOverlayBtn").style.display = "inline-block";
      drawLandmarkOverlay();
    }
  } catch (err) {
    pillsEl.innerHTML = `<span class="pill warn">${err.message}</span>`;
  }
}

function renderMetricsPills(data, container) {
  if (!data || !data.available) {
    container.innerHTML = data?.reason
      ? `<span class="pill warn">${data.reason}</span>`
      : "";
    return;
  }
  const esrClass = data.esr >= 0.45 && data.esr <= 0.47 ? "ok" : "warn";
  const symClass = data.symmetry_pct >= 90 ? "ok" : "warn";
  const parts = [];
  if (data.esr != null) parts.push(`<span class="pill ${esrClass}">ESR: ${data.esr} (chuẩn 0.45–0.47)</span>`);
  if (data.symmetry_pct != null) parts.push(`<span class="pill ${symClass}">Đối xứng: ${data.symmetry_pct}%</span>`);
  if (data.canthal_tilt_deg != null) parts.push(`<span class="pill">Canthal Tilt: ${data.canthal_tilt_deg > 0 ? "+" : ""}${data.canthal_tilt_deg}°</span>`);
  if (data.fwhr != null) parts.push(`<span class="pill">fWHR: ${data.fwhr}</span>`);
  if (data.facial_thirds) {
    const t = data.facial_thirds;
    parts.push(`<span class="pill">3 tầng mặt: ${t.upper_pct}% / ${t.mid_pct}% / ${t.lower_pct}%</span>`);
  }
  container.innerHTML = parts.join("");
}

function drawLandmarkOverlay() {
  const img = document.getElementById("frontPreview");
  const canvas = document.getElementById("frontOverlay");
  const rect = img.getBoundingClientRect();
  const wrapRect = document.getElementById("frontPreviewWrap").getBoundingClientRect();
  canvas.width = rect.width;
  canvas.height = rect.height;
  canvas.style.left = `${rect.left - wrapRect.left}px`;
  canvas.style.top = `${rect.top - wrapRect.top}px`;

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!showOverlay || !latestLandmarks || !latestLandmarks.available || !latestLandmarks.overlay_points) return;

  const pts = latestLandmarks.overlay_points;
  const toXY = (p) => [p.x * canvas.width, p.y * canvas.height];

  const drawLine = (a, b, color, dash = []) => {
    const [x1, y1] = toXY(a);
    const [x2, y2] = toXY(b);
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  };

  // Trục đối xứng dọc (trán -> cằm)
  drawLine(pts.top_forehead, pts.chin, "#3b82f6", [4, 4]);
  // Bề rộng mặt (bizygomatic) & khoảng cách đồng tử (IPD)
  drawLine(pts.left_face, pts.right_face, "#f59e0b", [5, 3]);
  drawLine(pts.left_pupil, pts.right_pupil, "#22d3ee");
  // Trục nghiêng 2 mắt
  drawLine(pts.left_eye_outer, pts.left_eye_inner, "#22c55e");
  drawLine(pts.right_eye_inner, pts.right_eye_outer, "#22c55e");
  // Đường hàm dưới
  drawLine(pts.left_jaw, pts.chin, "#a855f7");
  drawLine(pts.right_jaw, pts.chin, "#a855f7");

  // Chấm các điểm mốc chính
  Object.values(pts).forEach((p) => {
    const [x, y] = toXY(p);
    ctx.beginPath();
    ctx.fillStyle = "#22d3ee";
    ctx.arc(x, y, 2.8, 0, Math.PI * 2);
    ctx.fill();
  });
}
window.addEventListener("resize", drawLandmarkOverlay);

// ==================== LIVE CAMERA + 90° GUIDE + BACKLIGHT CHECK ====================
function updateCameraControlsUI() {
  const switchBtn = document.getElementById("switchCameraBtn");
  if (switchBtn) {
    switchBtn.textContent =
      cameraFacingMode === "user"
        ? "Đổi Camera (Trước → Sau)"
        : "Đổi Camera (Sau → Trước)";
  }
  const flipBtn = document.getElementById("flipCameraBtn");
  if (flipBtn) {
    flipBtn.textContent = cameraMirror ? "Lật cam (Gương)" : "Lật cam (Thường)";
  }
  const video = document.getElementById("cameraVideo");
  if (video) {
    video.style.transform = cameraMirror ? "scaleX(-1)" : "none";
  }
}

function toggleCameraMirror() {
  cameraMirror = !cameraMirror;
  updateCameraControlsUI();
}

async function startCameraStream() {
  if (lightTimer) {
    clearInterval(lightTimer);
    lightTimer = null;
  }
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }

  const statusEl = document.getElementById("lightStatus");
  statusEl.style.color = "var(--text)";
  statusEl.textContent = "Đang khởi động camera...";
  updateCameraControlsUI();

  try {
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: cameraFacingMode },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
    } catch {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }
    const video = document.getElementById("cameraVideo");
    video.srcObject = cameraStream;
    updateCameraControlsUI();
    startLightMonitor(video);
  } catch (err) {
    statusEl.style.color = "#fca5a5";
    statusEl.textContent = "Không mở được camera: " + err.message;
  }
}

async function openCamera(target) {
  cameraTarget = target;
  cameraFacingMode = "user";
  cameraMirror = true;
  document.getElementById("cameraTitle").textContent =
    target === "front" ? "Chụp ảnh thẳng (căn trong khung oval)" : "Chụp ảnh góc nghiêng 90°";
  document.getElementById("guideFront").style.display = target === "front" ? "block" : "none";
  document.getElementById("guideSide").style.display = target === "side" ? "block" : "none";

  const modal = document.getElementById("cameraModal");
  modal.classList.add("open");

  await startCameraStream();
}

async function switchCamera() {
  cameraFacingMode = cameraFacingMode === "user" ? "environment" : "user";
  cameraMirror = cameraFacingMode === "user";
  await startCameraStream();
}

function closeCamera() {
  if (lightTimer) clearInterval(lightTimer);
  lightTimer = null;
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  document.getElementById("cameraModal").classList.remove("open");
}

function startLightMonitor(video) {
  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = 64;
  sampleCanvas.height = 48;
  const sctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
  const statusEl = document.getElementById("lightStatus");

  lightTimer = setInterval(() => {
    if (!video.videoWidth) return;
    sctx.drawImage(video, 0, 0, 64, 48);
    const data = sctx.getImageData(0, 0, 64, 48).data;
    let centerSum = 0, centerCount = 0;
    let borderSum = 0, borderCount = 0;
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 64; x++) {
        const idx = (y * 64 + x) * 4;
        const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        if (x >= 20 && x <= 44 && y >= 10 && y <= 38) {
          centerSum += lum;
          centerCount++;
        } else {
          borderSum += lum;
          borderCount++;
        }
      }
    }
    const faceLum = centerSum / centerCount;
    const bgLum = borderSum / borderCount;

    if (bgLum - faceLum > 55) {
      statusEl.style.color = "#fde68a";
      statusEl.textContent = "Cảnh báo ngược sáng: phông nền phía sau quá sáng, hãy xoay mặt hướng về nguồn sáng.";
    } else if (faceLum < 65) {
      statusEl.style.color = "#fca5a5";
      statusEl.textContent = "Ánh sáng hơi tối: hãy bật thêm đèn hoặc quay ra chỗ sáng hơn.";
    } else if (faceLum > 215) {
      statusEl.style.color = "#fde68a";
      statusEl.textContent = "Hơi chói sáng: giảm nguồn sáng gắt chiếu trực tiếp vào mặt.";
    } else {
      statusEl.style.color = "#86efac";
      statusEl.textContent = "Ánh sáng tốt! Giữ yên đầu đúng khung rồi bấm chụp.";
    }
  }, 500);
}

function capturePhoto() {
  const video = document.getElementById("cameraVideo");
  if (!video.videoWidth) return;
  const c = document.createElement("canvas");
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  const ctx = c.getContext("2d");
  // Front camera default: preview is mirrored (like a mirror), captured photo stays true orientation.
  // If user toggles "Lật cam", flip captured image to match their chosen orientation.
  const shouldFlipCapture = cameraFacingMode === "user" ? !cameraMirror : cameraMirror;
  if (shouldFlipCapture) {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0);
  c.toBlob((blob) => {
    const file = new File([blob], `camera_${cameraTarget}_${Date.now()}.jpg`, { type: "image/jpeg" });
    if (cameraTarget === "front") setFrontFile(file);
    else setSideFile(file);
    closeCamera();
  }, "image/jpeg", 0.92);
}

// ==================== ANALYZE SUBMIT ====================
document.getElementById("analyzeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errBox = document.getElementById("errorBox");
  const btn = document.getElementById("submitBtn");
  errBox.style.display = "none";

  if (!frontFileObj) {
    errBox.textContent = "Vui lòng tải ảnh chụp thẳng hoặc chụp bằng camera.";
    errBox.style.display = "block";
    return;
  }

  const formData = new FormData();
  formData.append("front_image", frontFileObj);
  if (sideFileObj) formData.append("side_image", sideFileObj);
  formData.append("age", document.getElementById("ageInput").value);
  formData.append("gender", document.getElementById("genderInput").value);
  formData.append("goal", document.getElementById("goalInput").value);

  btn.disabled = true;
  btn.textContent = "Đang đo hình học & phân tích bằng Gemini...";

  try {
    const res = await fetch("/api/analyze", { method: "POST", body: formData });
    const data = await parseApiResponse(res, "Không thể phân tích ảnh");
    if (data.quota && currentSession && currentSession.role === "guest") {
      currentSession.used_scans = data.quota.used_scans;
      currentSession.max_scans = data.quota.max_scans;
      currentSession.remaining_scans = data.quota.remaining_scans;
      updateSessionHeader(currentSession);
    }
    renderResults(data);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.style.display = "block";
  } finally {
    btn.disabled = false;
    btn.textContent = "Phân tích & Chấm điểm bằng Gemini";
  }
});

function renderResults(data) {
  latestResult = data;
  document.getElementById("results").style.display = "block";

  const isGradable = data.photo_gradable !== false;
  const overall = Number(data.overall_score || 0);
  const potential = Number(data.potential_score || overall);
  const delta = Math.max(0, potential - overall);

  const photoNoteEl = document.getElementById("photoNote");
  if (!isGradable) {
    document.getElementById("overallScore").textContent = "N/A";
    document.getElementById("potentialScore").textContent = "N/A";
    document.getElementById("potentialDelta").textContent = "CẦN CHỤP LẠI";
    document.getElementById("potentialNote").textContent =
      "Ảnh chưa đủ điều kiện chấm chính xác (lệch góc, thiếu sáng hoặc mờ). Hãy chụp lại ảnh thẳng rõ nét, đủ sáng rồi thử lại.";
    document.getElementById("potentialNote").style.color = "#fca5a5";
    photoNoteEl.style.color = "#fde68a";
    photoNoteEl.textContent = data.photo_quality_note || "";
  } else {
    document.getElementById("overallScore").textContent = overall.toFixed(1);
    document.getElementById("potentialScore").textContent = potential.toFixed(1);
    document.getElementById("potentialDelta").textContent = `+${delta.toFixed(1)} TIỀM NĂNG`;
    document.getElementById("potentialNote").style.color = "#86efac";
    document.getElementById("potentialNote").textContent = data.potential_explanation || "";
    photoNoteEl.style.color = "var(--muted)";
    photoNoteEl.textContent = data.photo_quality_note || "";
  }

  renderMetricsPills(data.landmarks_metrics, document.getElementById("resultMetricsPills"));

  const catGrid = document.getElementById("categoryGrid");
  catGrid.innerHTML = "";
  for (const [key, val] of Object.entries(data.category_scores || {})) {
    const score = Number(val.score || 0);
    const pct = Math.max(0, Math.min(100, score * 10));
    const div = document.createElement("div");
    div.className = "cat-item";
    div.innerHTML = `
      <div class="cat-head">
        <span>${CATEGORY_LABELS[key] || key}</span>
        <span>${score.toFixed(1)} / 10</span>
      </div>
      <div class="bar-bg"><div class="bar-fill" style="width:${pct}%"></div></div>
      <p class="cat-desc">${val.summary || ""}</p>
    `;
    catGrid.appendChild(div);
  }

  renderRecommendedGoals(data);

  const casesList = document.getElementById("casesList");
  casesList.innerHTML = "";
  (data.detected_cases || []).forEach((c) => {
    const sev = (c.severity || "medium").toLowerCase();
    const card = document.createElement("div");
    card.className = "case-card";
    const stepsHtml = (c.advice_steps || []).map((s) => `<li>${s}</li>`).join("");
    const warnHtml = c.warnings && c.warnings.length
      ? `<div class="warn-box"><strong>Lưu ý:</strong> ${c.warnings.join(" • ")}</div>`
      : "";
    const srcHtml = c.source_docs && c.source_docs.length
      ? `<div class="sources">Nguồn tài liệu: ${c.source_docs.join(", ")}</div>`
      : "";
    card.innerHTML = `
      <div>
        <strong>${c.condition_name || c.case_id}</strong>
        <span class="badge sev-${sev}">${sev}</span>
      </div>
      <div style="font-size:0.88rem;color:var(--muted);margin-top:4px">${c.evidence || ""}</div>
      <ul>${stepsHtml}</ul>
      ${warnHtml}
      ${srcHtml}
    `;

    const videos = Array.isArray(c.videos) ? c.videos.filter((v) => v && v.url) : [];
    if (videos.length) {
      const videoSection = document.createElement("div");
      videoSection.className = "case-videos no-print";

      const titleEl = document.createElement("div");
      titleEl.className = "case-videos-title";
      titleEl.textContent = "Video hướng dẫn bài tập";
      videoSection.appendChild(titleEl);

      const btnList = document.createElement("div");
      btnList.className = "video-btn-list";

      const playerSlot = document.createElement("div");
      playerSlot.className = "video-player-slot";

      let activeUrl = null;

      videos.forEach((v) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-sec video-btn";
        btn.textContent = `▶ ${v.title || "Xem video hướng dẫn"}`;

        btn.addEventListener("click", () => {
          const isSame = activeUrl === v.url;
          btnList.querySelectorAll(".video-btn").forEach((b) => b.classList.remove("active"));
          if (isSame) {
            activeUrl = null;
            playerSlot.innerHTML = "";
            return;
          }
          activeUrl = v.url;
          btn.classList.add("active");
          const vid = extractYoutubeId(v.url);
          if (vid) {
            playerSlot.innerHTML = `
              <div class="video-player-wrap">
                <div class="video-iframe-box">
                  <iframe
                    src="https://www.youtube.com/embed/${vid}?rel=0"
                    title="${(v.title || "Video hướng dẫn").replace(/"/g, "&quot;")}"
                    frameborder="0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowfullscreen
                    loading="lazy"
                  ></iframe>
                </div>
                <div class="video-meta-bar">
                  <span class="video-now-playing">${v.title || ""}</span>
                  <a class="video-ext-link" href="${v.url}" target="_blank" rel="noopener noreferrer">Mở trên YouTube ↗</a>
                </div>
              </div>
            `;
          } else {
            playerSlot.innerHTML = `
              <div class="video-player-wrap">
                <a class="video-ext-link" href="${v.url}" target="_blank" rel="noopener noreferrer">Mở trên YouTube ↗</a>
              </div>
            `;
          }
        });

        btnList.appendChild(btn);
      });

      videoSection.appendChild(btnList);
      videoSection.appendChild(playerSlot);
      card.appendChild(videoSection);
    }

    casesList.appendChild(card);
  });

  const plan = data.priority_action_plan || {};
  const cols = [
    ["7 ngày đầu (Làm ngay)", plan.quick_wins_7_days || []],
    ["30 – 90 ngày (Routine)", plan.medium_term_30_90_days || []],
    ["Dài hạn (Thói quen)", plan.long_term_habits || []],
  ];
  document.getElementById("actionPlan").innerHTML = cols
    .map(
      ([title, items]) => `
      <div class="plan-col">
        <h3>${title}</h3>
        <ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>
      </div>`
    )
    .join("");

  if (typeof loadScanChat === "function") loadScanChat(data.scan_id);
  document.getElementById("results").scrollIntoView({ behavior: "smooth" });
}

function buildFallbackRecommendedGoals(data) {
  const goals = [];
  const lm = data.landmarks_metrics;

  if (lm && lm.available) {
    if (lm.esr != null && lm.esr < 0.45) {
      goals.push({
        title: "Tối ưu hiệu ứng thị giác cho tỉ lệ mắt (ESR thấp)",
        priority: "high",
        reason: `MediaPipe đo ESR = ${lm.esr} (chuẩn 0.45–0.47).`,
        concrete_action: "Tạo kiểu tóc dài rẽ ngôi giữa giúp trán gọn hơn và làm dày/rộng dáng lông mày.",
        source_doc: "tỉ lệ mặt quan trọng",
      });
    }
    if (lm.symmetry_pct != null && lm.symmetry_pct < 90) {
      goals.push({
        title: "Cải thiện độ đối xứng khuôn mặt & trục cổ",
        priority: "high",
        reason: `Độ đối xứng đo được ${lm.symmetry_pct}% (< 90%).`,
        concrete_action: "Tập Chin Tucks 12–15 lần x 2–3 hiệp/ngày và ưu tiên nằm ngửa khi ngủ, không tì tay vào hàm.",
        source_doc: "Lệch mặt",
      });
    }
  }

  const sortedCats = Object.entries(data.category_scores || {})
    .sort((a, b) => Number(a[1]?.score || 10) - Number(b[1]?.score || 10));

  for (const [key, val] of sortedCats) {
    if (goals.length >= 5) break;
    const score = Number(val?.score || 0);
    const matchedCase = (data.detected_cases || []).find((c) =>
      (c.advice_steps || []).length > 0 &&
      ((key === "jaw_lower_third" && (c.case_id || "").startsWith("jaw_")) ||
        (key === "eyes" && (c.case_id || "").startsWith("eye_")) ||
        (key === "skin_bloat" && (c.case_id || "").startsWith("skin_")) ||
        (key === "nose_lips" && ((c.case_id || "").startsWith("nose_") || (c.case_id || "").startsWith("lips_"))) ||
        (key === "posture_harmony" && (c.case_id || "").startsWith("posture_")) ||
        (key === "proportions_symmetry" && ((c.case_id || "").startsWith("face_") || (c.case_id || "").startsWith("ratio_"))))
    );
    goals.push({
      title: `Ưu tiên cải thiện: ${CATEGORY_LABELS[key] || key}`,
      priority: score < 6.5 ? "high" : "medium",
      reason: `Hạng mục đạt ${score.toFixed(1)}/10 — ${val?.summary || "nằm trong nhóm điểm cần ưu tiên."}`,
      concrete_action:
        matchedCase?.advice_steps?.[0] ||
        (data.priority_action_plan?.quick_wins_7_days?.[0] || "Áp dụng đều routine 7 ngày đầu trong lộ trình bên dưới."),
      source_doc: matchedCase?.source_docs?.[0] || "Cơ sở tri thức MOG AI",
    });
  }

  return goals.slice(0, 5);
}

function renderRecommendedGoals(data) {
  const container = document.getElementById("recommendedGoalsList");
  if (!container) return;
  const raw = Array.isArray(data.recommended_goals) && data.recommended_goals.length
    ? data.recommended_goals.slice(0, 5)
    : buildFallbackRecommendedGoals(data);

  if (!raw.length) {
    container.innerHTML = `<p style="color:var(--muted);margin:0">Chưa có đề xuất mục tiêu.</p>`;
    return;
  }

  container.innerHTML = "";
  raw.forEach((g) => {
    const prio = (g.priority || "medium").toLowerCase() === "high" ? "high" : "medium";
    const card = document.createElement("div");
    card.className = `rec-goal-card prio-${prio}`;
    const actionText = g.concrete_action || "";
    card.innerHTML = `
      <div class="rec-goal-head">
        <span class="rec-goal-title">${g.title || "Mục tiêu ưu tiên"}</span>
        <span class="badge ${prio === "high" ? "sev-high" : "sev-medium"}">${prio === "high" ? "Ưu tiên cao" : "Nên làm"}</span>
      </div>
      <p class="rec-goal-reason">${g.reason || ""}</p>
      <div class="rec-goal-action"><strong>Hành động cụ thể:</strong> ${actionText}</div>
      <div class="rec-goal-footer">
        <span class="sources" style="margin:0">${g.source_doc ? `Nguồn: ${g.source_doc}` : ""}</span>
        <button type="button" class="btn-sec no-print" style="padding:6px 10px;font-size:0.78rem">+ Vào Checklist</button>
      </div>
    `;
    const addBtn = card.querySelector("button");
    addBtn.addEventListener("click", async () => {
      const habitTitle = actionText || g.title;
      if (!habitTitle) return;
      addBtn.disabled = true;
      await fetch("/api/habits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: habitTitle, phase: "7d" }),
      });
      addBtn.textContent = "Đã thêm ✓";
    });
    container.appendChild(card);
  });
}

// ==================== SYNC HABITS & EXPORTS ====================
document.getElementById("syncHabitsBtn").addEventListener("click", async () => {
  if (!latestResult || !latestResult.scan_id) return;
  const res = await fetch(`/api/habits/from-scan/${latestResult.scan_id}`, { method: "POST" });
  const data = await res.json();
  alert(`Đã thêm ${data.added || 0} mục từ lộ trình vào Checklist hằng ngày!`);
});

document.getElementById("exportPdfBtn").addEventListener("click", () => {
  window.print();
});

document.getElementById("exportPngBtn").addEventListener("click", () => {
  if (!latestResult) return;
  const c = document.createElement("canvas");
  c.width = 1080;
  c.height = 1350;
  const ctx = c.getContext("2d");

  // Background
  ctx.fillStyle = "#0b0f17";
  ctx.fillRect(0, 0, c.width, c.height);

  // Header
  ctx.fillStyle = "#38bdf8";
  ctx.font = "bold 42px system-ui, sans-serif";
  ctx.fillText("MOG AI — BÁO CÁO PHÂN TÍCH KHUÔN MẶT", 60, 90);
  ctx.fillStyle = "#93a4be";
  ctx.font = "24px system-ui, sans-serif";
  const dateStr = (latestResult.created_at || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
  ctx.fillText(`Ngày chấm: ${dateStr}  •  Model: ${latestResult.used_model || "Gemini"}`, 60, 132);

  // Score cards
  const drawScoreBox = (x, title, val, color) => {
    ctx.fillStyle = "#131a26";
    ctx.fillRect(x, 170, 460, 180);
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.strokeRect(x, 170, 460, 180);
    ctx.fillStyle = "#93a4be";
    ctx.font = "bold 22px system-ui, sans-serif";
    ctx.fillText(title, x + 30, 215);
    ctx.fillStyle = color;
    ctx.font = "bold 76px system-ui, sans-serif";
    ctx.fillText(`${Number(val || 0).toFixed(1)} / 10`, x + 30, 310);
  };
  drawScoreBox(60, "ĐIỂM HIỆN TẠI", latestResult.overall_score, "#22d3ee");
  drawScoreBox(560, "ĐIỂM TIỀM NĂNG", latestResult.potential_score, "#22c55e");

  // 6 categories
  ctx.fillStyle = "#e6edf7";
  ctx.font = "bold 28px system-ui, sans-serif";
  ctx.fillText("ĐIỂM CHI TIẾT 6 HẠNG MỤC", 60, 415);

  let y = 460;
  for (const [key, val] of Object.entries(latestResult.category_scores || {})) {
    const score = Number(val.score || 0);
    ctx.fillStyle = "#e6edf7";
    ctx.font = "24px system-ui, sans-serif";
    ctx.fillText(CATEGORY_LABELS[key] || key, 60, y);
    ctx.fillStyle = "#38bdf8";
    ctx.font = "bold 24px system-ui, sans-serif";
    ctx.fillText(`${score.toFixed(1)} / 10`, 920, y);

    ctx.fillStyle = "#1a2333";
    ctx.fillRect(60, y + 14, 960, 16);
    ctx.fillStyle = "#3b82f6";
    ctx.fillRect(60, y + 14, Math.max(0, Math.min(10, score)) * 96, 16);
    y += 72;
  }

  // MediaPipe metrics if available
  const lm = latestResult.landmarks_metrics;
  if (lm && lm.available) {
    ctx.fillStyle = "#93a4be";
    ctx.font = "22px system-ui, sans-serif";
    ctx.fillText(
      `MediaPipe 478 điểm: ESR ${lm.esr ?? "-"}  |  Đối xứng ${lm.symmetry_pct ?? "-"}%  |  Canthal Tilt ${lm.canthal_tilt_deg ?? "-"}°  |  fWHR ${lm.fwhr ?? "-"}`,
      60,
      y + 30
    );
    y += 70;
  }

  // Top 7-day priorities
  ctx.fillStyle = "#22c55e";
  ctx.font = "bold 28px system-ui, sans-serif";
  ctx.fillText("ƯU TIÊN HÀNH ĐỘNG 7 NGÀY ĐẦU", 60, y + 35);
  ctx.fillStyle = "#e6edf7";
  ctx.font = "22px system-ui, sans-serif";
  const wins = (latestResult.priority_action_plan?.quick_wins_7_days || []).slice(0, 5);
  wins.forEach((item, i) => {
    const text = `• ${item}`.slice(0, 82);
    ctx.fillText(text, 60, y + 80 + i * 42);
  });

  const link = document.createElement("a");
  link.download = `mog-report-${dateStr}.png`;
  link.href = c.toDataURL("image/png");
  link.click();
});

// ==================== HISTORY & BEFORE/AFTER COMPARE ====================
async function loadHistory() {
  const res = await fetch("/api/history");
  const items = await res.json();

  renderProgressChart(items);

  const selA = document.getElementById("compareA");
  const selB = document.getElementById("compareB");
  const optionsHtml = items
    .map(
      (it) =>
        `<option value="${it.id}">${it.created_at.replace("T", " ")} — ${Number(it.overall_score).toFixed(1)}/10</option>`
    )
    .join("");
  selA.innerHTML = optionsHtml;
  selB.innerHTML = optionsHtml;
  if (items.length >= 2) {
    selA.value = items[items.length - 1].id; // Cũ hơn
    selB.value = items[0].id; // Mới nhất
  }

  const listEl = document.getElementById("historyList");
  if (!items.length) {
    listEl.innerHTML = `<p style="color:var(--muted)">Chưa có lần chấm nào được lưu.</p>`;
    return;
  }
  listEl.innerHTML = items
    .map(
      (it) => `
      <div class="history-row">
        <div style="display:flex;align-items:center;gap:12px">
          ${it.front_image_url ? `<img class="history-thumb" src="${it.front_image_url}" alt="thumb" />` : ""}
          <div>
            <strong>${Number(it.overall_score).toFixed(1)} / 10</strong>
            <span style="color:#86efac;font-size:0.86rem;margin-left:8px">Tiềm năng: ${Number(it.potential_score).toFixed(1)}</span>
            <div style="font-size:0.82rem;color:var(--muted)">${it.created_at.replace("T", " ")} • Tuổi ${it.age}</div>
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn-sec" onclick="viewSavedScan('${it.id}')">Xem chi tiết</button>
          <button class="btn-sec btn-danger" onclick="deleteScan('${it.id}')">Xóa</button>
        </div>
      </div>`
    )
    .join("");
}

function renderProgressChart(items) {
  const wrap = document.getElementById("progressChartWrap");
  if (items.length < 2) {
    wrap.innerHTML = `<p style="color:var(--muted);margin:0">Cần ít nhất 2 lần chấm để vẽ biểu đồ tiến trình theo thời gian.</p>`;
    return;
  }
  const ordered = [...items].reverse();
  const W = 720, H = 220, pad = 36;
  const stepX = (W - pad * 2) / Math.max(1, ordered.length - 1);
  const toY = (s) => H - pad - (Math.max(0, Math.min(10, Number(s))) / 10) * (H - pad * 2);

  const ptsOverall = ordered.map((d, i) => `${pad + i * stepX},${toY(d.overall_score)}`).join(" ");
  const ptsPotential = ordered.map((d, i) => `${pad + i * stepX},${toY(d.potential_score)}`).join(" ");

  const circles = ordered
    .map((d, i) => {
      const x = pad + i * stepX;
      const y = toY(d.overall_score);
      const label = d.created_at.slice(5, 10);
      return `
        <circle cx="${x}" cy="${y}" r="4.5" fill="#22d3ee" />
        <text x="${x}" y="${y - 10}" fill="#e6edf7" font-size="11" text-anchor="middle">${Number(d.overall_score).toFixed(1)}</text>
        <text x="${x}" y="${H - 10}" fill="#93a4be" font-size="10" text-anchor="middle">${label}</text>
      `;
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:780px;height:auto;background:#101724;border-radius:10px;border:1px solid #263248">
      <polyline fill="none" stroke="#22c55e" stroke-width="2" stroke-dasharray="5 4" points="${ptsPotential}" />
      <polyline fill="none" stroke="#22d3ee" stroke-width="3" points="${ptsOverall}" />
      ${circles}
    </svg>
    <div style="font-size:0.8rem;color:var(--muted);margin-top:6px">Đường liền xanh dương: Điểm hiện tại • Đường đứt xanh lá: Điểm tiềm năng</div>
  `;
}

async function viewSavedScan(id) {
  const res = await fetch(`/api/history/${id}`);
  const data = await res.json();
  document.querySelector('[data-tab="analyze"]').click();
  renderResults(data);
}

async function deleteScan(id) {
  if (!confirm("Xóa bản ghi lịch sử này?")) return;
  await fetch(`/api/history/${id}`, { method: "DELETE" });
  loadHistory();
}

document.getElementById("runCompareBtn").addEventListener("click", async () => {
  const idA = document.getElementById("compareA").value;
  const idB = document.getElementById("compareB").value;
  if (!idA || !idB) return;

  const [a, b] = await Promise.all([
    fetch(`/api/history/${idA}`).then((r) => r.json()),
    fetch(`/api/history/${idB}`).then((r) => r.json()),
  ]);

  const diff = Number(b.overall_score) - Number(a.overall_score);
  const diffCls = diff >= 0 ? "delta-pos" : "delta-neg";
  const diffStr = `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}`;

  const catRows = Object.keys(CATEGORY_LABELS)
    .map((k) => {
      const sa = Number(a.category_scores?.[k]?.score || 0);
      const sb = Number(b.category_scores?.[k]?.score || 0);
      const d = sb - sa;
      return `
        <div class="history-row" style="margin-bottom:6px;padding:8px 12px">
          <span>${CATEGORY_LABELS[k]}</span>
          <span>${sa.toFixed(1)} → <strong>${sb.toFixed(1)}</strong> <span class="${d >= 0 ? "delta-pos" : "delta-neg"}">(${d >= 0 ? "+" : ""}${d.toFixed(1)})</span></span>
        </div>`;
    })
    .join("");

  document.getElementById("compareResult").innerHTML = `
    <div class="compare-box">
      <div class="compare-col">
        <div style="font-weight:700;margin-bottom:6px">Trước (${a.created_at.slice(0, 10)}) — ${Number(a.overall_score).toFixed(1)}/10</div>
        ${a.front_image_url ? `<img src="${a.front_image_url}" alt="Trước" />` : `<div style="padding:18px;border-radius:10px;background:#0a0e16;border:1px solid var(--border);color:var(--muted);font-size:0.84rem;text-align:center">Ảnh không được lưu trên máy chủ để bảo mật</div>`}
      </div>
      <div class="compare-col">
        <div style="font-weight:700;margin-bottom:6px">Sau (${b.created_at.slice(0, 10)}) — ${Number(b.overall_score).toFixed(1)}/10 <span class="${diffCls}">(${diffStr})</span></div>
        ${b.front_image_url ? `<img src="${b.front_image_url}" alt="Sau" />` : `<div style="padding:18px;border-radius:10px;background:#0a0e16;border:1px solid var(--border);color:var(--muted);font-size:0.84rem;text-align:center">Ảnh không được lưu trên máy chủ để bảo mật</div>`}
      </div>
    </div>
    <div style="margin-top:14px">${catRows}</div>
  `;
});

// ==================== DAILY HABITS CHECKLIST ====================
async function loadHabits() {
  const res = await fetch("/api/habits");
  const data = await res.json();
  document.getElementById("habitDateLabel").textContent = `Ngày hôm nay: ${data.date}`;

  const habits = data.habits || [];
  const doneCount = habits.filter((h) => h.completed_today).length;
  const pct = habits.length ? Math.round((doneCount / habits.length) * 100) : 0;
  document.getElementById("habitProgressText").textContent = `${doneCount} / ${habits.length} hoàn thành (${pct}%)`;
  document.getElementById("habitProgressBar").style.width = `${pct}%`;

  const listEl = document.getElementById("habitsList");
  if (!habits.length) {
    listEl.innerHTML = `<p style="color:var(--muted)">Chưa có thói quen nào. Bạn có thể bấm "+ Đưa lộ trình vào Checklist" sau khi chấm điểm, hoặc tự thêm ở trên.</p>`;
    return;
  }

  listEl.innerHTML = habits
    .map(
      (h) => `
      <div class="habit-item">
        <div class="habit-left">
          <input type="checkbox" ${h.completed_today ? "checked" : ""} onchange="toggleHabit(${h.id})" />
          <div>
            <div class="${h.completed_today ? "habit-done" : ""}">${h.title}</div>
            <div style="font-size:0.78rem;color:var(--muted)">${PHASE_LABELS[h.phase] || h.phase}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="streak-badge">Chuỗi: ${h.streak} ngày</span>
          <button class="btn-sec btn-danger" onclick="deleteHabit(${h.id})">Xóa</button>
        </div>
      </div>`
    )
    .join("");
}

document.getElementById("addHabitForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("newHabitInput");
  const title = input.value.trim();
  if (!title) return;
  await fetch("/api/habits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, phase: document.getElementById("newHabitPhase").value }),
  });
  input.value = "";
  loadHabits();
});

async function toggleHabit(id) {
  await fetch(`/api/habits/${id}/toggle`, { method: "POST" });
  loadHabits();
}

async function deleteHabit(id) {
  await fetch(`/api/habits/${id}`, { method: "DELETE" });
  loadHabits();
}

// ==================== VIDEO LIBRARY TAB ====================
async function loadVideoLibrary() {
  const grid = document.getElementById("videoLibraryGrid");
  if (!grid) return;
  if (!videoLibraryCache.length) {
    grid.innerHTML = `<p style="color:var(--muted);margin:0">Đang tải thư viện video...</p>`;
    try {
      const res = await fetch("/api/videos");
      videoLibraryCache = await parseApiResponse(res, "Không tải được thư viện video");
    } catch (err) {
      grid.innerHTML = `<p style="color:#fca5a5;margin:0">${err.message}</p>`;
      return;
    }
  }
  renderVideoLibrary();
}

function renderVideoLibrary() {
  const grid = document.getElementById("videoLibraryGrid");
  const countEl = document.getElementById("videoCountLabel");
  const query = (document.getElementById("videoSearchInput")?.value || "").trim().toLowerCase();
  if (!grid) return;

  const filtered = videoLibraryCache.filter((v) => {
    const matchGroup = activeVideoGroup === "Tất cả" || v.group === activeVideoGroup;
    if (!matchGroup) return false;
    if (!query) return true;
    const hay = `${v.title} ${v.group} ${v.condition_name} ${(v.source_docs || []).join(" ")}`.toLowerCase();
    return hay.includes(query);
  });

  if (countEl) countEl.textContent = `${filtered.length} video`;

  if (!filtered.length) {
    grid.innerHTML = `<p style="color:var(--muted);margin:0">Không tìm thấy video phù hợp.</p>`;
    return;
  }

  grid.innerHTML = "";
  filtered.forEach((v) => {
    const vid = extractYoutubeId(v.url);
    const thumbUrl = vid ? `https://img.youtube.com/vi/${vid}/hqdefault.jpg` : "";
    const card = document.createElement("div");
    card.className = "video-lib-card";

    const mediaSlot = document.createElement("div");
    let isPlaying = false;

    const renderThumb = () => {
      isPlaying = false;
      mediaSlot.innerHTML = `
        <div class="video-thumb-box" title="Bấm để phát video">
          ${thumbUrl ? `<img src="${thumbUrl}" alt="${(v.title || "").replace(/"/g, "&quot;")}" loading="lazy" />` : ""}
          <div class="video-play-overlay">
            <div class="video-play-circle">▶</div>
          </div>
        </div>
      `;
      mediaSlot.querySelector(".video-thumb-box")?.addEventListener("click", renderPlayer);
      if (watchBtn) watchBtn.textContent = "▶ Xem ngay";
    };

    const renderPlayer = () => {
      if (!vid) {
        window.open(v.url, "_blank", "noopener,noreferrer");
        return;
      }
      isPlaying = true;
      mediaSlot.innerHTML = `
        <div class="video-iframe-box" style="border-radius:0">
          <iframe
            src="https://www.youtube.com/embed/${vid}?autoplay=1&rel=0"
            title="${(v.title || "Video hướng dẫn").replace(/"/g, "&quot;")}"
            frameborder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowfullscreen
          ></iframe>
        </div>
      `;
      if (watchBtn) watchBtn.textContent = "✕ Đóng video";
    };

    const body = document.createElement("div");
    body.className = "video-lib-body";
    const srcText = (v.source_docs || []).join(", ");
    body.innerHTML = `
      <div class="video-lib-meta">
        <span class="pill">${v.group || "Bài tập"}</span>
      </div>
      <h3 class="video-lib-title">${v.title || "Video hướng dẫn"}</h3>
      <p class="video-lib-cond">${v.condition_name || ""}</p>
      ${srcText ? `<div class="sources" style="margin-top:0">Nguồn: ${srcText}</div>` : ""}
    `;

    const actions = document.createElement("div");
    actions.className = "video-lib-actions";

    const watchBtn = document.createElement("button");
    watchBtn.type = "button";
    watchBtn.className = "btn-sec";
    watchBtn.textContent = "▶ Xem ngay";
    watchBtn.addEventListener("click", () => {
      if (isPlaying) renderThumb();
      else renderPlayer();
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn-sec";
    addBtn.textContent = "+ Thêm vào Checklist";
    addBtn.addEventListener("click", async () => {
      addBtn.disabled = true;
      try {
        const res = await fetch("/api/habits", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: `Tập ${v.title}`, phase: "7d" }),
        });
        await parseApiResponse(res, "Không thêm được vào Checklist");
        addBtn.textContent = "Đã thêm ✓";
      } catch (err) {
        addBtn.disabled = false;
        alert(err.message);
      }
    });

    const extLink = document.createElement("a");
    extLink.className = "video-ext-link";
    extLink.href = v.url;
    extLink.target = "_blank";
    extLink.rel = "noopener noreferrer";
    extLink.textContent = "YouTube ↗";

    actions.appendChild(watchBtn);
    actions.appendChild(addBtn);
    actions.appendChild(extLink);
    body.appendChild(actions);

    renderThumb();
    card.appendChild(mediaSlot);
    card.appendChild(body);
    grid.appendChild(card);
  });
}

document.querySelectorAll("#videoFilterChips .goal-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("#videoFilterChips .goal-chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    activeVideoGroup = chip.dataset.group || "Tất cả";
    renderVideoLibrary();
  });
});

document.getElementById("videoSearchInput")?.addEventListener("input", renderVideoLibrary);

// ==================== ADMIN GUEST LINKS TAB ====================
async function copyInviteUrl(fullUrl, btnEl) {
  try {
    await navigator.clipboard.writeText(fullUrl);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = fullUrl;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  if (btnEl) {
    const old = btnEl.textContent;
    btnEl.textContent = "Đã copy ✓";
    setTimeout(() => {
      btnEl.textContent = old;
    }, 1800);
  }
}

async function loadAdminCodes() {
  const listEl = document.getElementById("adminCodesList");
  if (!listEl) return;
  listEl.innerHTML = `<p style="color:var(--muted);margin:0">Đang tải danh sách...</p>`;
  try {
    const res = await fetch("/api/admin/codes");
    const items = await parseApiResponse(res, "Không tải được danh sách link khách");
    if (!items.length) {
      listEl.innerHTML = `<p style="color:var(--muted);margin:0">Chưa có đường dẫn khách nào được tạo.</p>`;
      return;
    }
    listEl.innerHTML = "";
    items.forEach((it) => {
      const fullUrl = `${window.location.origin}${it.invite_path || `/k/${it.code}`}`;
      const statusMap = {
        unused: { text: "Chưa mở", cls: "status-unused" },
        bound: { text: "Đã khóa 1 máy", cls: "status-bound" },
        revoked: { text: "Đã khóa", cls: "status-revoked" },
      };
      const st = statusMap[it.status] || statusMap.unused;

      const remaining = Math.max(0, Number(it.max_scans) - Number(it.used_scans));
      const row = document.createElement("div");
      row.className = "admin-link-row";
      row.innerHTML = `
        <div style="flex:1;min-width:240px">
          <div>
            <strong>${it.label || it.code}</strong>
            <span class="badge ${st.cls}">${st.text}</span>
            <span class="pill" style="margin-left:6px">Đã dùng: ${it.used_scans} / ${it.max_scans} (Còn ${remaining})</span>
          </div>
          <code class="admin-url-code">${fullUrl}</code>
          <div class="admin-quota-bar">
            <span class="admin-quota-label">Chỉnh lượt:</span>
            <button type="button" class="btn-sec btn-xs quota-delta-btn" data-delta="-1" title="Giảm 1 lượt">-1</button>
            <button type="button" class="btn-sec btn-xs quota-delta-btn" data-delta="1" title="Thêm 1 lượt">+1</button>
            <button type="button" class="btn-sec btn-xs quota-delta-btn" data-delta="5" title="Thêm 5 lượt">+5</button>
            <input type="number" class="admin-quota-input" min="${it.used_scans}" max="5000" value="${it.max_scans}" aria-label="Tổng lượt tối đa" />
            <button type="button" class="btn-sec btn-xs quota-set-btn">Lưu</button>
            ${it.used_scans > 0 ? `<button type="button" class="btn-sec btn-xs quota-reset-btn" title="Đặt số lượt đã dùng về 0">Reset đã dùng</button>` : ""}
          </div>
          <div style="font-size:0.78rem;color:var(--muted);margin-top:4px">
            Tạo lúc: ${(it.created_at || "").replace("T", " ")}${it.activated_at ? ` • Mở lần đầu: ${it.activated_at.replace("T", " ")}` : ""}
          </div>
        </div>
        <div class="admin-actions-group">
          <button type="button" class="btn-sec copy-btn">Copy link</button>
          <button type="button" class="btn-sec unlock-btn">Mở khóa thiết bị / Reset</button>
          <button type="button" class="btn-sec revoke-btn" ${it.is_active ? "" : "disabled"}>${it.is_active ? "Khóa link" : "Đã khóa"}</button>
          <button type="button" class="btn-sec btn-danger delete-code-btn">Xóa</button>
        </div>
      `;
      row.querySelector(".copy-btn").addEventListener("click", (ev) => copyInviteUrl(fullUrl, ev.currentTarget));

      const updateQuota = async (body, triggerBtn) => {
        if (triggerBtn) triggerBtn.disabled = true;
        try {
          const r = await fetch(`/api/admin/codes/${it.code}/quota`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          await parseApiResponse(r, "Không thể cập nhật lượt chấm");
          loadAdminCodes();
        } catch (err) {
          if (triggerBtn) triggerBtn.disabled = false;
          alert(err.message);
        }
      };

      row.querySelectorAll(".quota-delta-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const delta = Number(btn.dataset.delta || 0);
          updateQuota({ delta }, btn);
        });
      });

      const quotaInput = row.querySelector(".admin-quota-input");
      const quotaSetBtn = row.querySelector(".quota-set-btn");
      const submitExactQuota = () => {
        const val = parseInt(quotaInput.value, 10);
        if (Number.isNaN(val) || val < 0) {
          alert("Vui lòng nhập số lượt hợp lệ.");
          return;
        }
        updateQuota({ max_scans: val }, quotaSetBtn);
      };
      quotaSetBtn.addEventListener("click", submitExactQuota);
      quotaInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          submitExactQuota();
        }
      });

      const quotaResetBtn = row.querySelector(".quota-reset-btn");
      if (quotaResetBtn) {
        quotaResetBtn.addEventListener("click", () => {
          if (!confirm(`Đặt lại số lượt đã dùng của "${it.label || it.code}" về 0/${it.max_scans}? Link cũ và máy đã kích hoạt vẫn giữ nguyên.`)) return;
          updateQuota({ reset_used: true }, quotaResetBtn);
        });
      }

      const unlockBtn = row.querySelector(".unlock-btn");
      unlockBtn.addEventListener("click", async () => {
        if (!confirm(`Mở khóa thiết bị / Reset link cho "${it.label || it.code}"? Khách sẽ có thể kích hoạt lại bằng đúng link cũ.`)) return;
        unlockBtn.disabled = true;
        try {
          const r = await fetch(`/api/admin/codes/${it.code}/unlock`, { method: "POST" });
          await parseApiResponse(r, "Không thể mở khóa thiết bị");
          loadAdminCodes();
        } catch (err) {
          unlockBtn.disabled = false;
          alert(err.message);
        }
      });

      const revokeBtn = row.querySelector(".revoke-btn");
      if (it.is_active) {
        revokeBtn.addEventListener("click", async () => {
          if (!confirm(`Tạm khóa đường dẫn của "${it.label || it.code}"?`)) return;
          revokeBtn.disabled = true;
          try {
            const r = await fetch(`/api/admin/codes/${it.code}/revoke`, { method: "POST" });
            await parseApiResponse(r, "Không thể khóa link");
            loadAdminCodes();
          } catch (err) {
            revokeBtn.disabled = false;
            alert(err.message);
          }
        });
      }

      const deleteBtn = row.querySelector(".delete-code-btn");
      deleteBtn.addEventListener("click", async () => {
        if (!confirm(`Xóa vĩnh viễn link "${it.label || it.code}" cùng toàn bộ ảnh và lịch sử phân tích của khách này?`)) return;
        deleteBtn.disabled = true;
        try {
          const r = await fetch(`/api/admin/codes/${it.code}`, { method: "DELETE" });
          await parseApiResponse(r, "Không thể xóa link khách");
          loadAdminCodes();
          loadAdminScans();
        } catch (err) {
          deleteBtn.disabled = false;
          alert(err.message);
        }
      });

      listEl.appendChild(row);
    });
  } catch (err) {
    listEl.innerHTML = `<p style="color:#fca5a5;margin:0">${err.message}</p>`;
  }
}

async function loadAdminScans() {
  const listEl = document.getElementById("adminScansList");
  if (!listEl) return;
  listEl.innerHTML = `<p style="color:var(--muted);margin:0">Đang tải lịch sử phân tích...</p>`;
  try {
    const res = await fetch("/api/admin/scans");
    const items = await parseApiResponse(res, "Không tải được danh sách lịch sử");
    if (!items.length) {
      listEl.innerHTML = `<p style="color:var(--muted);margin:0">Chưa có bản ghi phân tích nào trong hệ thống.</p>`;
      return;
    }
    listEl.innerHTML = "";
    const statusMap = {
      admin: { text: "Admin", cls: "status-unused" },
      unused: { text: "Chưa mở", cls: "status-unused" },
      bound: { text: "Đã khóa 1 máy", cls: "status-bound" },
      revoked: { text: "Đã khóa", cls: "status-revoked" },
      deleted: { text: "Link đã xóa", cls: "status-revoked" },
    };
    items.forEach((it) => {
      const st = statusMap[it.link_status] || statusMap.unused;
      const quotaText =
        it.link_max_scans != null
          ? ` • Lượt: ${it.link_used_scans ?? 0}/${it.link_max_scans}`
          : "";
      const row = document.createElement("div");
      row.className = "history-row";
      row.innerHTML = `
        <div>
          <div>
            <strong>${Number(it.overall_score || 0).toFixed(1)} / 10</strong>
            <span style="color:#86efac;font-size:0.84rem;margin-left:6px">Tiềm năng: ${Number(it.potential_score || 0).toFixed(1)}</span>
            <span class="pill" style="margin-left:6px">${it.owner_label || it.owner_code}</span>
            <span class="badge ${st.cls}">${st.text}</span>
          </div>
          <div style="font-size:0.8rem;color:var(--muted);margin-top:4px">
            ${(it.created_at || "").replace("T", " ")} • Tuổi ${it.age ?? "-"}${quotaText} • ID: ${it.id}
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <button type="button" class="btn-sec btn-danger del-scan-btn">Xóa</button>
        </div>
      `;
      const delBtn = row.querySelector(".del-scan-btn");
      delBtn.addEventListener("click", async () => {
        if (!confirm(`Xóa vĩnh viễn bản ghi phân tích (${it.owner_label || it.owner_code} — ${(it.created_at || "").replace("T", " ")}) cùng tệp ảnh liên quan?`)) return;
        delBtn.disabled = true;
        try {
          const r = await fetch(`/api/admin/scans/${it.id}`, { method: "DELETE" });
          await parseApiResponse(r, "Không thể xóa bản ghi phân tích");
          loadAdminScans();
        } catch (err) {
          delBtn.disabled = false;
          alert(err.message);
        }
      });
      listEl.appendChild(row);
    });
  } catch (err) {
    listEl.innerHTML = `<p style="color:#fca5a5;margin:0">${err.message}</p>`;
  }
}

document.getElementById("createInviteForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const labelInput = document.getElementById("inviteLabelInput");
  const maxInput = document.getElementById("inviteMaxScansInput");
  const btn = document.getElementById("createInviteBtn");
  const createdBox = document.getElementById("adminCreatedBox");

  btn.disabled = true;
  btn.textContent = "Đang tạo...";
  try {
    const res = await fetch("/api/admin/codes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: labelInput.value.trim(),
        max_scans: Number(maxInput.value) || 5,
      }),
    });
    const created = await parseApiResponse(res, "Không tạo được link khách");
    const fullUrl = `${window.location.origin}${created.invite_path}`;
    createdBox.style.display = "flex";
    createdBox.innerHTML = `
      <div>
        <div style="font-weight:700;color:#86efac;margin-bottom:4px">Đã tạo link cho "${created.label}" (${created.max_scans} lượt chấm):</div>
        <code class="admin-url-code">${fullUrl}</code>
      </div>
      <button type="button" class="btn-sec" id="copyNewlyCreatedBtn">Copy link</button>
    `;
    document.getElementById("copyNewlyCreatedBtn").addEventListener("click", (ev) =>
      copyInviteUrl(fullUrl, ev.currentTarget)
    );
    labelInput.value = "";
    loadAdminCodes();
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Tạo link khách";
  }
});

// ==================== FULL PROTOCOLS TAB (25 DOCS) ====================
let _protocolsCache = null;
const _PROTOCOL_STORAGE_KEY = "mog_protocol_survey_v1";
let _selectedProtocolOpts = new Set();
try {
  const saved = JSON.parse(localStorage.getItem(_PROTOCOL_STORAGE_KEY) || "[]");
  if (Array.isArray(saved)) _selectedProtocolOpts = new Set(saved);
} catch {}

const _OPTION_TO_MODULES = {
  sleep_poor: ["nutrition_sleep_debloat"],
  bloat_gut: ["nutrition_sleep_debloat"],
  skin_oily_acne: ["skincare_collagen"],
  mouth_breathing_tongue: ["posture_face_body_training"],
  posture_sitting: ["posture_face_body_training"],
  low_circulation: ["supplements_circulation_puberty"],
  low_sun_fish: ["supplements_circulation_puberty"],
  gym_training: ["supplements_circulation_puberty", "nutrition_sleep_debloat"],
  puberty_stage: ["supplements_circulation_puberty", "nutrition_sleep_debloat"],
  fragrance_grooming: ["grooming_fragrance"],
};

function _escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function _renderList(items) {
  if (!Array.isArray(items) || !items.length) return "";
  return `<ul class="protocol-list">${items.map((x) => `<li>${_escHtml(x)}</li>`).join("")}</ul>`;
}

function _renderWarnings(warnings) {
  if (!Array.isArray(warnings) || !warnings.length) return "";
  return `<div class="protocol-warn-box"><strong>Lưu ý an toàn:</strong><ul>${warnings.map((w) => `<li>${_escHtml(w)}</li>`).join("")}</ul></div>`;
}

function _renderSources(docs) {
  if (!Array.isArray(docs) || !docs.length) return "";
  return `<div class="protocol-sources">Nguồn gốc: ${docs.map((d) => `<span class="pill">${_escHtml(d)}</span>`).join(" ")}</div>`;
}

async function loadProtocols() {
  const contentEl = document.getElementById("protocolsContent");
  if (!contentEl) return;
  if (!_protocolsCache) {
    contentEl.innerHTML = `<div class="card"><p style="color:var(--muted);margin:0">Đang tải kho phác đồ 25 tài liệu...</p></div>`;
    try {
      const res = await fetch("/api/protocols");
      _protocolsCache = await parseApiResponse(res, "Không tải được kho phác đồ");
    } catch (err) {
      contentEl.innerHTML = `<div class="card"><p style="color:#fca5a5;margin:0">${_escHtml(err.message)}</p></div>`;
      return;
    }
  }
  renderProtocols();
}

function renderProtocols() {
  if (!_protocolsCache) return;
  const chipsEl = document.getElementById("protocolSurveyChips");
  const safetyEl = document.getElementById("protocolSafetyBox");
  const contentEl = document.getElementById("protocolsContent");
  const ageSel = document.getElementById("protocolAgeGroup");
  const ageNotice = document.getElementById("protocolAgeNotice");
  if (!chipsEl || !contentEl) return;

  const ageGroup = ageSel ? ageSel.value : "18_24";
  if (ageNotice) {
    if (ageGroup === "under18") {
      ageNotice.style.display = "block";
      ageNotice.innerHTML = "<strong>Chế độ Dưới 18 tuổi:</strong> Ưu tiên giấc ngủ 8–10h, dinh dưỡng tự nhiên, thể thao & chống nắng SPF 50+. <strong>Không tự ý dùng Tretinoin, Ashwagandha, xông hơi nhiệt độ cao hoặc stack supplement liều cao</strong> nếu không có chỉ định bác sĩ.";
    } else if (ageGroup === "25_plus") {
      ageNotice.style.display = "block";
      ageNotice.innerHTML = "<strong>Chế độ 25+ tuổi:</strong> Với Mewing, hiệu quả thay đổi xương giảm nhiều sau 25 tuổi nhưng vẫn rất tốt cho tư thế cổ/đường thở; ưu tiên bảo vệ collagen (SPF 50+, Vitamin C/Retinoid), giảm mỡ về 10–12% và tuần hoàn máu (cân nhắc CoQ10 nếu >30 tuổi).";
    } else {
      ageNotice.style.display = "none";
    }
  }

  chipsEl.innerHTML = "";
  (_protocolsCache.questionnaire_options || []).forEach((opt) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `protocol-chip${_selectedProtocolOpts.has(opt.id) ? " active" : ""}`;
    btn.textContent = opt.label;
    btn.addEventListener("click", () => {
      if (_selectedProtocolOpts.has(opt.id)) _selectedProtocolOpts.delete(opt.id);
      else _selectedProtocolOpts.add(opt.id);
      try {
        localStorage.setItem(_PROTOCOL_STORAGE_KEY, JSON.stringify([..._selectedProtocolOpts]));
      } catch {}
      renderProtocols();
    });
    chipsEl.appendChild(btn);
  });

  const rules = _protocolsCache.metadata?.safety_rules || [];
  if (safetyEl && rules.length) {
    safetyEl.innerHTML = `<strong>Nguyên tắc vàng từ bộ tài liệu:</strong><ul>${rules.map((r) => `<li>${_escHtml(r)}</li>`).join("")}</ul>`;
  }

  const matchedModules = new Set();
  _selectedProtocolOpts.forEach((optId) => {
    (_OPTION_TO_MODULES[optId] || []).forEach((m) => matchedModules.add(m));
  });
  const filterActive = matchedModules.size > 0;
  const mods = _protocolsCache.modules || {};
  const order = [
    "skincare_collagen",
    "posture_face_body_training",
    "nutrition_sleep_debloat",
    "supplements_circulation_puberty",
    "grooming_fragrance",
  ];

  const visibleKeys = filterActive ? order.filter((k) => matchedModules.has(k)) : order;
  const htmlParts = [];

  visibleKeys.forEach((key) => {
    const m = mods[key];
    if (!m) return;
    const matchBadge = filterActive ? `<span class="protocol-match-badge">Khớp khảo sát</span>` : "";
    let bodyHtml = "";

    if (key === "skincare_collagen") {
      bodyHtml = `
        <div class="protocol-subgrid">
          <div class="protocol-box"><h4>Routine Sáng</h4>${_renderList(m.morning_routine)}</div>
          <div class="protocol-box"><h4>Routine Tối (luân phiên)</h4>${_renderList(m.evening_routine)}</div>
        </div>
        <div class="protocol-box" style="margin-top:10px"><h4>Hàng tuần, Môi & Mẹo chụp ảnh gọn mũi</h4>${_renderList(m.weekly_and_lips)}</div>
      `;
    } else if (key === "posture_face_body_training") {
      const neckRows = (m.neck_jaw_exercises || [])
        .map((ex) => `<tr><td><strong>${_escHtml(ex.name)}</strong></td><td>${_escHtml(ex.dosage)}</td><td>${_escHtml(ex.target)}</td></tr>`)
        .join("");
      const apt = m.pelvic_tilt_3_phases || {};
      const tib = m.tibialis_anterior_training || {};
      const tibRows = (tib.exercises || [])
        .map((ex) => `<tr><td><span class="pill">${_escHtml(ex.level)}</span></td><td><strong>${_escHtml(ex.name)}</strong></td><td>${_escHtml(ex.dosage)}</td></tr>`)
        .join("");
      bodyHtml = `
        <div class="protocol-box"><h4>Tư thế trung tính & Thở mũi 360°</h4>${_renderList(m.daily_posture_and_breathing)}</div>
        <div class="protocol-box" style="margin-top:10px">
          <h4>7 bài tập Cổ – Hàm – Mắt</h4>
          <div class="protocol-table-wrap"><table class="protocol-table"><thead><tr><th>Bài tập</th><th>Liều lượng</th><th>Mục tiêu</th></tr></thead><tbody>${neckRows}</tbody></table></div>
        </div>
        <div class="protocol-subgrid" style="margin-top:10px">
          <div class="protocol-box"><h4>Lệch hông (APT) — Giai đoạn 1: Xả cơ</h4>${_renderList(apt.phase_1_release)}</div>
          <div class="protocol-box"><h4>Giai đoạn 2: Giãn & Khôi phục</h4>${_renderList(apt.phase_2_restore)}</div>
        </div>
        <div class="protocol-box" style="margin-top:10px"><h4>Giai đoạn 3: Tăng sức mạnh lõi & mông</h4>${_renderList(apt.phase_3_strengthen)}</div>
        <div class="protocol-box" style="margin-top:10px">
          <h4>Luyện cơ chày trước (Tibialis Anterior)</h4>
          <p style="font-size:0.84rem;color:var(--muted);margin:0 0 8px">${_escHtml(tib.schedule || "")}</p>
          <div class="protocol-table-wrap"><table class="protocol-table"><thead><tr><th>Cấp độ</th><th>Bài tập</th><th>Liều lượng</th></tr></thead><tbody>${tibRows}</tbody></table></div>
        </div>
      `;
    } else if (key === "nutrition_sleep_debloat") {
      const dr = m.daily_sample_routine || {};
      bodyHtml = `
        <div class="protocol-subgrid">
          <div class="protocol-box"><h4>Buổi Sáng</h4><p class="protocol-p">${_escHtml(dr.morning)}</p></div>
          <div class="protocol-box"><h4>Buổi Trưa</h4><p class="protocol-p">${_escHtml(dr.lunch)}</p></div>
          <div class="protocol-box"><h4>Buổi Chiều</h4><p class="protocol-p">${_escHtml(dr.afternoon)}</p></div>
          <div class="protocol-box"><h4>Buổi Tối</h4><p class="protocol-p">${_escHtml(dr.evening)}</p></div>
        </div>
        <div class="protocol-subgrid" style="margin-top:10px">
          <div class="protocol-box"><h4>Ngủ phục hồi & Tư thế tránh lệch mặt</h4>${_renderList(m.sleep_protocol)}</div>
          <div class="protocol-box"><h4>Đường ruột, Giảm Bloat & Mỡ cơ thể</h4>${_renderList(m.gut_and_debloat_rules)}</div>
        </div>
      `;
    } else if (key === "supplements_circulation_puberty") {
      const suppRows = (m.supplement_5_priority_levels || [])
        .map((s) => `<tr><td><strong>Mức ${s.level}</strong></td><td>${_escHtml(s.condition)}</td><td>${_escHtml(s.suggestion)}</td></tr>`)
        .join("");
      const circ = m.blood_circulation_protocol || {};
      const gp = m.gym_and_puberty_notes || {};
      bodyHtml = `
        <div class="protocol-box">
          <h4>5 mức ưu tiên chọn Supplement (ưu tiên ăn uống trước)</h4>
          <div class="protocol-table-wrap"><table class="protocol-table"><thead><tr><th>Ưu tiên</th><th>Tình trạng</th><th>Gợi ý tham khảo</th></tr></thead><tbody>${suppRows}</tbody></table></div>
        </div>
        <div class="protocol-subgrid" style="margin-top:10px">
          <div class="protocol-box"><h4>Thói quen tăng tuần hoàn máu</h4>${_renderList(circ.habits)}</div>
          <div class="protocol-box"><h4>Phân tầng hỗ trợ tuần hoàn (3 Tier)</h4>${_renderList(circ.tiers)}</div>
        </div>
        <div class="protocol-subgrid" style="margin-top:10px">
          <div class="protocol-box"><h4>Ghi chú Tập Gym</h4><p class="protocol-p">${_escHtml(gp.gym_top_review)}</p></div>
          <div class="protocol-box"><h4>Tối ưu tuổi dậy thì an toàn</h4><p class="protocol-p">${_escHtml(gp.puberty_safe_focus)}</p></div>
        </div>
      `;
    } else if (key === "grooming_fragrance") {
      const seasonRows = (m.seasons_guide || [])
        .map((s) => `<tr><td><strong>${_escHtml(s.season)}</strong></td><td>${_escHtml(s.notes)}</td><td>${_escHtml(s.examples)}</td></tr>`)
        .join("");
      bodyHtml = `
        <div class="protocol-subgrid">
          <div class="protocol-box"><h4>Nền tảng vệ sinh cơ thể</h4>${_renderList(m.body_hygiene_base)}</div>
          <div class="protocol-box"><h4>Quy tắc xịt & mua thông minh</h4>${_renderList(m.application_rules)}</div>
        </div>
        <div class="protocol-box" style="margin-top:10px">
          <h4>Chọn nước hoa nam theo 4 mùa</h4>
          <div class="protocol-table-wrap"><table class="protocol-table"><thead><tr><th>Mùa</th><th>Nhóm hương phù hợp</th><th>Ví dụ tham khảo</th></tr></thead><tbody>${seasonRows}</tbody></table></div>
        </div>
      `;
    }

    htmlParts.push(`
      <div class="card protocol-module-card">
        <div class="protocol-module-head">
          <h3>${_escHtml(m.title)}</h3>
          ${matchBadge}
        </div>
        ${bodyHtml}
        ${_renderWarnings(m.warnings)}
        ${_renderSources(m.source_docs)}
      </div>
    `);
  });

  contentEl.innerHTML = htmlParts.join("");
}

document.getElementById("protocolAgeGroup")?.addEventListener("change", renderProtocols);
document.getElementById("protocolResetFilterBtn")?.addEventListener("click", () => {
  _selectedProtocolOpts.clear();
  try { localStorage.removeItem(_PROTOCOL_STORAGE_KEY); } catch {}
  renderProtocols();
});

// ==================== SETTINGS MENU & BACKGROUND MUSIC ====================
(function initSettingsPopover() {
  const wrap = document.getElementById("settingsPopoverWrap");
  const btn = document.getElementById("settingsToggleBtn");
  const menu = document.getElementById("settingsPopover");
  if (!wrap || !btn || !menu) return;

  const positionMenu = () => {
    if (!menu.classList.contains("open")) return;
    const margin = 12;
    const rect = btn.getBoundingClientRect();
    const menuW = Math.min(264, window.innerWidth - margin * 2);
    const menuH = menu.offsetHeight || 280;

    let left = rect.right - menuW;
    if (left < margin) left = Math.max(margin, rect.left);
    if (left + menuW > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - menuW - margin);
    }

    let top = rect.bottom + 8;
    if (top + menuH > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - menuH - margin);
    }

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };

  const setOpen = (open) => {
    menu.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) positionMenu();
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(!menu.classList.contains("open"));
  });
  menu.addEventListener("click", (e) => e.stopPropagation());
  window.addEventListener("resize", positionMenu);
  window.addEventListener("scroll", positionMenu, true);
  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setOpen(false);
  });
})();

(function initBackgroundMusic() {
  const popover = document.getElementById("bgmPopover");
  const statusText = document.getElementById("bgmStatusText");
  const audioEl = document.getElementById("bgmAudio");
  if (!popover || !audioEl) return;

  const optBtns = Array.from(popover.querySelectorAll(".bgm-opt"));
  const KEY_VOL = "mog_bgm_preset_vol";

  let isOn = false;
  let currentPct = 0;
  let savedPct = 0;
  let useSynth = false;
  let synthCtx = null;
  let synthGain = null;
  let synthTimer = null;
  let synthNodes = [];
  let chordIdx = 0;
  let wantResumeOnGesture = false;

  const CHORDS = [
    [130.81, 196.0, 246.94, 293.66],
    [110.0, 164.81, 196.0, 246.94],
    [87.31, 130.81, 164.81, 196.0],
    [98.0, 146.83, 196.0, 246.94],
  ];

  try {
    const raw = parseInt(localStorage.getItem(KEY_VOL) || "0", 10);
    if ([25, 50, 100].includes(raw)) {
      savedPct = raw;
      wantResumeOnGesture = true;
    }
  } catch {}

  function updateUI(pct) {
    currentPct = pct;
    const icon = pct === 0 ? "🔇" : pct <= 25 ? "🔈" : pct <= 50 ? "🔉" : "🔊";
    if (statusText) {
      statusText.textContent = pct === 0 ? "🔇 Đang tắt" : `${icon} ${pct}%`;
    }
    optBtns.forEach((b) => {
      const v = parseInt(b.dataset.vol || "0", 10);
      b.classList.toggle("active", v === pct);
    });
  }

  function applyGain(pct) {
    const v = Math.max(0, Math.min(1, pct / 100));
    audioEl.volume = v;
    if (synthGain && synthCtx) {
      synthGain.gain.setValueAtTime(v * 0.6, synthCtx.currentTime);
    }
  }

  function stopSynth() {
    if (synthTimer) {
      clearInterval(synthTimer);
      synthTimer = null;
    }
    synthNodes.forEach((n) => {
      try { n.stop(); } catch {}
      try { n.disconnect(); } catch {}
    });
    synthNodes = [];
    if (synthCtx && synthCtx.state === "running") {
      synthCtx.suspend().catch(() => {});
    }
  }

  function playSynthChord() {
    if (!synthCtx || !synthGain || !isOn) return;
    const now = synthCtx.currentTime;
    const freqs = CHORDS[chordIdx % CHORDS.length];
    chordIdx += 1;

    const filter = synthCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(620, now);
    filter.connect(synthGain);

    freqs.forEach((freq) => {
      const osc = synthCtx.createOscillator();
      const env = synthCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.08, now + 1.2);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 4.4);
      osc.connect(env);
      env.connect(filter);
      osc.start(now);
      osc.stop(now + 4.5);
      synthNodes.push(osc);
    });
    if (synthNodes.length > 24) synthNodes = synthNodes.slice(-12);
  }

  function startSynth(pct) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!synthCtx) {
      synthCtx = new AudioCtx();
      synthGain = synthCtx.createGain();
      synthGain.connect(synthCtx.destination);
    }
    stopSynth();
    if (synthCtx.state === "suspended") synthCtx.resume().catch(() => {});
    synthGain.gain.setValueAtTime((pct / 100) * 0.6, synthCtx.currentTime);
    playSynthChord();
    synthTimer = setInterval(playSynthChord, 4200);
  }

  async function selectVolume(pct, savePref = true) {
    const level = [0, 25, 50, 100].includes(pct) ? pct : 0;
    if (savePref) {
      try { localStorage.setItem(KEY_VOL, String(level)); } catch {}
    }

    if (level === 0) {
      isOn = false;
      wantResumeOnGesture = false;
      audioEl.pause();
      stopSynth();
      updateUI(0);
      return;
    }

    const wasPlaying = isOn;
    isOn = true;
    wantResumeOnGesture = false;
    updateUI(level);
    applyGain(level);

    if (wasPlaying) return;
    if (useSynth) {
      startSynth(level);
      return;
    }
    try {
      await audioEl.play();
    } catch {
      useSynth = true;
      startSynth(level);
    }
  }

  audioEl.addEventListener("error", () => {
    useSynth = true;
    if (isOn && currentPct > 0) startSynth(currentPct);
  });

  optBtns.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const vol = parseInt(btn.dataset.vol || "0", 10);
      selectVolume(vol, true);
    });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (isOn) {
        audioEl.pause();
        stopSynth();
      }
    } else if (isOn && currentPct > 0) {
      if (useSynth) startSynth(currentPct);
      else audioEl.play().catch(() => {});
    }
  });

  const resumeOnce = () => {
    if (wantResumeOnGesture && !isOn && savedPct > 0) selectVolume(savedPct, false);
    window.removeEventListener("pointerdown", resumeOnce);
  };
  if (wantResumeOnGesture) {
    window.addEventListener("pointerdown", resumeOnce, { once: true });
  }

  updateUI(0);
})();

// ==================== FLOATING QUICK-CHAT AI WIDGET ====================
let _preferredChatScanId = null;
let _activeQuickChatScanId = null;
let _quickChatOpen = false;

function _updateQuickChatQuotaUI(limit, remaining) {
  const badge = document.getElementById("quickChatQuotaBadge");
  const input = document.getElementById("quickChatInput");
  const btn = document.getElementById("quickChatSendBtn");
  if (!badge) return;

  if (limit === null || limit === undefined) {
    badge.textContent = "Admin • ∞";
    badge.className = "pill ok";
    if (input) input.disabled = false;
    if (btn) btn.disabled = false;
    return;
  }
  const rem = Math.max(0, Number(remaining || 0));
  badge.textContent = `Còn ${rem}/${limit}`;
  badge.className = rem > 0 ? "pill ok" : "pill warn";
  if (input) {
    input.disabled = rem <= 0;
    input.placeholder = rem > 0
      ? "Nhập câu hỏi nhanh cho MOG AI..."
      : "Bạn đã dùng hết lượt hỏi AI cho phiên này.";
  }
  if (btn) btn.disabled = rem <= 0;
}

function _renderQuickChatMessages(messages) {
  const thread = document.getElementById("quickChatMessages");
  if (!thread) return;
  if (!messages || !messages.length) {
    thread.innerHTML = `<p class="chat-empty">Chọn một câu hỏi gợi ý bên trên hoặc nhập câu hỏi bất kỳ theo bộ 25 tài liệu MOG AI.</p>`;
    return;
  }
  thread.innerHTML = "";
  messages.forEach((m) => {
    const div = document.createElement("div");
    div.className = `chat-msg ${m.role === "user" ? "user" : "assistant"}`;
    div.textContent = m.content || "";
    thread.appendChild(div);
  });
  thread.scrollTop = thread.scrollHeight;
}

async function loadQuickChat(scanId = _preferredChatScanId) {
  const thread = document.getElementById("quickChatMessages");
  const ctxEl = document.getElementById("quickChatContextLabel");
  if (thread) thread.innerHTML = `<p class="chat-empty">Đang tải lịch sử hỏi đáp...</p>`;
  try {
    const qs = scanId ? `?scan_id=${encodeURIComponent(scanId)}` : "";
    const res = await fetch(`/api/chat/quick${qs}`);
    const data = await parseApiResponse(res, "Không tải được khung hỏi đáp AI");
    _activeQuickChatScanId = data.scan_id || null;
    if (ctxEl) ctxEl.textContent = data.context_label || "Tư vấn chung (25 tài liệu gốc)";
    _updateQuickChatQuotaUI(data.limit, data.remaining);
    _renderQuickChatMessages(data.messages || []);
  } catch (err) {
    if (thread) thread.innerHTML = `<p class="chat-empty" style="color:#fca5a5">${_escHtml(err.message)}</p>`;
  }
}

function openQuickChat(scanId = null) {
  if (scanId) _preferredChatScanId = scanId;
  const panel = document.getElementById("quickChatPanel");
  if (!panel) return;
  panel.classList.add("open");
  _quickChatOpen = true;
  loadQuickChat(_preferredChatScanId);
}

function closeQuickChat() {
  const panel = document.getElementById("quickChatPanel");
  if (!panel) return;
  panel.classList.remove("open");
  _quickChatOpen = false;
}

// Keep loadScanChat hook used by renderResults
function loadScanChat(scanId) {
  _preferredChatScanId = scanId || null;
  if (_quickChatOpen) {
    loadQuickChat(_preferredChatScanId);
  }
}

async function sendQuickChatMessage(text) {
  const msg = (text || "").trim();
  if (!msg) return;

  const thread = document.getElementById("quickChatMessages");
  const input = document.getElementById("quickChatInput");
  const btn = document.getElementById("quickChatSendBtn");
  const ctxEl = document.getElementById("quickChatContextLabel");
  if (!thread || !input || !btn) return;

  const emptyEl = thread.querySelector(".chat-empty");
  if (emptyEl) emptyEl.remove();

  const userDiv = document.createElement("div");
  userDiv.className = "chat-msg user";
  userDiv.textContent = msg;
  thread.appendChild(userDiv);

  const typingDiv = document.createElement("div");
  typingDiv.className = "chat-msg assistant typing";
  typingDiv.textContent = "MOG AI đang phân tích câu hỏi...";
  thread.appendChild(typingDiv);
  thread.scrollTop = thread.scrollHeight;

  input.value = "";
  input.disabled = true;
  btn.disabled = true;
  btn.textContent = "...";

  try {
    const res = await fetch("/api/chat/quick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: msg,
        scan_id: _preferredChatScanId || _activeQuickChatScanId || null,
      }),
    });
    const data = await parseApiResponse(res, "Không thể gửi câu hỏi cho AI");
    _activeQuickChatScanId = data.scan_id || _activeQuickChatScanId;
    if (ctxEl && data.context_label) ctxEl.textContent = data.context_label;
    typingDiv.className = "chat-msg assistant";
    typingDiv.textContent = data.reply || "";
    _updateQuickChatQuotaUI(data.limit, data.remaining);
    thread.scrollTop = thread.scrollHeight;
  } catch (err) {
    typingDiv.className = "chat-msg assistant";
    typingDiv.style.color = "#fca5a5";
    typingDiv.textContent = err.message;
    input.disabled = false;
    btn.disabled = false;
  } finally {
    btn.textContent = "Gửi";
    if (!input.disabled) input.focus();
  }
}

document.getElementById("quickChatFab")?.addEventListener("click", () => {
  if (_quickChatOpen) closeQuickChat();
  else openQuickChat(_preferredChatScanId);
});

document.getElementById("quickChatCloseBtn")?.addEventListener("click", closeQuickChat);

document.getElementById("askResultAiBtn")?.addEventListener("click", () => {
  openQuickChat(latestResult?.scan_id || _preferredChatScanId);
});

document.getElementById("quickChatForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("quickChatInput");
  if (input && input.value.trim()) sendQuickChatMessage(input.value);
});

document.querySelectorAll("#quickChatSuggestions .chat-suggest-btn").forEach((b) => {
  b.addEventListener("click", () => {
    const q = b.dataset.q || b.textContent;
    const input = document.getElementById("quickChatInput");
    if (input && !input.disabled) sendQuickChatMessage(q);
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && _quickChatOpen) closeQuickChat();
});

document.getElementById("logoutBtn")?.addEventListener("click", () => {
  closeQuickChat();
  _preferredChatScanId = null;
  _activeQuickChatScanId = null;
});

// ==================== APP THEMES: DEFAULT / TET 2027 / WINTER SNOW ====================
(function initAppThemes() {
  const KEY_THEME = "mog_app_theme";
  const LEGACY_KEY_TET = "mog_tet_theme";
  const canvas = document.getElementById("tetBlossomCanvas");
  const themeBtns = Array.from(document.querySelectorAll("#themeSelector .theme-opt"));
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let currentTheme = "tet";
  try {
    const saved = localStorage.getItem(KEY_THEME);
    if (["default", "tet", "winter"].includes(saved)) {
      currentTheme = saved;
    } else if (localStorage.getItem(LEGACY_KEY_TET) === "0") {
      currentTheme = "default";
    }
  } catch {}

  const PETAL_COLORS = [
    "rgba(253, 164, 175, 0.84)",
    "rgba(251, 207, 232, 0.8)",
    "rgba(251, 113, 133, 0.74)",
  ];

  let ctx = canvas ? canvas.getContext("2d") : null;
  let particles = [];
  let rafId = null;
  let width = 0;
  let height = 0;

  function resizeCanvas() {
    if (!canvas) return;
    width = window.innerWidth;
    height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function makeParticle(randomY = false) {
    if (currentTheme === "winter") {
      const isStar = Math.random() < 0.25;
      return {
        kind: "snow",
        isStar,
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -16 - Math.random() * 50,
        r: isStar ? 3.2 + Math.random() * 2.8 : 1.6 + Math.random() * 3.2,
        speedY: 0.55 + Math.random() * 1.15,
        windX: -0.25 + Math.random() * 0.5,
        swayAmp: 0.35 + Math.random() * 0.8,
        swayFreq: 0.01 + Math.random() * 0.015,
        phase: Math.random() * Math.PI * 2,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.02,
        alpha: 0.5 + Math.random() * 0.45,
      };
    }
    return {
      kind: "petal",
      x: Math.random() * width,
      y: randomY ? Math.random() * height : -18 - Math.random() * 60,
      rx: 4.5 + Math.random() * 4.5,
      ry: 2.8 + Math.random() * 2.8,
      speedY: 0.45 + Math.random() * 0.75,
      swayAmp: 0.4 + Math.random() * 0.9,
      swayFreq: 0.008 + Math.random() * 0.014,
      phase: Math.random() * Math.PI * 2,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.025,
      color: PETAL_COLORS[Math.floor(Math.random() * PETAL_COLORS.length)],
    };
  }

  function initParticles() {
    const mobile = width <= 640;
    const targetCount = currentTheme === "winter" ? (mobile ? 22 : 42) : (mobile ? 14 : 26);
    particles = Array.from({ length: targetCount }, () => makeParticle(true));
  }

  function drawSnowflake(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    if (p.isStar) {
      ctx.rotate(p.angle);
      ctx.strokeStyle = `rgba(224, 242, 254, ${p.alpha})`;
      ctx.lineWidth = 1.2;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.moveTo(-p.r, 0);
        ctx.lineTo(p.r, 0);
        ctx.stroke();
        ctx.rotate(Math.PI / 3);
      }
    } else {
      ctx.fillStyle = `rgba(240, 249, 255, ${p.alpha})`;
      ctx.beginPath();
      ctx.arc(0, 0, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawPetal(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, p.rx, p.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function tick() {
    if (currentTheme === "default" || document.hidden || reducedMotion || !ctx) {
      rafId = null;
      return;
    }
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.phase += p.swayFreq;
      p.y += p.speedY;
      p.x += Math.sin(p.phase) * p.swayAmp + (p.windX || 0);
      p.angle += p.spin;
      if (p.y > height + 20 || p.x < -30 || p.x > width + 30) {
        particles[i] = makeParticle(false);
      }
      if (p.kind === "snow") drawSnowflake(p);
      else drawPetal(p);
    }
    rafId = requestAnimationFrame(tick);
  }

  function startAnimation() {
    if (!canvas || !ctx || currentTheme === "default" || reducedMotion || document.hidden) return;
    resizeCanvas();
    initParticles();
    if (!rafId) rafId = requestAnimationFrame(tick);
  }

  function stopAnimation() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (ctx) ctx.clearRect(0, 0, width, height);
  }

  function applyTheme(theme, persist = false) {
    currentTheme = ["default", "tet", "winter"].includes(theme) ? theme : "default";
    document.body.classList.toggle("tet-theme", currentTheme === "tet");
    document.body.classList.toggle("winter-theme", currentTheme === "winter");
    themeBtns.forEach((b) => {
      const active = b.dataset.theme === currentTheme;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    if (persist) {
      try { localStorage.setItem(KEY_THEME, currentTheme); } catch {}
    }
    if (currentTheme !== "default" && !reducedMotion && !document.hidden) {
      startAnimation();
    } else {
      stopAnimation();
    }
  }

  themeBtns.forEach((b) => {
    b.addEventListener("click", () => applyTheme(b.dataset.theme || "default", true));
  });

  window.addEventListener("resize", () => {
    if (currentTheme === "default" || reducedMotion) return;
    const prevMobile = width <= 640;
    resizeCanvas();
    const nowMobile = width <= 640;
    if (prevMobile !== nowMobile) initParticles();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopAnimation();
    else if (currentTheme !== "default" && !reducedMotion) startAnimation();
  });

  applyTheme(currentTheme, false);
})();

// ==================== BODY & TRAINING SEPARATED MODULE ====================
const BODY_CATEGORY_LABELS = {
  body_fat_definition: "Tỉ lệ mỡ & Độ nét cơ",
  v_taper_proportions: "Tỉ lệ V-Taper (Vai / Eo)",
  posture_alignment: "Tư thế & Trục cột sống",
  upper_body_development: "Phát triển thân trên",
  core_lower_body: "Core & Thân dưới",
};

let bodyFrontFileObj = null;
let bodySideFileObj = null;
let latestBodyResult = null;
let _bodyTabInitialized = false;

function switchBodySubtab(subId) {
  document.querySelectorAll(".body-subtab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.bodySubtab === subId);
  });
  document.querySelectorAll(".body-subpanel").forEach((p) => {
    p.classList.toggle("active", p.id === `body-sub-${subId}`);
  });
  if (subId === "history") loadBodyHistory();
}

document.querySelectorAll(".body-subtab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchBodySubtab(btn.dataset.bodySubtab));
});

// Body goal chips
function syncBodyGoalChips() {
  const input = document.getElementById("bodyGoalInput");
  if (!input) return;
  const selected = input.value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  document.querySelectorAll("#bodyGoalChips .goal-chip").forEach((chip) => {
    const val = (chip.dataset.bgoal || "").trim().toLowerCase();
    chip.classList.toggle("active", selected.includes(val));
  });
}

document.querySelectorAll("#bodyGoalChips .goal-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const input = document.getElementById("bodyGoalInput");
    const val = (chip.dataset.bgoal || "").trim();
    if (!input || !val) return;
    const parts = input.value.split(",").map((s) => s.trim()).filter(Boolean);
    const idx = parts.findIndex((p) => p.toLowerCase() === val.toLowerCase());
    if (idx >= 0) parts.splice(idx, 1);
    else parts.push(val);
    input.value = parts.join(", ");
    syncBodyGoalChips();
  });
});
document.getElementById("bodyGoalInput")?.addEventListener("input", syncBodyGoalChips);

// Body photo file inputs
function bindBodyPhotoInput(inputId, previewId, wrapId, isFront) {
  const input = document.getElementById(inputId);
  if (!input) return;
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    const compressed = await compressImageFile(file, 1024, 0.85);
    if (isFront) bodyFrontFileObj = compressed;
    else bodySideFileObj = compressed;
    const img = document.getElementById(previewId);
    const wrap = document.getElementById(wrapId);
    if (img && wrap) {
      img.src = URL.createObjectURL(compressed);
      wrap.style.display = "block";
    }
  });
}
bindBodyPhotoInput("bodyFrontInput", "bodyFrontPreview", "bodyFrontPreviewWrap", true);
bindBodyPhotoInput("bodySideInput", "bodySidePreview", "bodySidePreviewWrap", false);

function renderBodyResults(data) {
  latestBodyResult = data;
  const resBox = document.getElementById("bodyResults");
  if (!resBox) return;
  resBox.style.display = "block";

  const score = Number(data.overall_score || 0);
  const pot = Number(data.potential_score || 0);
  const delta = Math.max(0, pot - score);
  document.getElementById("bodyOverallScore").textContent = score.toFixed(1);
  document.getElementById("bodyPotentialScore").textContent = pot.toFixed(1);
  document.getElementById("bodyPotentialDelta").textContent = delta > 0 ? `+${delta.toFixed(1)} TIỀM NĂNG` : "TIỀM NĂNG";
  document.getElementById("bodyPotentialNote").textContent = data.potential_note || "";
  document.getElementById("bodyPhotoNote").textContent = data.photo_quality_note || "";

  // Summary KPIs
  const statsEl = document.getElementById("bodySummaryStats");
  statsEl.innerHTML = `
    <div class="body-kpi-card">
      <div class="body-kpi-lbl">% Mỡ ước tính</div>
      <div class="body-kpi-val">${_escHtml(data.estimated_body_fat_pct || "—")}</div>
      <div class="body-kpi-sub">${_escHtml(data.body_fat_category || "Mốc tối ưu Nam: 10–12%")}</div>
    </div>
    <div class="body-kpi-card">
      <div class="body-kpi-lbl">Tỉ lệ V-Taper</div>
      <div class="body-kpi-val" style="font-size:1.02rem">${_escHtml(data.v_taper_rating || "—")}</div>
      <div class="body-kpi-sub">${_escHtml(data.somatotype_frame || "")}</div>
    </div>
    <div class="body-kpi-card">
      <div class="body-kpi-lbl">Chỉ số cơ bản</div>
      <div class="body-kpi-val">BMI ${Number(data.bmi || 0).toFixed(1)}</div>
      <div class="body-kpi-sub">${_escHtml(data.height_cm || "-")} cm • ${_escHtml(data.weight_kg || "-")} kg</div>
    </div>
  `;

  // 5 Categories
  const catGrid = document.getElementById("bodyCategoryGrid");
  catGrid.innerHTML = "";
  const cats = data.category_scores || {};
  Object.keys(BODY_CATEGORY_LABELS).forEach((key) => {
    const item = cats[key] || { score: 0, comment: "Chưa có dữ liệu" };
    const sc = Number(item.score || 0);
    const pct = Math.max(0, Math.min(100, sc * 10));
    const div = document.createElement("div");
    div.className = "cat-item";
    div.innerHTML = `
      <div class="cat-head">
        <strong>${BODY_CATEGORY_LABELS[key]}</strong>
        <span style="font-weight:800;color:var(--accent-2)">${sc.toFixed(1)} / 10</span>
      </div>
      <div class="bar-bg"><div class="bar-fill" style="width:${pct}%"></div></div>
      <p class="cat-desc">${_escHtml(item.comment || "")}</p>
    `;
    catGrid.appendChild(div);
  });

  // Posture findings
  const postureEl = document.getElementById("bodyPostureList");
  const findings = Array.isArray(data.posture_findings) ? data.posture_findings : [];
  if (!findings.length) {
    postureEl.innerHTML = `<p style="color:var(--muted);margin:0">Chưa phát hiện lỗi tư thế nghiêm trọng trên ảnh.</p>`;
  } else {
    postureEl.innerHTML = findings.map((f) => {
      const sev = String(f.severity || "medium").toLowerCase();
      const sevCls = sev === "high" ? "status-revoked" : (sev === "low" ? "status-bound" : "status-unused");
      return `
        <div class="body-finding-card">
          <div class="body-finding-head">
            <strong>${_escHtml(f.issue || "")}</strong>
            <span class="badge ${sevCls}">${_escHtml(sev.toUpperCase())}</span>
          </div>
          <div style="font-size:0.83rem;color:var(--muted);margin-bottom:6px">${_escHtml(f.evidence || "")}</div>
          <div style="font-size:0.84rem;color:#86efac"><strong>Khắc phục:</strong> ${_escHtml(f.fix || "")}</div>
        </div>
      `;
    }).join("");
  }

  // Weak muscle groups
  const weakEl = document.getElementById("bodyWeakPointsList");
  const weaks = Array.isArray(data.weak_points) ? data.weak_points : [];
  if (!weaks.length) {
    weakEl.innerHTML = `<p style="color:var(--muted);margin:0">Các nhóm cơ tương đối cân đối.</p>`;
  } else {
    weakEl.innerHTML = weaks.map((w) => `
      <div class="body-finding-card">
        <strong>${_escHtml(w.muscle_group || "")}</strong>
        <div style="font-size:0.83rem;color:var(--muted);margin:4px 0 6px">${_escHtml(w.reason || "")}</div>
        ${Array.isArray(w.priority_exercises) && w.priority_exercises.length
          ? `<div style="display:flex;flex-wrap:wrap;gap:6px">${w.priority_exercises.map((ex) => `<span class="pill">${_escHtml(ex)}</span>`).join("")}</div>`
          : ""}
      </div>
    `).join("");
  }

  // Nutrition targets
  const nutEl = document.getElementById("bodyNutritionBox");
  const nut = data.nutrition_targets || {};
  nutEl.innerHTML = `
    <div class="body-kpi-card">
      <div class="body-kpi-lbl">Giai đoạn</div>
      <div class="body-kpi-val" style="font-size:1rem">${_escHtml(nut.phase || "—")}</div>
      <div class="body-kpi-sub">${_escHtml(nut.calories_note || "")}</div>
    </div>
    <div class="body-kpi-card">
      <div class="body-kpi-lbl">Protein mục tiêu</div>
      <div class="body-kpi-val" style="font-size:1rem">${_escHtml(nut.protein_g_note || "1.6–1.8 g/kg")}</div>
      <div class="body-kpi-sub">Ưu tiên đạm sạch từ thực phẩm tự nhiên</div>
    </div>
    <div class="body-kpi-card">
      <div class="body-kpi-lbl">Nước & Giấc ngủ</div>
      <div class="body-kpi-val" style="font-size:1rem">Phục hồi cơ</div>
      <div class="body-kpi-sub">${_escHtml(nut.hydration_sleep_note || "")}</div>
    </div>
  `;

  // Roadmap 8-12 weeks
  const roadEl = document.getElementById("bodyRoadmapGrid");
  const road = data.roadmap_8_12_weeks || {};
  const cols = [
    { title: "Tuần 1 – 4 (Nền tảng & Tư thế)", items: road.phase_1_4w || [] },
    { title: "Tuần 5 – 8 (Tăng tạ & V-Taper)", items: road.phase_5_8w || [] },
    { title: "Tuần 9 – 12 (Siết nét & Tối ưu)", items: road.phase_9_12w || [] },
  ];
  roadEl.innerHTML = cols.map((c) => `
    <div class="plan-col">
      <h3>${c.title}</h3>
      <ul>${c.items.map((x) => `<li>${_escHtml(x)}</li>`).join("")}</ul>
    </div>
  `).join("");

  // Safety notes
  const safetyEl = document.getElementById("bodySafetyNotes");
  const notes = Array.isArray(data.safety_notes) ? data.safety_notes : [];
  if (notes.length) {
    safetyEl.style.display = "block";
    safetyEl.innerHTML = `<strong>Lưu ý an toàn tập luyện & sức khỏe:</strong><ul>${notes.map((n) => `<li>${_escHtml(n)}</li>`).join("")}</ul>`;
  } else {
    safetyEl.style.display = "none";
  }
}

document.getElementById("bodyAnalyzeForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const errBox = document.getElementById("bodyErrorBox");
  const btn = document.getElementById("bodySubmitBtn");
  errBox.style.display = "none";
  if (!bodyFrontFileObj) {
    errBox.textContent = "Vui lòng tải ít nhất 1 ảnh vóc dáng góc thẳng để AI phân tích.";
    errBox.style.display = "block";
    return;
  }
  btn.disabled = true;
  btn.textContent = "Gemini đang phân tích hình thể & tư thế...";
  try {
    const fd = new FormData();
    fd.append("front_image", bodyFrontFileObj, "body_front.jpg");
    if (bodySideFileObj) fd.append("side_image", bodySideFileObj, "body_side.jpg");
    fd.append("age", document.getElementById("bodyAgeInput").value || "19");
    fd.append("gender", document.getElementById("bodyGenderInput").value || "nam");
    fd.append("height_cm", document.getElementById("bodyHeightInput").value || "172");
    fd.append("weight_kg", document.getElementById("bodyWeightInput").value || "65");
    fd.append("training_env", document.getElementById("bodyEnvInput").value || "gym");
    fd.append("days_per_week", document.getElementById("bodyDaysInput").value || "4");
    fd.append("goal", document.getElementById("bodyGoalInput").value.trim() || "Tăng cơ V-taper");

    const res = await fetch("/api/body/analyze", { method: "POST", body: fd });
    const data = await parseApiResponse(res, "Không thể phân tích ảnh Body");
    if (data.quota && currentSession && currentSession.role === "guest") {
      currentSession.used_scans = data.quota.used_scans;
      currentSession.max_scans = data.quota.max_scans;
      currentSession.remaining_scans = data.quota.remaining_scans;
      updateSessionHeader(currentSession);
    }
    renderBodyResults(data);
    document.getElementById("bodyResults")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    errBox.textContent = err.message;
    errBox.style.display = "block";
  } finally {
    btn.disabled = false;
    btn.textContent = "Phân tích Hình thể & Lộ trình bằng Gemini";
  }
});

document.getElementById("syncBodyHabitsBtn")?.addEventListener("click", async (ev) => {
  if (!latestBodyResult?.scan_id) return;
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const res = await fetch(`/api/habits/from-body-scan/${latestBodyResult.scan_id}`, { method: "POST" });
    const data = await parseApiResponse(res, "Không thể đồng bộ lộ trình Body");
    btn.textContent = `Đã thêm ${data.added} mục vào Checklist!`;
    setTimeout(() => { btn.textContent = "+ Đưa lộ trình Body vào Checklist"; btn.disabled = false; }, 2200);
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
  }
});

// ==================== BODY CALCULATOR (0 API, INSTANT) ====================
const CALC_STORAGE_KEY = "mog_body_calc_v1";
let _latestCalcHabits = [];

function computeBodyCalculator(save = true) {
  const gender = document.getElementById("calcGender")?.value || "nam";
  const age = Math.max(12, Math.min(85, Number(document.getElementById("calcAge")?.value || 19)));
  const height = Math.max(120, Math.min(225, Number(document.getElementById("calcHeight")?.value || 172)));
  const weight = Math.max(30, Math.min(200, Number(document.getElementById("calcWeight")?.value || 65)));
  const activity = Number(document.getElementById("calcActivity")?.value || 1.55);
  const goal = document.getElementById("calcGoal")?.value || "recomp";
  const unknownTape = Boolean(document.getElementById("calcUnknownTape")?.checked);

  const rawNeck = (document.getElementById("calcNeck")?.value ?? "").trim();
  const rawWaist = (document.getElementById("calcWaist")?.value ?? "").trim();
  const rawHip = (document.getElementById("calcHip")?.value ?? "").trim();
  const neck = rawNeck !== "" ? Number(rawNeck) : null;
  const waist = rawWaist !== "" ? Number(rawWaist) : null;
  const hip = rawHip !== "" ? Number(rawHip) : null;

  const hipWrap = document.getElementById("calcHipWrap");
  if (hipWrap) hipWrap.style.display = gender === "nu" ? "block" : "none";
  const tapeFields = document.getElementById("calcTapeFields");
  if (tapeFields) tapeFields.classList.toggle("tape-disabled", unknownTape);

  if (save) {
    try {
      localStorage.setItem(
        CALC_STORAGE_KEY,
        JSON.stringify({ gender, age, height, weight, activity, goal, neck: rawNeck, waist: rawWaist, hip: rawHip, unknownTape })
      );
    } catch {}
  }

  const bmi = weight / ((height / 100) ** 2);
  let bmiNote = "Cân đối";
  if (bmi < 18.5) bmiNote = "Thiếu cân — ưu tiên tăng cơ sạch";
  else if (bmi >= 25) bmiNote = "Thừa cân — ưu tiên giảm mỡ";
  else if (bmi >= 23) bmiNote = "Hơi cao (chuẩn châu Á)";

  // US Navy Body Fat % or BMI+Age fallback when tape measurements are unknown
  let bfPct = null;
  let bfMethodLabel = "% Mỡ (US Navy)";
  let bfIsEstimate = false;
  if (!unknownTape) {
    if (gender === "nam" && neck && waist && waist > neck) {
      bfPct = 495 / (1.0324 - 0.19077 * Math.log10(waist - neck) + 0.15456 * Math.log10(height)) - 450;
    } else if (gender === "nu" && neck && waist && hip && waist + hip > neck) {
      bfPct = 495 / (1.29579 - 0.35004 * Math.log10(waist + hip - neck) + 0.221 * Math.log10(height)) - 450;
    }
  }
  if (bfPct === null) {
    bfIsEstimate = true;
    bfMethodLabel = "% Mỡ ước tính (BMI)";
    const sexVal = gender === "nam" ? 1 : 0;
    bfPct = 1.2 * bmi + 0.23 * age - 10.8 * sexVal - 5.4;
  }
  bfPct = Math.max(5, Math.min(50, bfPct));

  let bfStatus = "";
  if (gender === "nam") {
    if (bfPct <= 12.5) bfStatus = "Đạt chuẩn nét (10–12% theo tài liệu)";
    else if (bfPct <= 15.5) bfStatus = "Khá gọn — có thể Recomp/siết nhẹ";
    else bfStatus = "Trên 15–16% — nên giảm mỡ để sắc nét mặt & body";
  } else {
    if (bfPct <= 22) bfStatus = "Chuẩn gọn & săn chắc (18–22%)";
    else if (bfPct <= 26) bfStatus = "Trung bình — nên Recomp";
    else bfStatus = "Nên thâm hụt nhẹ kết hợp tập kháng lực";
  }
  if (bfIsEstimate) {
    bfStatus = `Ước tính sơ bộ (chưa đo thước dây). ${bfStatus}`;
  }

  // Mifflin-St Jeor BMR & TDEE
  const bmr = 10 * weight + 6.25 * height - 5 * age + (gender === "nam" ? 5 : -161);
  const tdee = bmr * activity;
  const adj = goal === "cut" ? (age < 18 ? -200 : -400) : (goal === "bulk" ? 250 : -150);
  const targetKcal = Math.max(1350, Math.round(tdee + adj));

  // Macros grounded in 1.6-1.8 g/kg protein from user's docs
  const proteinMin = Math.round(weight * 1.6);
  const proteinMax = Math.round(weight * 1.8);
  const proteinMid = Math.round(weight * 1.7);
  const fatG = Math.round(weight * 0.85);
  const carbG = Math.max(80, Math.round((targetKcal - proteinMid * 4 - fatG * 9) / 4));
  const waterL = (weight * 0.038).toFixed(1);
  const sleepGoal = age < 18 ? "8–10 giờ/đêm (dưới 18t)" : "7–9 giờ/đêm (22h–23h30)";

  _latestCalcHabits = [
    `[Dinh dưỡng] Ăn đủ ${proteinMin}–${proteinMax}g Protein/ngày (~${targetKcal} kcal)`,
    `[Dinh dưỡng] Uống đủ ${waterL}L nước sạch & dừng ăn trước ngủ 2–3h`,
    `[Phục hồi] Ngủ đủ ${sleepGoal} và đi bộ 10–15 phút sau bữa ăn`,
  ];

  const out = document.getElementById("calcResultsArea");
  if (!out) return;
  out.innerHTML = `
    <div class="body-kpi-grid">
      <div class="body-kpi-card">
        <div class="body-kpi-lbl">Calo mục tiêu / ngày</div>
        <div class="body-kpi-val">${targetKcal} kcal</div>
        <div class="body-kpi-sub">BMR: ${Math.round(bmr)} • TDEE: ${Math.round(tdee)} kcal</div>
      </div>
      <div class="body-kpi-card">
        <div class="body-kpi-lbl">${bfMethodLabel}</div>
        <div class="body-kpi-val">${bfIsEstimate ? "~" : ""}${bfPct.toFixed(1)}%</div>
        <div class="body-kpi-sub">${bfStatus}</div>
        ${bfIsEstimate ? `<button type="button" class="btn-sec btn-xs" style="margin-top:8px" onclick="switchBodySubtab('ai')">📸 Chấm % mỡ chính xác bằng ảnh AI</button>` : ""}
      </div>
      <div class="body-kpi-card">
        <div class="body-kpi-lbl">Protein (1.6–1.8 g/kg)</div>
        <div class="body-kpi-val">${proteinMin}–${proteinMax} g</div>
        <div class="body-kpi-sub">Carb ~${carbG}g • Fat ~${fatG}g / ngày</div>
      </div>
      <div class="body-kpi-card">
        <div class="body-kpi-lbl">BMI & Phục hồi</div>
        <div class="body-kpi-val">BMI ${bmi.toFixed(1)}</div>
        <div class="body-kpi-sub">${bmiNote} • Nước ${waterL}L • Ngủ ${sleepGoal}</div>
      </div>
    </div>
    ${age < 18 ? `<div class="protocol-age-notice" style="margin-top:12px">⚠️ Bạn đang dưới 18 tuổi: hệ thống đã tự động giới hạn mức thâm hụt nhẹ tối đa -200 kcal để không ảnh hưởng phát triển chiều cao & nội tiết. Ưu tiên ăn đủ đạm và ngủ 8–10h/đêm.</div>` : ""}
  `;
}

["calcGender", "calcAge", "calcHeight", "calcWeight", "calcActivity", "calcGoal", "calcNeck", "calcWaist", "calcHip", "calcUnknownTape"].forEach((id) => {
  const el = document.getElementById(id);
  el?.addEventListener("input", () => computeBodyCalculator(true));
  el?.addEventListener("change", () => computeBodyCalculator(true));
});

document.getElementById("syncCalcHabitsBtn")?.addEventListener("click", async (ev) => {
  if (!_latestCalcHabits.length) computeBodyCalculator(false);
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const res = await fetch("/api/habits/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: _latestCalcHabits, phase: "7d" }),
    });
    const data = await parseApiResponse(res, "Không thể thêm vào Checklist");
    btn.textContent = `Đã thêm ${data.added} mục vào Checklist!`;
    setTimeout(() => { btn.textContent = "+ Đưa mục tiêu dinh dưỡng vào Checklist"; btn.disabled = false; }, 2200);
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
  }
});

// ==================== WORKOUT & POSTURE PLANNER (0 API, USER-EDITABLE) ====================
const WK_STORAGE_KEY = "mog_body_custom_workout_v1";
let _latestWorkoutHabits = [];
let _wkEditMode = false;
let _wkState = null;

function getDefaultWorkoutTemplate(env, days, posture) {
  const postureDrills = {
    apt: [
      "Glute Bridge / Hip Thrust giữ đỉnh 2s: 3×15 (sửa APT võng lưng)",
      "Dead Bug thở chậm ép thắt lưng sát sàn: 3×12/bên",
      "Giãn cơ gập hông (Hip Flexor Stretch): 2×45s/bên",
      "Tibialis Raises tựa tường: 3×20 (tăng ổn định cổ chân & khớp gối)",
    ],
    upper: [
      "Face Pull / Band Pull-Apart xoay ngoài vai: 3×15 (chống vai gù)",
      "Wall Angels trượt tay sát tường: 3×12 (mở ngực, thẳng lưng trên)",
      "Chin Tucks cằm thu ngang 5s: 3×12 (sửa cổ rùa Forward Head)",
    ],
  };
  const selectedPosture = posture === "apt"
    ? [...postureDrills.apt]
    : posture === "upper"
      ? [...postureDrills.upper]
      : [postureDrills.apt[0], postureDrills.apt[1], postureDrills.upper[0], postureDrills.upper[1], postureDrills.apt[3]];

  const gymSplits = {
    3: [
      { day: "Buổi 1 — Full Body A (Ưu tiên Vai & Lưng xô)", ex: ["Incline Dumbbell Press: 4×8–10", "Weighted Pull-Up / Lat Pulldown: 4×8–10", "Cable Lateral Raise (Vai giữa V-taper): 4×12–15", "Romanian Deadlift: 3×10", "Hanging Leg Raise: 3×12"] },
      { day: "Buổi 2 — Full Body B (Độ dày lưng & Chân)", ex: ["Overhead Press (Tạ đơn/Đòn): 4×8–10", "Chest-Supported Row: 4×10–12", "Barbell / Goblet Squat: 4×8–10", "Dumbbell Lateral Raise: 4×15", "Hammer Curl + Triceps Pushdown: 3×12"] },
      { day: "Buổi 3 — Full Body C (Khung vai & Cân đối)", ex: ["Weighted Dip / Flat Dumbbell Press: 3×10", "Wide-Grip Lat Pulldown: 4×10–12", "Rear Delt Fly (Vai sau): 4×15", "Bulgarian Split Squat: 3×10/chân", "Plank siết mông & bụng: 3×45s"] },
    ],
    4: [
      { day: "Buổi 1 — Upper A (V-Taper: Ngực trên & Vai giữa)", ex: ["Incline Dumbbell Press: 4×8–10", "Wide-Grip Pull-Up / Lat Pulldown: 4×8–10", "Cable Lateral Raise: 4×12–15", "Seated Cable Row: 3×10–12", "Face Pull: 3×15"] },
      { day: "Buổi 2 — Lower A (Chân, Mông & Core)", ex: ["Squat / Leg Press: 4×8–10", "Romanian Deadlift: 3×10", "Walking Lunges: 3×12/chân", "Standing Calf Raise + Tibialis Raise: 3×15–20", "Dead Bug / Cable Crunch: 3×15"] },
      { day: "Buổi 3 — Upper B (Độ rộng xô & Tay)", ex: ["Overhead Dumbbell Press: 4×8–10", "Chest-Supported Row: 4×10", "Dumbbell Lateral Raise: 4×15", "Incline Curl + Overhead Triceps Ext: 3×12", "Rear Delt Fly: 3×15"] },
      { day: "Buổi 4 — Lower B + Cardio giảm Bloat", ex: ["Hip Thrust / Glute Bridge: 4×10–12", "Bulgarian Split Squat: 3×10/chân", "Leg Curl: 3×12", "Đi bộ dốc Incline Walk (12% / 4.5 km/h): 20 phút"] },
    ],
    5: [
      { day: "Buổi 1 — Push (Ngực trên, Vai giữa, Tay sau)", ex: ["Incline Dumbbell Press: 4×8–10", "Overhead Press: 3×8–10", "Cable Lateral Raise: 4×15", "Cable Fly: 3×12", "Triceps Pushdown: 3×12"] },
      { day: "Buổi 2 — Pull (Xô rộng, Vai sau, Tay trước)", ex: ["Pull-Up / Lat Pulldown: 4×8–10", "Chest-Supported Row: 4×10", "Face Pull / Rear Delt Fly: 4×15", "Incline Dumbbell Curl: 3×12", "Hammer Curl: 3×12"] },
      { day: "Buổi 3 — Legs (Chân & Sửa APT)", ex: ["Squat / Hack Squat: 4×8–10", "Romanian Deadlift: 3×10", "Hip Thrust: 3×12", "Tibialis Raise + Calf Raise: 3×20", "Hanging Leg Raise: 3×12"] },
      { day: "Buổi 4 — Upper V-Taper (Tối ưu Vai & Xô)", ex: ["Dumbbell Lateral Raise: 5×12–15", "Wide-Grip Lat Pulldown: 4×10", "Incline Machine Press: 3×10", "Rear Delt Cable Fly: 3×15"] },
      { day: "Buổi 5 — Lower nhẹ + Cardio & Tư thế", ex: ["Bulgarian Split Squat: 3×10/chân", "Glute Bridge: 3×15", "Plank & Dead Bug: 3×45s", "Incline Walk / Zone 2 Cardio: 25 phút"] },
    ],
  };

  const homeSplits = {
    3: [
      { day: "Buổi 1 — Full Body A (Tại nhà)", ex: ["Decline / Pike Push-Up (Ngực trên & Vai): 4×10–15", "Pull-Up (xà đơn) hoặc Dumbbell Row: 4×10–12", "Dumbbell Lateral Raise (hoặc bình nước): 4×15", "Bulgarian Split Squat: 3×12/chân", "Dead Bug: 3×12/bên"] },
      { day: "Buổi 2 — Full Body B (Tại nhà)", ex: ["Push-Up chậm kiểm soát: 4×15", "Inverted Row / Bent-Over DB Row: 4×12", "Rear Delt Raise cúi người: 4×15", "Glute Bridge 1 chân: 3×12/bên", "Plank siết bụng: 3×45s"] },
      { day: "Buổi 3 — Full Body C + Cardio", ex: ["Pike Push-Up / DB Shoulder Press: 4×10–12", "Pull-Up / Towel Row: 4×10", "Lateral Raise: 4×15", "Squat nhảy nhẹ / Lunges: 3×15", "Đi bộ nhanh ngoài trời: 20 phút"] },
    ],
    4: [
      { day: "Buổi 1 — Upper A (Đẩy & Vai giữa)", ex: ["Decline Push-Up: 4×12–15", "Pike Push-Up / DB Overhead Press: 4×10", "Dumbbell Lateral Raise: 4×15", "Diamond Push-Up: 3×12"] },
      { day: "Buổi 2 — Lower A (Chân & APT)", ex: ["Bulgarian Split Squat: 4×12/chân", "Single-Leg RDL: 3×12/chân", "Glute Bridge giữ 2s: 4×15", "Tibialis Raise tựa tường: 3×20"] },
      { day: "Buổi 3 — Upper B (Kéo & Vai sau)", ex: ["Pull-Up / DB Bent-Over Row: 4×10–12", "Rear Delt Fly cúi người: 4×15", "Superman Hold (Lưng dưới & giữa): 3×30s", "Bicep Curl tạ đơn / dây kháng lực: 3×12"] },
      { day: "Buổi 4 — Core + Zone 2 Cardio", ex: ["Hollow Body / Dead Bug: 4×12", "Side Plank: 3×30s/bên", "Wall Angels + Chin Tucks: 3×12", "Đi bộ nhanh / Chạy nhẹ: 25 phút"] },
    ],
    5: [
      { day: "Buổi 1 — Push (Tại nhà)", ex: ["Decline Push-Up: 4×12", "Pike Push-Up: 4×10", "Lateral Raise: 4×15", "Bench Dip: 3×12"] },
      { day: "Buổi 2 — Pull (Tại nhà)", ex: ["Pull-Up / DB Row: 4×10–12", "Rear Delt Raise: 4×15", "Band Pull-Apart / Wall Angels: 3×15", "Hammer Curl: 3×12"] },
      { day: "Buổi 3 — Legs & APT", ex: ["Bulgarian Split Squat: 4×12/chân", "Glute Bridge: 4×15", "Calf + Tibialis Raise: 3×20", "Dead Bug: 3×12"] },
      { day: "Buổi 4 — V-Taper Vai & Xô", ex: ["Lateral Raise: 5×15", "Pull-Up / Inverted Row: 4×10", "Push-Up chậm: 3×15", "Rear Delt Fly: 3×15"] },
      { day: "Buổi 5 — Cardio & Phục hồi tư thế", ex: ["Hip Flexor Stretch: 3×45s/bên", "Chin Tucks + Wall Angels: 3×12", "Đi bộ nhanh 30 phút giảm tích nước"] },
    ],
  };

  const base = (env === "gym" ? gymSplits : homeSplits)[days] || gymSplits[4];
  return {
    env,
    days,
    posture,
    isCustom: false,
    plan: base.map((d) => ({ day: d.day, ex: [...d.ex] })),
    postureList: selectedPosture,
  };
}

function saveWorkoutState() {
  if (!_wkState) return;
  try {
    localStorage.setItem(WK_STORAGE_KEY, JSON.stringify(_wkState));
  } catch {}
}

function refreshWorkoutHabitsAndToolbar() {
  if (!_wkState) return;
  const envName = _wkState.env === "gym" ? "Gym" : "Tại nhà";
  const firstPosture = (_wkState.postureList[0] || "Bổ trợ tư thế").split(":")[0];
  _latestWorkoutHabits = [
    `[Tập luyện] Hoàn thành ${_wkState.plan.length} buổi/tuần (${envName}): ${_wkState.plan.map((d) => d.day.split("—")[0].trim()).join(", ")}`,
    `[Tư thế] Tập 10 phút bài bổ trợ cuối buổi: ${firstPosture}`,
    `[Vận động] Đi bộ 8.000–10.000 bước/ngày để giảm mỡ & bloat`,
  ];
  const editBtn = document.getElementById("toggleWkEditBtn");
  const addDayBtn = document.getElementById("addWkDayBtn");
  const resetBtn = document.getElementById("resetWkPlanBtn");
  const badge = document.getElementById("wkCustomBadge");
  if (editBtn) editBtn.textContent = _wkEditMode ? "✅ Xong chỉnh sửa" : "✏️ Tùy chỉnh lịch tập";
  if (addDayBtn) addDayBtn.style.display = _wkEditMode ? "inline-flex" : "none";
  if (resetBtn) resetBtn.style.display = (_wkState.isCustom || _wkEditMode) ? "inline-flex" : "none";
  if (badge) badge.style.display = _wkState.isCustom ? "inline-block" : "none";
}

function renderWorkoutPlan() {
  if (!_wkState) return;
  refreshWorkoutHabitsAndToolbar();
  const out = document.getElementById("workoutPlanOutput");
  if (!out) return;

  if (!_wkEditMode) {
    out.innerHTML = `
      <div class="body-wk-grid">
        ${_wkState.plan.map((d) => `
          <div class="body-wk-day">
            <h4>${_escHtml(d.day)}</h4>
            <ul class="body-wk-ex-list">${d.ex.map((x) => `<li>${_escHtml(x)}</li>`).join("")}</ul>
          </div>
        `).join("")}
        <div class="body-wk-day" style="border-color:rgba(34,197,94,0.38)">
          <h4 style="color:#86efac">✨ Bổ trợ Tư thế & Khớp (10 phút cuối buổi)</h4>
          <ul class="body-wk-ex-list">${_wkState.postureList.map((x) => `<li>${_escHtml(x)}</li>`).join("")}</ul>
        </div>
      </div>
    `;
    return;
  }

  // Editable mode
  const grid = document.createElement("div");
  grid.className = "body-wk-grid";

  _wkState.plan.forEach((d, dayIdx) => {
    const card = document.createElement("div");
    card.className = "body-wk-day";
    card.innerHTML = `
      <div class="wk-day-head-edit">
        <input type="text" class="wk-day-title-input" value="${_escHtml(d.day)}" placeholder="Tên buổi tập..." />
        <button type="button" class="wk-icon-btn wk-del-day" title="Xóa buổi này">🗑</button>
      </div>
      <div class="wk-ex-container"></div>
      <div class="wk-add-ex-row">
        <input type="text" class="wk-new-ex-input" placeholder="Thêm bài (vd: Bench Press: 4×8)..." />
        <button type="button" class="btn-sec btn-xs wk-add-ex-btn">+ Thêm</button>
      </div>
    `;
    card.querySelector(".wk-day-title-input").addEventListener("input", (ev) => {
      _wkState.plan[dayIdx].day = ev.target.value;
      _wkState.isCustom = true;
      saveWorkoutState();
      refreshWorkoutHabitsAndToolbar();
    });
    card.querySelector(".wk-del-day").addEventListener("click", () => {
      if (_wkState.plan.length <= 1) return;
      _wkState.plan.splice(dayIdx, 1);
      _wkState.isCustom = true;
      saveWorkoutState();
      renderWorkoutPlan();
    });

    const exContainer = card.querySelector(".wk-ex-container");
    d.ex.forEach((exText, exIdx) => {
      const row = document.createElement("div");
      row.className = "wk-ex-edit-row";
      row.innerHTML = `
        <input type="text" class="wk-ex-input" value="${_escHtml(exText)}" />
        <button type="button" class="wk-icon-btn" title="Xóa bài">✕</button>
      `;
      row.querySelector(".wk-ex-input").addEventListener("input", (ev) => {
        _wkState.plan[dayIdx].ex[exIdx] = ev.target.value;
        _wkState.isCustom = true;
        saveWorkoutState();
      });
      row.querySelector(".wk-icon-btn").addEventListener("click", () => {
        _wkState.plan[dayIdx].ex.splice(exIdx, 1);
        _wkState.isCustom = true;
        saveWorkoutState();
        renderWorkoutPlan();
      });
      exContainer.appendChild(row);
    });

    const newExInput = card.querySelector(".wk-new-ex-input");
    const addExAction = () => {
      const val = newExInput.value.trim();
      if (!val) return;
      _wkState.plan[dayIdx].ex.push(val);
      _wkState.isCustom = true;
      saveWorkoutState();
      renderWorkoutPlan();
    };
    card.querySelector(".wk-add-ex-btn").addEventListener("click", addExAction);
    newExInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); addExAction(); }
    });
    grid.appendChild(card);
  });

  // Editable Posture Finisher card
  const pCard = document.createElement("div");
  pCard.className = "body-wk-day";
  pCard.style.borderColor = "rgba(34,197,94,0.38)";
  pCard.innerHTML = `
    <h4 style="color:#86efac">✨ Bổ trợ Tư thế & Khớp (Tùy chỉnh)</h4>
    <div class="wk-posture-container"></div>
    <div class="wk-add-ex-row">
      <input type="text" class="wk-new-posture-input" placeholder="Thêm bài bổ trợ tư thế..." />
      <button type="button" class="btn-sec btn-xs wk-add-posture-btn">+ Thêm</button>
    </div>
  `;
  const pContainer = pCard.querySelector(".wk-posture-container");
  _wkState.postureList.forEach((pText, pIdx) => {
    const row = document.createElement("div");
    row.className = "wk-ex-edit-row";
    row.innerHTML = `
      <input type="text" class="wk-ex-input" value="${_escHtml(pText)}" />
      <button type="button" class="wk-icon-btn" title="Xóa bài">✕</button>
    `;
    row.querySelector(".wk-ex-input").addEventListener("input", (ev) => {
      _wkState.postureList[pIdx] = ev.target.value;
      _wkState.isCustom = true;
      saveWorkoutState();
      refreshWorkoutHabitsAndToolbar();
    });
    row.querySelector(".wk-icon-btn").addEventListener("click", () => {
      _wkState.postureList.splice(pIdx, 1);
      _wkState.isCustom = true;
      saveWorkoutState();
      renderWorkoutPlan();
    });
    pContainer.appendChild(row);
  });
  const newPInput = pCard.querySelector(".wk-new-posture-input");
  const addPAction = () => {
    const val = newPInput.value.trim();
    if (!val) return;
    _wkState.postureList.push(val);
    _wkState.isCustom = true;
    saveWorkoutState();
    renderWorkoutPlan();
  };
  pCard.querySelector(".wk-add-posture-btn").addEventListener("click", addPAction);
  newPInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); addPAction(); }
  });
  grid.appendChild(pCard);

  out.innerHTML = "";
  out.appendChild(grid);
}

function buildWorkoutPlan(forceReset = false) {
  const env = document.getElementById("wkEnv")?.value || "gym";
  const days = Number(document.getElementById("wkDays")?.value || 4);
  const posture = document.getElementById("wkPosture")?.value || "all";
  if (!forceReset && !_wkState) {
    try {
      const saved = JSON.parse(localStorage.getItem(WK_STORAGE_KEY) || "null");
      if (saved && Array.isArray(saved.plan) && saved.plan.length) {
        _wkState = saved;
        if (saved.env && document.getElementById("wkEnv")) document.getElementById("wkEnv").value = saved.env;
        if (saved.days && document.getElementById("wkDays")) document.getElementById("wkDays").value = String(saved.days);
        if (saved.posture && document.getElementById("wkPosture")) document.getElementById("wkPosture").value = saved.posture;
        renderWorkoutPlan();
        return;
      }
    } catch {}
  }
  _wkState = getDefaultWorkoutTemplate(env, days, posture);
  if (forceReset) saveWorkoutState();
  renderWorkoutPlan();
}

["wkEnv", "wkDays", "wkPosture"].forEach((id) => {
  document.getElementById(id)?.addEventListener("change", () => {
    if (_wkState?.isCustom && !confirm("Đổi mẫu lịch tập sẽ thay thế các chỉnh sửa hiện tại bằng lịch mẫu mới. Tiếp tục?")) {
      document.getElementById("wkEnv").value = _wkState.env;
      document.getElementById("wkDays").value = String(_wkState.days);
      document.getElementById("wkPosture").value = _wkState.posture;
      return;
    }
    buildWorkoutPlan(true);
  });
});

document.getElementById("toggleWkEditBtn")?.addEventListener("click", () => {
  _wkEditMode = !_wkEditMode;
  renderWorkoutPlan();
});

document.getElementById("addWkDayBtn")?.addEventListener("click", () => {
  if (!_wkState) buildWorkoutPlan(false);
  const nextNum = _wkState.plan.length + 1;
  _wkState.plan.push({ day: `Buổi ${nextNum} — Tùy chỉnh`, ex: ["Thêm bài tập của bạn: 3×12"] });
  _wkState.isCustom = true;
  saveWorkoutState();
  renderWorkoutPlan();
});

document.getElementById("resetWkPlanBtn")?.addEventListener("click", () => {
  if (!confirm("Khôi phục lại lịch tập mẫu gợi ý mặc định?")) return;
  _wkEditMode = false;
  buildWorkoutPlan(true);
});

document.getElementById("syncWorkoutHabitsBtn")?.addEventListener("click", async (ev) => {
  if (!_latestWorkoutHabits.length) buildWorkoutPlan(false);
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const res = await fetch("/api/habits/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: _latestWorkoutHabits, phase: "30d" }),
    });
    const data = await parseApiResponse(res, "Không thể đưa lịch tập vào Checklist");
    btn.textContent = `Đã thêm ${data.added} mục vào Checklist!`;
    setTimeout(() => { btn.textContent = "+ Đưa lịch tập tuần này vào Checklist"; btn.disabled = false; }, 2200);
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
  }
});

// ==================== BODY HISTORY (SEPARATE FROM FACE HISTORY) ====================
async function loadBodyHistory() {
  const listEl = document.getElementById("bodyHistoryList");
  if (!listEl) return;
  listEl.innerHTML = `<p style="color:var(--muted);margin:0">Đang tải lịch sử phân tích Body...</p>`;
  try {
    const res = await fetch("/api/body/scans");
    const items = await parseApiResponse(res, "Không tải được lịch sử Body");
    if (!items.length) {
      listEl.innerHTML = `<p style="color:var(--muted);margin:0">Chưa có lần chấm ảnh Body nào. Hãy sang mục <strong>📸 Chấm Body AI</strong> để bắt đầu.</p>`;
      return;
    }
    listEl.innerHTML = "";
    items.forEach((it) => {
      const row = document.createElement("div");
      row.className = "history-row";
      row.innerHTML = `
        <div>
          <div>
            <strong>${Number(it.overall_score || 0).toFixed(1)} / 10</strong>
            <span style="color:#86efac;font-size:0.84rem;margin-left:6px">Tiềm năng: ${Number(it.potential_score || 0).toFixed(1)}</span>
            <span class="pill" style="margin-left:6px">BF: ${_escHtml(it.estimated_bf_pct || "—")}</span>
          </div>
          <div style="font-size:0.8rem;color:var(--muted);margin-top:4px">
            ${(it.created_at || "").replace("T", " ")} • ${_escHtml(it.height_cm || "-")}cm / ${_escHtml(it.weight_kg || "-")}kg • ${_escHtml(it.goal || "")}
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <button type="button" class="btn-sec view-body-btn">Xem lại</button>
          <button type="button" class="btn-sec btn-danger del-body-btn">Xóa</button>
        </div>
      `;
      row.querySelector(".view-body-btn").addEventListener("click", async () => {
        try {
          const r = await fetch(`/api/body/scans/${it.id}`);
          const full = await parseApiResponse(r, "Không tải được chi tiết Body");
          renderBodyResults(full);
          switchBodySubtab("ai");
          document.getElementById("bodyResults")?.scrollIntoView({ behavior: "smooth" });
        } catch (err) {
          alert(err.message);
        }
      });
      row.querySelector(".del-body-btn").addEventListener("click", async (ev) => {
        if (!confirm("Xóa bản ghi phân tích Body này?")) return;
        ev.currentTarget.disabled = true;
        try {
          const r = await fetch(`/api/body/scans/${it.id}`, { method: "DELETE" });
          await parseApiResponse(r, "Không thể xóa bản ghi Body");
          loadBodyHistory();
        } catch (err) {
          alert(err.message);
          ev.currentTarget.disabled = false;
        }
      });
      listEl.appendChild(row);
    });
  } catch (err) {
    listEl.innerHTML = `<p style="color:#fca5a5;margin:0">${_escHtml(err.message)}</p>`;
  }
}

document.getElementById("refreshBodyHistoryBtn")?.addEventListener("click", loadBodyHistory);

function initBodyTabOnOpen() {
  if (_bodyTabInitialized) return;
  _bodyTabInitialized = true;
  try {
    const saved = JSON.parse(localStorage.getItem(CALC_STORAGE_KEY) || "null");
    if (saved && typeof saved === "object") {
      if (saved.gender) document.getElementById("calcGender").value = saved.gender;
      if (saved.age) document.getElementById("calcAge").value = saved.age;
      if (saved.height) document.getElementById("calcHeight").value = saved.height;
      if (saved.weight) document.getElementById("calcWeight").value = saved.weight;
      if (saved.activity) document.getElementById("calcActivity").value = String(saved.activity);
      if (saved.goal) document.getElementById("calcGoal").value = saved.goal;
      if (saved.neck !== undefined) document.getElementById("calcNeck").value = saved.neck;
      if (saved.waist !== undefined) document.getElementById("calcWaist").value = saved.waist;
      if (saved.hip !== undefined) document.getElementById("calcHip").value = saved.hip;
      if (typeof saved.unknownTape === "boolean" && document.getElementById("calcUnknownTape")) {
        document.getElementById("calcUnknownTape").checked = saved.unknownTape;
      }
    }
  } catch {}
  syncBodyGoalChips();
  computeBodyCalculator(false);
  buildWorkoutPlan(false);
}
