const CATEGORY_LABELS = {
  posture_harmony: "Hài hòa, Vẻ đẹp riêng & Tư thế",
  skin_bloat: "Làn da, Độ gọn & Sức sống",
  eyes: "Vùng mắt & Ánh nhìn",
  jaw_lower_third: "Hàm & 1/3 mặt dưới",
  proportions_symmetry: "Tỉ lệ & Đối xứng (tham khảo)",
  nose_lips: "Mũi & Môi",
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
let faceAnalysisMode = "standard";
let bodyAnalysisMode = "standard";

// ==================== AUTH & SESSION MANAGEMENT ====================
function updateSessionHeader(sess) {
  currentSession = sess;
  const badge = document.getElementById("sessionBadge");
  const quotaBadge = document.getElementById("quotaBadge");
  const adminTabBtn = document.getElementById("adminTabBtn");

  if (!sess || !sess.authenticated) return;

  if (sess.role === "admin") {
    badge.textContent = "Quyền: Admin (Pro)";
    badge.className = "pill";
    quotaBadge.style.display = "none";
    if (adminTabBtn) adminTabBtn.style.display = "inline-flex";
  } else {
    const isPro = Boolean(sess.is_pro);
    const remFace = Number(sess.remaining_face_credits ?? 0);
    badge.textContent = isPro
      ? `👑 PRO: ${sess.label || sess.code}`
      : `Khách: ${sess.label || sess.code}`;
    badge.className = "pill";
    const rem = Number(sess.remaining_scans ?? 0);
    const maxS = Number(sess.max_scans ?? 0);
    if (isPro) {
      quotaBadge.textContent = `PRO • Còn ${rem}/${maxS} lượt`;
      quotaBadge.className = rem > 0 ? "pill ok" : "pill warn";
    } else if (remFace > 0) {
      quotaBadge.textContent = `🎟️ Còn ${remFace} lượt mặt lẻ`;
      quotaBadge.className = "pill ok";
    } else {
      quotaBadge.textContent = `Chưa mở Pro (0 lượt lẻ)`;
      quotaBadge.className = "pill warn";
    }
    quotaBadge.style.display = "inline-block";
    if (adminTabBtn) adminTabBtn.style.display = "none";
  }
  updateProAccessBanners(sess);
}

function updateProAccessBanners(sess) {
  const faceBanner = document.getElementById("faceProLockBanner");
  const bodyBanner = document.getElementById("bodyProLockBanner");
  const faceBtn = document.getElementById("submitBtn");
  const bodyBtn = document.getElementById("bodySubmitBtn");
  if (!sess || sess.role === "admin") {
    if (faceBanner) faceBanner.style.display = "none";
    if (bodyBanner) bodyBanner.style.display = "none";
    if (faceBtn) faceBtn.disabled = false;
    if (bodyBtn) bodyBtn.disabled = false;
    return;
  }

  const isPro = Boolean(sess.is_pro);
  const remFace = Number(sess.remaining_face_credits ?? 0);

  const icoCrown = `<svg class="ui-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18h18"/><path d="M4 15l2-9 6 4 6-4 2 9H4z"/></svg>`;
  const icoLock = `<svg class="ui-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
  const icoTicket = `<svg class="ui-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1.5a1.5 1.5 0 0 0 0 3V15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1.5a1.5 1.5 0 0 0 0-3V9z"/></svg>`;

  if (faceBanner) {
    if (isPro) {
      faceBanner.className = "pro-lock-banner pro-active";
      faceBanner.innerHTML = `<span class="pro-banner-head">${icoCrown}<strong>Đã mở khóa Pro</strong></span><span class="pro-banner-desc">Sử dụng đầy đủ Chấm khuôn mặt &amp; Chấm Body.</span>`;
      faceBanner.style.display = "flex";
      if (faceBtn) faceBtn.disabled = false;
    } else if (remFace > 0) {
      faceBanner.className = "pro-lock-banner pro-credits";
      faceBanner.innerHTML = `<span class="pro-banner-head">${icoTicket}<strong>Còn ${remFace} lượt Chấm mặt lẻ</strong></span><span class="pro-banner-desc">Chấm mặt ngay bằng lượt lẻ. Muốn mở Chấm Body, liên hệ Admin để mở khóa Pro.</span>`;
      faceBanner.style.display = "flex";
      if (faceBtn) faceBtn.disabled = false;
    } else {
      faceBanner.className = "pro-lock-banner";
      faceBanner.innerHTML = `<span class="pro-banner-head">${icoLock}<strong>Tính năng đang khóa</strong></span><span class="pro-banner-desc">Liên hệ Admin để mở khóa Pro (Chấm mặt &amp; Body) hoặc mua lượt chấm mặt lẻ.</span>`;
      faceBanner.style.display = "flex";
      if (faceBtn) faceBtn.disabled = true;
    }
  }

  if (bodyBanner) {
    if (isPro) {
      bodyBanner.className = "pro-lock-banner pro-active";
      bodyBanner.innerHTML = `<span class="pro-banner-head">${icoCrown}<strong>Đã mở khóa Pro</strong></span><span class="pro-banner-desc">Phân tích hình thể &amp; lộ trình tập luyện bằng AI.</span>`;
      bodyBanner.style.display = "flex";
      if (bodyBtn) bodyBtn.disabled = false;
    } else {
      bodyBanner.className = "pro-lock-banner";
      bodyBanner.innerHTML = `<span class="pro-banner-head">${icoLock}<strong>Chấm Body dành cho Pro</strong></span><span class="pro-banner-desc">Liên hệ Admin để mở khóa Pro (dùng cả Chấm mặt &amp; Chấm Body).</span>`;
      bodyBanner.style.display = "flex";
      if (bodyBtn) bodyBtn.disabled = true;
    }
  }
  syncAnalysisModePickers(sess);
}

function syncAnalysisModePickers(sess) {
  const isAdmin = sess && sess.role === "admin";
  const isPro = isAdmin || Boolean(sess && sess.is_pro);
  const remPro = isAdmin ? 9999 : Number(sess?.remaining_scans ?? 0);
  const canDeep = isPro && remPro >= 2;

  [
    { id: "faceModePicker", hintId: "faceModeHint", get: () => faceAnalysisMode, set: (v) => { faceAnalysisMode = v; } },
    { id: "bodyModePicker", hintId: "bodyModeHint", get: () => bodyAnalysisMode, set: (v) => { bodyAnalysisMode = v; } },
  ].forEach(({ id, hintId, get, set }) => {
    const wrap = document.getElementById(id);
    if (!wrap) return;
    const deepBtn = wrap.querySelector('.mode-pill-btn[data-mode="deep"]');
    const stdBtn = wrap.querySelector('.mode-pill-btn[data-mode="standard"]');
    const hintEl = document.getElementById(hintId);
    if (deepBtn) deepBtn.classList.toggle("locked", !canDeep);
    if (!canDeep && get() === "deep") {
      set("standard");
    }
    if (stdBtn) stdBtn.classList.toggle("active", get() === "standard");
    if (deepBtn) deepBtn.classList.toggle("active", get() === "deep");
    if (hintEl) {
      if (get() === "deep") {
        hintEl.textContent = "Dùng mô hình AI chuyên sâu (phân tích chi tiết tỉ lệ & lộ trình) — tốn 2 lượt mỗi lần chấm.";
      } else if (!isPro) {
        hintEl.textContent = "Nhanh, tiết kiệm — tốn 1 lượt. Chế độ Chuyên sâu (2 lượt) chỉ mở cho tài khoản Pro.";
      } else if (remPro < 2) {
        hintEl.textContent = "Nhanh, tiết kiệm — tốn 1 lượt. Cần tối thiểu 2 lượt còn lại để bật Chuyên sâu.";
      } else {
        hintEl.textContent = "Nhanh, cân bằng chi phí — tốn 1 lượt mỗi lần chấm.";
      }
    }
  });
}

function initAnalysisModePickers() {
  [
    { id: "faceModePicker", hintId: "faceModeHint", set: (v) => { faceAnalysisMode = v; } },
    { id: "bodyModePicker", hintId: "bodyModeHint", set: (v) => { bodyAnalysisMode = v; } },
  ].forEach(({ id, hintId, set }) => {
    const wrap = document.getElementById(id);
    if (!wrap) return;
    wrap.querySelectorAll(".mode-pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode === "deep" ? "deep" : "standard";
        const isAdmin = currentSession && currentSession.role === "admin";
        const isPro = isAdmin || Boolean(currentSession && currentSession.is_pro);
        const remPro = isAdmin ? 9999 : Number(currentSession?.remaining_scans ?? 0);
        if (mode === "deep" && !isPro) {
          const hintEl = document.getElementById(hintId);
          if (hintEl) hintEl.textContent = "🔒 Chế độ Chuyên sâu (2 lượt) chỉ dành cho tài khoản Pro. Liên hệ Admin để mở khóa Pro!";
          return;
        }
        if (mode === "deep" && remPro < 2) {
          const hintEl = document.getElementById(hintId);
          if (hintEl) hintEl.textContent = "⚠️ Bạn chỉ còn " + remPro + " lượt, cần ít nhất 2 lượt để dùng Chuyên sâu (hoặc chọn Tiêu chuẩn 1 lượt).";
          return;
        }
        set(mode);
        syncAnalysisModePickers(currentSession);
      });
    });
  });
}
initAnalysisModePickers();

function showAuthenticatedApp(sess) {
  document.getElementById("authGate").style.display = "none";
  document.getElementById("mainApp").style.display = "block";
  updateSessionHeader(sess);
  maybeShowWelcomeModal();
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
    if (target === "mindset" && typeof initMindsetTabOnOpen === "function") initMindsetTabOnOpen();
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
  formData.append("analysis_mode", faceAnalysisMode);

  btn.disabled = true;
  btn.textContent = "Đang đo hình học & phân tích bằng Gemini...";
  window.MogWaitExp?.start("Gemini đang đo 478 điểm mốc & chấm khuôn mặt...");

  try {
    const res = await fetch("/api/analyze", { method: "POST", body: formData });
    const data = await parseApiResponse(res, "Không thể phân tích ảnh");
    if (data.quota && currentSession && currentSession.role === "guest") {
      currentSession.used_scans = data.quota.used_scans;
      currentSession.max_scans = data.quota.max_scans;
      currentSession.remaining_scans = data.quota.remaining_scans;
      if (typeof data.quota.is_pro === "boolean") currentSession.is_pro = data.quota.is_pro;
      if (typeof data.quota.face_credits === "number") currentSession.face_credits = data.quota.face_credits;
      if (typeof data.quota.used_face_credits === "number") currentSession.used_face_credits = data.quota.used_face_credits;
      if (typeof data.quota.remaining_face_credits === "number") currentSession.remaining_face_credits = data.quota.remaining_face_credits;
      updateSessionHeader(currentSession);
    }
    renderResults(data);
    window.MogWaitExp?.finish(() => {
      document.getElementById("results")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  } catch (err) {
    window.MogWaitExp?.stop();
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

function buildFacePdfReport(data) {
  const sheet = document.getElementById("pdfReportSheet");
  if (!sheet || !data) return;

  const frontImgEl = document.getElementById("frontPreview");
  const sideImgEl = document.getElementById("sidePreview");
  const frontSrc = frontImgEl && frontImgEl.getAttribute("src") ? frontImgEl.src : "";
  const sideSrc = sideImgEl && sideImgEl.getAttribute("src") ? sideImgEl.src : "";

  const isGradable = data.photo_gradable !== false;
  const overall = Number(data.overall_score || 0);
  const potential = Number(data.potential_score || overall);
  const overallPct = Math.max(0, Math.min(100, overall * 10));
  const potPct = Math.max(0, Math.min(100, potential * 10));
  const todayStr = new Date().toLocaleDateString("vi-VN");

  const catEntries = Object.entries(data.category_scores || {});
  const catRowsHtml = catEntries.map(([key, val]) => {
    const sc = Number(val?.score || 0);
    const pct = Math.max(0, Math.min(100, sc * 10));
    const label = (CATEGORY_LABELS[key] || key).toUpperCase();
    return `
      <div class="pdf-cat-row">
        <div class="pdf-cat-name">${_escHtml(label)}</div>
        <div class="pdf-gold-track"><div class="pdf-gold-fill" style="width:${pct}%"></div></div>
        <div class="pdf-cat-val">${sc.toFixed(1)}</div>
      </div>
    `;
  }).join("");

  const m = data.landmarks_metrics || {};
  const metricChips = [];
  if (m.fwhr) metricChips.push(`fWHR: ${Number(m.fwhr).toFixed(2)}`);
  if (m.symmetry_score !== undefined) metricChips.push(`Đối xứng: ${Number(m.symmetry_score).toFixed(1)}%`);
  if (m.canthal_tilt_deg !== undefined) metricChips.push(`Canthal Tilt: ${Number(m.canthal_tilt_deg).toFixed(1)}°`);
  if (m.midface_ratio) metricChips.push(`Midface: ${Number(m.midface_ratio).toFixed(2)}`);
  if (m.esr) metricChips.push(`ESR: ${Number(m.esr).toFixed(2)}`);
  if (m.jaw_to_cheek_ratio) metricChips.push(`Hàm / Gò má: ${Number(m.jaw_to_cheek_ratio).toFixed(2)}`);

  const goalsHtml = (data.recommended_goals || []).slice(0, 5).map((g) => `
    <div class="pdf-item-box">
      <strong style="color:#fde68a">${_escHtml(g.goal || g.title || "")}</strong>
      ${g.reason ? `<div style="margin-top:2px;color:#d1d5db">${_escHtml(g.reason)}</div>` : ""}
      ${g.action ? `<div style="margin-top:2px;color:#86efac">→ ${_escHtml(g.action)}</div>` : ""}
    </div>
  `).join("");

  const casesHtml = (data.detected_cases || []).map((c) => `
    <div class="pdf-item-box">
      <strong style="color:#ffffff">${_escHtml(c.condition_name || c.case_id || "")}</strong>
      ${c.evidence ? `<div style="margin-top:2px;color:#9ca3af">${_escHtml(c.evidence)}</div>` : ""}
      ${Array.isArray(c.advice_steps) && c.advice_steps.length ? `<ul style="margin:5px 0 0;padding-left:16px">${c.advice_steps.map((s) => `<li>${_escHtml(s)}</li>`).join("")}</ul>` : ""}
    </div>
  `).join("");

  const plan = data.personalized_plan || {};
  const renderPlanList = (arr) => (Array.isArray(arr) && arr.length ? `<ul>${arr.map((x) => `<li>${_escHtml(x)}</li>`).join("")}</ul>` : "<div style='color:#9ca3af'>—</div>");

  sheet.innerHTML = `
    <div class="pdf-hero-page">
      <div class="pdf-gold-beam"></div>
      <div class="pdf-top-meta">
        <span>MOG AI • HARMONY &amp; SIGNATURE BEAUTY</span>
        <span>${_escHtml(todayStr)}</span>
      </div>

      <div class="pdf-portrait-row">
        <div class="pdf-avatar-ring">
          ${frontSrc ? `<img class="pdf-avatar-img" src="${frontSrc}" alt="Chân dung người dùng" />` : `<div class="pdf-avatar-monogram">MOG</div>`}
        </div>
        ${sideSrc ? `<div class="pdf-avatar-ring side-mini"><img class="pdf-avatar-img" src="${sideSrc}" alt="Góc nghiêng" /></div>` : ""}
      </div>

      <div class="pdf-big-scores">
        <div class="pdf-big-score-box">
          <div class="pdf-big-lbl">TỔNG THỂ</div>
          <div class="pdf-big-num">${isGradable ? overall.toFixed(1) : "N/A"} <span>/ 10</span></div>
          <div class="pdf-gold-track"><div class="pdf-gold-fill" style="width:${isGradable ? overallPct : 0}%"></div></div>
        </div>
        <div class="pdf-big-score-box">
          <div class="pdf-big-lbl">TIỀM NĂNG</div>
          <div class="pdf-big-num" style="color:#fde68a">${isGradable ? potential.toFixed(1) : "N/A"} <span>/ 10</span></div>
          <div class="pdf-gold-track"><div class="pdf-gold-fill" style="width:${isGradable ? potPct : 0}%"></div></div>
        </div>
      </div>

      ${data.potential_explanation ? `<div class="pdf-potential-note">${_escHtml(data.potential_explanation)}</div>` : ""}

      <div class="pdf-cat-list">${catRowsHtml}</div>

      ${metricChips.length ? `<div class="pdf-metrics-grid">${metricChips.map((c) => `<div class="pdf-metric-chip">${_escHtml(c)}</div>`).join("")}</div>` : ""}
    </div>

    ${goalsHtml ? `<div class="pdf-detail-section"><h3 class="pdf-sec-title">Mục tiêu ưu tiên đề xuất</h3>${goalsHtml}</div>` : ""}
    ${casesHtml ? `<div class="pdf-detail-section"><h3 class="pdf-sec-title">Phân tích chi tiết &amp; Giải pháp</h3>${casesHtml}</div>` : ""}
    <div class="pdf-detail-section">
      <h3 class="pdf-sec-title">Lộ trình cải thiện cá nhân hóa</h3>
      <div class="pdf-plan-grid">
        <div class="pdf-plan-col"><h4>7 Ngày đầu</h4>${renderPlanList(plan["7_days"])}</div>
        <div class="pdf-plan-col"><h4>30 Ngày</h4>${renderPlanList(plan["30_days"])}</div>
        <div class="pdf-plan-col"><h4>90 Ngày</h4>${renderPlanList(plan["90_days"])}</div>
      </div>
    </div>
    <div class="pdf-footer">MOG AI • Báo cáo được tạo trực tiếp trên thiết bị (ảnh cá nhân không lưu trên máy chủ)</div>
  `;
}

document.getElementById("exportPdfBtn").addEventListener("click", () => {
  if (latestResult) buildFacePdfReport(latestResult);
  setTimeout(() => window.print(), 60);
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
      const isPro = Boolean(it.is_pro);
      const faceCredits = Number(it.face_credits ?? 0);
      const usedFaceCredits = Number(it.used_face_credits ?? 0);
      const remFaceCredits = Math.max(0, faceCredits - usedFaceCredits);
      const row = document.createElement("div");
      row.className = "admin-link-row";
      row.innerHTML = `
        <div style="flex:1;min-width:240px">
          <div>
            <strong>${it.label || it.code}</strong>
            <span class="badge ${st.cls}">${st.text}</span>
            <span class="pro-badge ${isPro ? "is-pro" : "is-free"}">${isPro ? "👑 PRO" : "🔒 Chưa Pro"}</span>
            <span class="pill" style="margin-left:6px">Lượt Pro: ${it.used_scans}/${it.max_scans} (Còn ${remaining})</span>
            <span class="pill" style="margin-left:4px">Lượt mặt lẻ: còn ${remFaceCredits} (${usedFaceCredits}/${faceCredits})</span>
          </div>
          <code class="admin-url-code">${fullUrl}</code>
          <div class="admin-quota-bar">
            <span class="admin-quota-label">Chỉnh lượt Pro:</span>
            <button type="button" class="btn-sec btn-xs quota-delta-btn" data-delta="-1" title="Giảm 1 lượt">-1</button>
            <button type="button" class="btn-sec btn-xs quota-delta-btn" data-delta="1" title="Thêm 1 lượt">+1</button>
            <button type="button" class="btn-sec btn-xs quota-delta-btn" data-delta="5" title="Thêm 5 lượt">+5</button>
            <input type="number" class="admin-quota-input" min="${it.used_scans}" max="5000" value="${it.max_scans}" aria-label="Tổng lượt tối đa" />
            <button type="button" class="btn-sec btn-xs quota-set-btn">Lưu</button>
            ${it.used_scans > 0 ? `<button type="button" class="btn-sec btn-xs quota-reset-btn" title="Đặt số lượt đã dùng về 0">Reset đã dùng</button>` : ""}
          </div>
          <div class="admin-quota-bar">
            <span class="admin-quota-label">Lượt mặt lẻ:</span>
            <button type="button" class="btn-sec btn-xs face-credit-delta-btn" data-delta="-1" title="Giảm 1 lượt mặt lẻ">-1</button>
            <button type="button" class="btn-sec btn-xs face-credit-delta-btn" data-delta="1" title="Cộng 1 lượt mặt lẻ">+1</button>
            <button type="button" class="btn-sec btn-xs face-credit-delta-btn" data-delta="3" title="Cộng 3 lượt mặt lẻ">+3</button>
            <button type="button" class="btn-sec btn-xs face-credit-delta-btn" data-delta="5" title="Cộng 5 lượt mặt lẻ">+5</button>
            ${usedFaceCredits > 0 ? `<button type="button" class="btn-sec btn-xs face-credit-reset-btn" title="Reset lượt mặt lẻ đã dùng về 0">Reset lẻ</button>` : ""}
          </div>
          <div style="font-size:0.78rem;color:var(--muted);margin-top:4px">
            Tạo lúc: ${(it.created_at || "").replace("T", " ")}${it.activated_at ? ` • Mở lần đầu: ${it.activated_at.replace("T", " ")}` : ""}
          </div>
        </div>
        <div class="admin-actions-group">
          <button type="button" class="btn-sec btn-pro-toggle ${isPro ? "active" : ""}">${isPro ? "🔒 Tắt Pro" : "👑 Mở Pro"}</button>
          <button type="button" class="btn-sec copy-btn">Copy link</button>
          <button type="button" class="btn-sec unlock-btn">Mở khóa thiết bị / Reset</button>
          <button type="button" class="btn-sec revoke-btn" ${it.is_active ? "" : "disabled"}>${it.is_active ? "Khóa link" : "Đã khóa"}</button>
          <button type="button" class="btn-sec btn-danger delete-code-btn">Xóa</button>
        </div>
      `;
      row.querySelector(".copy-btn").addEventListener("click", (ev) => copyInviteUrl(fullUrl, ev.currentTarget));

      const proToggleBtn = row.querySelector(".btn-pro-toggle");
      proToggleBtn.addEventListener("click", async () => {
        proToggleBtn.disabled = true;
        try {
          const r = await fetch(`/api/admin/codes/${it.code}/pro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ is_pro: !isPro }),
          });
          await parseApiResponse(r, "Không thể cập nhật trạng thái Pro");
          loadAdminCodes();
        } catch (err) {
          proToggleBtn.disabled = false;
          alert(err.message);
        }
      });

      const updateFaceCredits = async (body, triggerBtn) => {
        if (triggerBtn) triggerBtn.disabled = true;
        try {
          const r = await fetch(`/api/admin/codes/${it.code}/face-credits`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          await parseApiResponse(r, "Không thể cập nhật lượt chấm mặt lẻ");
          loadAdminCodes();
        } catch (err) {
          if (triggerBtn) triggerBtn.disabled = false;
          alert(err.message);
        }
      };

      row.querySelectorAll(".face-credit-delta-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const delta = Number(btn.dataset.delta || 0);
          updateFaceCredits({ delta }, btn);
        });
      });

      const faceCreditResetBtn = row.querySelector(".face-credit-reset-btn");
      if (faceCreditResetBtn) {
        faceCreditResetBtn.addEventListener("click", () => {
          if (!confirm(`Đặt lại số lượt mặt lẻ đã dùng của "${it.label || it.code}" về 0/${faceCredits}?`)) return;
          updateFaceCredits({ reset_used: true }, faceCreditResetBtn);
        });
      }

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
// ==================== APP THEMES: DEFAULT (LIQUID GLASS) & WINTER (SNOWFALL) ====================
(function initAppThemes() {
  const KEY_THEME = "mog_app_theme";
  const LEGACY_KEY_TET = "mog_tet_theme";
  const canvas = document.getElementById("tetBlossomCanvas");
  const themeBtns = Array.from(document.querySelectorAll("#themeSelector .theme-opt"));
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let currentTheme = "default";
  try {
    localStorage.removeItem(LEGACY_KEY_TET);
    const saved = localStorage.getItem(KEY_THEME);
    if (saved === "winter") {
      currentTheme = "winter";
    } else {
      currentTheme = "default";
      if (saved && saved !== "default") {
        localStorage.setItem(KEY_THEME, "default");
      }
    }
  } catch {}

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

  function makeSnowflake(randomY = false) {
    const isStar = Math.random() < 0.22;
    return {
      isStar,
      x: Math.random() * width,
      y: randomY ? Math.random() * height : -16 - Math.random() * 50,
      r: isStar ? 2.8 + Math.random() * 2.4 : 1.4 + Math.random() * 2.8,
      speedY: 0.45 + Math.random() * 0.95,
      windX: -0.2 + Math.random() * 0.4,
      swayAmp: 0.3 + Math.random() * 0.65,
      swayFreq: 0.008 + Math.random() * 0.012,
      phase: Math.random() * Math.PI * 2,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.016,
      alpha: 0.38 + Math.random() * 0.42,
    };
  }

  function initParticles() {
    const mobile = width <= 640;
    const targetCount = mobile ? 20 : 38;
    particles = Array.from({ length: targetCount }, () => makeSnowflake(true));
  }

  function drawSnowflake(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    if (p.isStar) {
      ctx.rotate(p.angle);
      ctx.strokeStyle = `rgba(224, 242, 254, ${p.alpha})`;
      ctx.lineWidth = 1.1;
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

  function tick() {
    if (currentTheme !== "winter" || document.hidden || reducedMotion || !ctx) {
      rafId = null;
      return;
    }
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.phase += p.swayFreq;
      p.y += p.speedY;
      p.x += Math.sin(p.phase) * p.swayAmp + p.windX;
      p.angle += p.spin;
      if (p.y > height + 20 || p.x < -30 || p.x > width + 30) {
        particles[i] = makeSnowflake(false);
      }
      drawSnowflake(p);
    }
    rafId = requestAnimationFrame(tick);
  }

  function startAnimation() {
    if (!canvas || !ctx || currentTheme !== "winter" || reducedMotion || document.hidden) return;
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
    currentTheme = theme === "winter" ? "winter" : "default";
    document.body.classList.remove("tet-theme");
    document.body.classList.toggle("winter-theme", currentTheme === "winter");
    themeBtns.forEach((b) => {
      const active = b.dataset.theme === currentTheme;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    if (persist) {
      try { localStorage.setItem(KEY_THEME, currentTheme); } catch {}
    }
    if (currentTheme === "winter" && !reducedMotion && !document.hidden) {
      startAnimation();
    } else {
      stopAnimation();
    }
  }

  themeBtns.forEach((b) => {
    b.addEventListener("click", () => applyTheme(b.dataset.theme || "default", true));
  });

  window.addEventListener("resize", () => {
    if (currentTheme !== "winter" || reducedMotion) return;
    const prevMobile = width <= 640;
    resizeCanvas();
    const nowMobile = width <= 640;
    if (prevMobile !== nowMobile) initParticles();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopAnimation();
    else if (currentTheme === "winter" && !reducedMotion) startAnimation();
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
  window.MogWaitExp?.start("Gemini đang phân tích hình thể & tư thế...");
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
    fd.append("analysis_mode", bodyAnalysisMode);

    const res = await fetch("/api/body/analyze", { method: "POST", body: fd });
    const data = await parseApiResponse(res, "Không thể phân tích ảnh Body");
    if (data.quota && currentSession && currentSession.role === "guest") {
      currentSession.used_scans = data.quota.used_scans;
      currentSession.max_scans = data.quota.max_scans;
      currentSession.remaining_scans = data.quota.remaining_scans;
      if (typeof data.quota.is_pro === "boolean") currentSession.is_pro = data.quota.is_pro;
      if (typeof data.quota.face_credits === "number") currentSession.face_credits = data.quota.face_credits;
      if (typeof data.quota.used_face_credits === "number") currentSession.used_face_credits = data.quota.used_face_credits;
      if (typeof data.quota.remaining_face_credits === "number") currentSession.remaining_face_credits = data.quota.remaining_face_credits;
      updateSessionHeader(currentSession);
    }
    renderBodyResults(data);
    window.MogWaitExp?.finish(() => {
      document.getElementById("bodyResults")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  } catch (err) {
    window.MogWaitExp?.stop();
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

// ==================== MINDSET, STUDY (DOC #19) & LIFE SKILLS MODULE ====================
const MIND_ERRORS_KEY = "mog_mind_errors_v1";
const MIND_RECALL_KEY = "mog_mind_recall_v1";
const MIND_DECISIONS_KEY = "mog_mind_decisions_v1";
const MIND_REFLECT_KEY = "mog_mind_reflect_v1";

const STUDY_METHODS_DOC19 = [
  { title: "1. Active Recall (Chủ động nhớ lại)", desc: "Gấp sách lại sau mỗi phần và tự hỏi mình vừa học gì, công thức là gì, ý chính là gì. Não phải tự lôi kiến thức ra nên nhớ sâu hơn nhiều so với chỉ đọc lại.", habit: "[Học tập] Áp dụng Active Recall: gấp sách và tự nhớ lại ý chính sau mỗi phần học" },
  { title: "2. Spaced Repetition (Ôn cách quãng)", desc: "Ôn lại theo đúng mốc +1 ngày → +3 ngày → +7 ngày → +14 ngày thay vì học một lần rồi bỏ. Cực mạnh cho Tiếng Anh, Sinh, Sử, Địa và môn nhiều lý thuyết.", habit: "[Học tập] Ôn cách quãng Spaced Repetition (1-3-7-14 ngày) các mục đến hạn" },
  { title: "3. Pomodoro (Chia phiên tập trung)", desc: "Học 25 phút chỉ làm 1 việc (không điện thoại, không mở nhiều tab), nghỉ 5 phút đứng dậy uống nước, tránh TikTok/game. Sau 4 vòng nghỉ dài 15–30 phút.", habit: "[Học tập] Hoàn thành ít nhất 2 phiên tập trung Pomodoro 25/5 không đụng điện thoại" },
  { title: "4. Feynman Technique (Tự giảng lại)", desc: "Tưởng tượng đang giảng lại bài cho người chưa biết gì bằng lời đơn giản nhất + lấy ví dụ. Chỗ nào bị vấp hoặc phải mở sách là chỗ chưa hiểu thật.", habit: "[Học tập] Dùng Feynman: tự giảng lại 1 khái niệm khó bằng lời đơn giản nhất" },
  { title: "5. Làm bài tập ngay sau khi học", desc: "Học xong mỗi phần lý thuyết làm ngay 3–5 câu áp dụng để biến kiến thức thành kỹ năng, hiểu kiến thức dùng để làm gì thay vì thuộc lòng khô cứng.", habit: "[Học tập] Làm ngay 3–5 bài tập áp dụng ngay sau khi đọc xong lý thuyết" },
  { title: "6. Interleaving (Trộn nhiều dạng bài)", desc: "Thay vì làm 20 bài giống hệt nhau, học vài bài mỗi dạng rồi trộn nhiều dạng (PT bậc 2 + hệ PT + bài toán thực tế) để vào đề thi thật không bị rối.", habit: "[Học tập] Áp dụng Interleaving: trộn ít nhất 3 dạng bài khác nhau khi luyện tập" },
  { title: "7. Cornell Notes (Ghi vở 3 phần)", desc: "Chia trang vở 3 phần: phải ghi nội dung chính, trái ghi câu hỏi/từ khóa, cuối trang tóm tắt vài dòng để vở trở thành tài liệu ôn tập thực sự.", habit: "[Học tập] Ghi chú theo mẫu Cornell Notes (Ý chính • Từ khóa/Câu hỏi • Tóm tắt)" },
  { title: "8. Mindmap (Sơ đồ tư duy)", desc: "Ghi chủ đề chính ở giữa rồi tách nhánh lớn → nhánh nhỏ. Hợp nhất với Văn, Sinh, Địa có nhiều ý và mối liên hệ, giúp nhìn tổng thể không bị ngập chữ.", habit: "[Học tập] Vẽ 1 sơ đồ tư duy Mindmap tóm tắt bài học nhiều ý" },
  { title: "9. Blurting (Viết hết ra giấy trắng)", desc: "Không nhìn tài liệu, viết sạch mọi thứ nhớ được ra giấy trắng rồi mới mở sách dò lại. Phần nào thiếu đánh dấu để ôn — chống ảo tưởng 'quen mắt là đã nhớ'.", habit: "[Học tập] Thực hành Blurting: viết hết kiến thức nhớ được ra giấy trắng rồi so sách" },
  { title: "10. Past Paper & Phân tích đề cũ", desc: "Làm đề cũ không chỉ để xem điểm mà phải ghi 3 thứ: Câu nào sai • Vì sao sai • Lần sau gặp dạng này làm thế nào.", habit: "[Học tập] Làm đề cũ & ghi đủ 3 mục phân tích lỗi sai vào Sổ Lỗi Sai" },
];

const SUBJECT_GUIDES_DOC19 = {
  "Toán": { core: "Không đọc lời giải quá nhiều — phải tự làm.", steps: ["Xem công thức → hiểu bài mẫu → che lời giải tự làm lại không nhìn sách.", "Làm thêm bài cùng dạng rồi chuyển sang bài biến đổi, tham số, bài toán thực tế.", "Ghi Sổ Lỗi Sai mọi lỗi: sai dấu, quên điều kiện, nhầm công thức, thiếu kết luận."] },
  "Vật Lý": { core: "Hiểu hiện tượng trước rồi mới dùng công thức.", steps: ["Nắm rõ đại lượng nào là gì, đơn vị là gì, khi nào công thức được áp dụng.", "Hiểu bản chất hiện tượng (vd: lực ma sát xuất hiện khi nào, hướng ra sao).", "Luôn trình bày đủ 5 bước: Tóm tắt đề → Đổi đơn vị → Chọn công thức → Thay số → Kết luận."] },
  "Hóa Học": { core: "Nắm chắc phương trình, mol, nồng độ và nhận biết chất.", steps: ["Học lý thuyết ngắn, tự viết phương trình nhiều lần rồi làm bài tính toán ngay.", "Cân bằng phương trình → tính số mol → xác định chất dư / chất hết.", "Ghi riêng lỗi hay mắc: quên cân bằng, sai số mol, nhầm hóa trị."] },
  "Ngữ Văn": { core: "Không học vẹt bài văn mẫu — học ý chính, dẫn chứng & dàn ý.", steps: ["Nắm đủ khung tác phẩm: tác giả, hoàn cảnh, nội dung, nghệ thuật, nhân vật, chi tiết đắt giá, thông điệp.", "Lập dàn ý trước rồi mới tập viết từng đoạn.", "Viết xong đọc lại kiểm tra: câu rõ chưa, dẫn chứng đúng chưa, có bị lan man không."] },
  "Lịch Sử": { core: "Biến bài học thành câu chuyện có trình tự thời gian.", steps: ["Học theo trục 4 phần: Nguyên nhân → Diễn biến → Kết quả → Ý nghĩa.", "Dùng timeline ghi mốc quan trọng thay vì học rời rạc từng đoạn.", "Đóng sách lại và tự kể lại toàn bộ câu chuyện bằng lời của mình."] },
  "Địa Lý": { core: "Hiểu bản đồ, số liệu, nguyên nhân và kết quả.", steps: ["Kết hợp Mindmap với bảng so sánh giữa các vùng/yếu tố.", "Với bài biểu đồ: luyện nhận xét cái gì tăng/giảm, cao nhất/thấp nhất và nguyên nhân.", "Liên hệ đặc điểm tự nhiên với nguyên nhân địa hình & gió mùa."] },
  "Sinh Học": { core: "Hiểu cơ chế, tuyệt đối không học vẹt từng câu.", steps: ["Dùng Mindmap + Blurting + Feynman để kiểm tra xem có thật sự hiểu cơ chế chưa.", "Tự vẽ sơ đồ đơn giản (vd: cấu tạo ADN, vòng tuần hoàn) rồi tự giải thích lại.", "Hiểu cơ chế sẽ giải tốt câu vận dụng thay vì bí khi đề đổi cách hỏi."] },
  "Tiếng Anh": { core: "Học đều mỗi ngày tốt hơn dồn 1 buổi thật dài.", steps: ["Từ vựng: học bằng Spaced Repetition, mỗi từ phải biết nghĩa + phát âm + loại từ + tự đặt 1 câu ví dụ.", "Ngữ pháp: học theo dạng bài (chia động từ, viết câu, dấu hiệu nhận biết, sửa lỗi sai).", "Nghe đều 10–15 phút mỗi ngày để giữ phản xạ tai."] },
  "Tin học": { core: "Học tốt nhất bằng thực hành & tự đọc lỗi code.", steps: ["Đọc lý thuyết ngắn rồi tự gõ code lại ngay, không chỉ nhìn code mẫu rồi nghĩ là hiểu.", "Làm ngay bài nhỏ với if/vòng lặp (chẵn lẻ, năm nhuận, bảng cửu chương, tổng 1..n).", "Gặp lỗi không xóa đi làm lại ngay — đọc thông báo lỗi, tìm đúng dòng lỗi để hiểu vì sao sai."] },
};

const SUBJECT_GUIDES_UNI = {
  "Toán cao cấp / Kỹ thuật": { core: "Nắm định nghĩa + định lý trước, rồi cày bài tập theo từng dạng đề cuối kỳ.", steps: ["Trước buổi giảng đọc lướt mục lục 10 phút; sau buổi học tự chứng minh lại 1–2 định lý cốt lõi bằng giấy trắng (Blurting).", "Tổng hợp 'tờ công thức 1 trang A4' gồm điều kiện áp dụng cho từng chương (Giải tích, Đại số tuyến tính, Xác suất, Vật lý đại cương).", "Giải ít nhất 3–5 đề thi các khóa trước, bấm giờ thật và ghi toàn bộ lỗi tính toán/biến đổi vào Sổ Lỗi Sai 1-3-7-14."] },
  "Lập trình & CNTT": { core: "Học qua project thật — đọc docs + tự debug thay vì chỉ xem tutorial thụ động.", steps: ["Áp dụng tỷ lệ 30% xem tài liệu / 70% tự gõ code; sau mỗi khái niệm mới tự xây 1 mini-project nhỏ không copy-paste.", "Khi gặp bug: đọc kỹ stack trace, cô lập nguyên nhân bằng print/debugger, rồi ghi lại cách sửa thành 'bug log' cá nhân.", "Tập thói quen đọc tài liệu chính thức (official docs), dùng Git chia commit rõ ràng và giải thích lại kiến trúc code bằng Feynman."] },
  "Kinh tế / Luật / Xã hội": { core: "Đọc giáo trình dày bằng SQ3R và học qua tình huống (Case Study).", steps: ["Không đọc từng chữ từ trang 1: đọc mục lục, tiêu đề, bảng biểu và câu hỏi cuối chương trước (Survey & Question) để xác định trọng tâm.", "Tóm tắt mỗi chương thành sơ đồ nguyên nhân–hệ quả hoặc bảng so sánh học thuyết/điều luật.", "Luyện trả lời câu hỏi mở theo khung: Luận điểm → Cơ sở lý thuyết/Điều luật → Dẫn chứng thực tế → Kết luận."] },
  "Tiểu luận & Thuyết trình": { core: "Lập dàn ý chặt chẽ trước khi viết và thiết kế slide tối giản.", steps: ["Chia tiểu luận thành 4 bước: Chốt câu hỏi nghiên cứu → Gom nguồn uy tín & trích dẫn → Viết dàn ý chi tiết → Viết nháp rồi mới trau chuốt câu chữ.", "Slide chỉ để từ khóa & biểu đồ (tối đa 5–6 dòng/slide), tránh dán cả đoạn văn lên màn hình.", "Tập nói thành tiếng bấm giờ ít nhất 2 lần và tự chuẩn bị sẵn câu trả lời cho 3 câu hỏi phản biện khó nhất."] },
  "Ngoại ngữ học thuật": { core: "Cân bằng Input (Nghe/Đọc) và Output (Nói/Viết) mỗi ngày 30–45 phút.", steps: ["Học từ vựng theo cụm (collocations) và ngữ cảnh bài đọc IELTS/TOEIC/JLPT, ôn bằng Spaced Repetition 1-3-7-14.", "Luyện Shadowing 10 phút/ngày để cải thiện phát âm và nhịp nói tự nhiên.", "Với Writing/Speaking: phân tích đề, lập dàn ý 2 phút trước khi làm và tự chấm lại theo tiêu chí chấm điểm chính thức."] },
};

const SUBJECT_GUIDES_SELF = {
  "Tự học kỹ năng mới": { core: "Nguyên tắc 20 giờ đầu + 80/20: chọn đúng 1 sản phẩm đầu ra cụ thể.", steps: ["Chọn 1 kỹ năng duy nhất trong 30 ngày và tách thành 3–4 tiểu kỹ năng quan trọng nhất chiếm 80% kết quả.", "Cam kết 45–60 phút/ngày trong 20 ngày đầu, luôn gắn với 1 sản phẩm đầu ra (vd: 1 web app, 1 video, 1 bài phân tích).", "Cuối mỗi tuần tự đánh giá sản phẩm, tìm đúng 1 điểm yếu nhất để sửa ở tuần kế tiếp."] },
  "Ôn thi chứng chỉ chuyên môn": { core: "Bám sát cấu trúc đề thi thật và tối ưu điểm yếu bằng Sổ Lỗi Sai.", steps: ["Làm 1 bài thi thử chẩn đoán ngay ngày đầu để biết chính xác mức hiện tại và phần nào mất điểm nhiều nhất.", "Chia lịch ôn bằng công cụ Exam Countdown (70% học & luyện dạng yếu, 30% thi thử bấm giờ).", "Mọi câu sai hoặc đoán bừa đều phải đưa vào Sổ Lỗi Sai 1-3-7-14 để không lặp lại trong phòng thi."] },
  "Đọc sách & Tài liệu chuyên sâu": { core: "Đọc chủ động để áp dụng, không chạy theo số lượng trang.", steps: ["Trước khi đọc viết ra 2 câu hỏi bạn muốn cuốn sách/tài liệu này trả lời.", "Ghi chú ngắn theo 3 ý: Khái niệm cốt lõi • Ví dụ/Bằng chứng • 1 hành động cụ thể áp dụng trong 24 giờ tới.", "Sau khi đọc xong 1 chương, gấp sách viết tóm tắt 3 dòng bằng lời của riêng mình."] },
};

const SUBJECT_GUIDES_BY_AUDIENCE = {
  uni: SUBJECT_GUIDES_UNI,
  thpt: SUBJECT_GUIDES_DOC19,
  self: SUBJECT_GUIDES_SELF,
};

const LIFE_SKILLS_PILLARS = [
  { cat: "life", title: "1. Tư duy Phản biện & Giải quyết vấn đề", desc: "Tách sự thật khỏi cảm xúc; luôn hỏi 'Bằng chứng là gì?', 'Nguyên nhân gốc ở đâu?' và 'Có phương án nào tốt hơn không?' trước khi kết luận.", drill: "[Kỹ năng] Tập đặt 3 câu hỏi 'Tại sao?' để tìm nguyên nhân gốc của 1 vấn đề hôm nay" },
  { cat: "life", title: "2. Giao tiếp & Lắng nghe chủ động", desc: "Nghe để hiểu thay vì nghe để đáp trả. Khi nói, đi thẳng vào ý chính (Kết luận → Lý do → Ví dụ), giữ ánh mắt và giọng nói điềm tĩnh.", drill: "[Kỹ năng] Thực hành lắng nghe chủ động không ngắt lời & nói thẳng ý chính trong 1 cuộc trò chuyện" },
  { cat: "life", title: "3. Quản lý Cảm xúc & Áp lực", desc: "Dùng quy tắc 'Tạm dừng 10 giây + thở chậm 4-6' trước khi phản ứng khi tức giận hoặc lo âu. Tập trung vào thứ mình kiểm soát được.", drill: "[Kỹ năng] Áp dụng tạm dừng 10 giây + hít thở chậm trước khi phản ứng khi căng thẳng" },
  { cat: "life", title: "4. Quản lý Thời gian & Chống trì hoãn", desc: "Chốt 1–3 việc quan trọng nhất ngay đầu ngày. Dùng quy tắc 5 phút: chỉ cần bắt tay vào làm đúng 5 phút để vượt qua sức ỳ ban đầu.", drill: "[Kỹ năng] Chọn 1 việc quan trọng nhất trong ngày và bắt đầu ngay bằng quy tắc 5 phút" },
  { cat: "life", title: "5. Tài chính cá nhân cơ bản", desc: "Ghi lại mọi khoản chi trong 1 phút cuối ngày, tách rõ 'Cần' vs 'Muốn', và áp dụng nguyên tắc chờ 48 giờ trước mọi món đồ mua theo cảm hứng.", drill: "[Kỹ năng] Ghi chép chi tiêu hôm nay & chờ 48h trước khi mua món đồ không thiết yếu" },
  { cat: "life", title: "6. Kỷ luật & Tư duy phát triển (Growth Mindset)", desc: "Đo tiến bộ bằng hành động lặp lại mỗi ngày thay vì chờ cảm hứng. Sai lầm là dữ liệu để nâng cấp hệ thống, không phải bằng chứng mình kém.", drill: "[Kỹ năng] Viết Nhật ký Phản tư 3 phút cuối ngày (1 việc tốt • 1 bài học • 1 ưu tiên mai)" },
  { cat: "uni", title: "7. Làm việc nhóm & Chia task rõ ràng", desc: "Tránh cảnh 'gánh team': ngay buổi họp đầu hãy chốt rõ Ai làm phần nào, Định dạng đầu ra ra sao, và đặt Deadline nội bộ sớm hơn hạn nộp thật ít nhất 48 giờ.", drill: "[Đại học] Lập bảng phân công việc rõ người phụ trách + deadline nội bộ sớm 48h cho bài tập nhóm" },
  { cat: "uni", title: "8. Thuyết trình & Bảo vệ đồ án tự tin", desc: "Mở đầu bằng 1 câu hỏi/số liệu gây chú ý (Hook), gom nội dung vào tối đa 3 ý lớn, slide ít chữ nhiều hình, và chuẩn bị sẵn 3 câu hỏi phản biện khó nhất.", drill: "[Đại học] Tập thuyết trình thành tiếng bấm giờ & chuẩn bị 3 câu hỏi phản biện cho bài sắp tới" },
  { cat: "uni", title: "9. CV, Portfolio & Phỏng vấn theo mô hình STAR", desc: "Trình bày dự án/kinh nghiệm theo đúng khung STAR: Situation (Bối cảnh) → Task (Nhiệm vụ) → Action (Bạn đã làm gì) → Result (Kết quả đo đếm được bằng số).", drill: "[Sự nghiệp] Viết lại 1 dự án/kinh nghiệm vào CV theo cấu trúc STAR có con số kết quả cụ thể" },
  { cat: "uni", title: "10. Tài chính sinh viên theo quy tắc 50 / 30 / 20", desc: "Chia nguồn thu hằng tháng: ~50% thiết yếu (ăn ở, đi lại), ~30% học tập & trải nghiệm (sách, khóa học, giao lưu), ~20% tiết kiệm dự phòng khẩn cấp.", drill: "[Tài chính] Rà soát ngân sách tháng này theo tỷ lệ 50% thiết yếu • 30% phát triển • 20% dự phòng" },
  { cat: "uni", title: "11. Đọc nhanh giáo trình & tài liệu dài (SQ3R)", desc: "Xử lý slide 100 trang không buồn ngủ: Survey (đọc lướt mục lục) → Question (đặt câu hỏi) → Read (đọc tìm đáp án) → Recite (tự thuật lại) → Review (ôn tổng hợp).", drill: "[Đại học] Áp dụng đủ 5 bước SQ3R cho 1 chương giáo trình hoặc tài liệu dài hôm nay" },
];

const STUDY_STAGES_70 = [
  { name: "Chặng 1/5: 5 phút đầu — Chốt mục tiêu", sec: 5 * 60, guide: "Không mở sách học đại. Viết rõ hôm nay cần nắm phần nào và làm được bao nhiêu câu." },
  { name: "Chặng 2/5: 25 phút — Học sâu kiến thức mới", sec: 25 * 60, guide: "Tập trung 100% vào 1 việc duy nhất. Chỉ ghi ý chính, công thức, điều kiện áp dụng và ví dụ mẫu." },
  { name: "Chặng 3/5: 5 phút — Nghỉ không điện thoại", sec: 5 * 60, guide: "Đứng dậy uống nước, rửa mặt, nhìn xa cho mắt nghỉ. Tuyệt đối KHÔNG mở TikTok/mạng xã hội." },
  { name: "Chặng 4/5: 25 phút — Tự làm bài & Active Recall", sec: 25 * 60, guide: "Phần quan trọng nhất: gấp sách tự giải bài, lập dàn ý hoặc dùng giấy nháp Blurting/Feynman bên dưới." },
  { name: "Chặng 5/5: 10 phút cuối — Ghi Sổ Lỗi Sai", sec: 10 * 60, guide: "Ghi lại câu sai, lý do sai, cách sửa vào Sổ Lỗi Sai để tự động lên lịch ôn 1-3-7-14 ngày." },
];

const STUDY_STAGES_POMO = [
  { name: "Pomodoro — 25 phút tập trung tuyệt đối", sec: 25 * 60, guide: "Chỉ làm 1 việc duy nhất, tắt thông báo điện thoại, không mở nhiều tab linh tinh." },
  { name: "Nghỉ ngắn — 5 phút phục hồi", sec: 5 * 60, guide: "Uống nước, đi lại nhẹ, thả lỏng vai cổ. Sau 4 vòng hãy nghỉ dài 15–30 phút." },
];

const MIND_AUDIENCE_KEY = "mog_mind_audience_v1";
const MIND_EXAMS_KEY = "mog_mind_exams_v1";
const MIND_DEADLINES_KEY = "mog_mind_deadlines_v1";

let _mindTabInit = false;
let _mindMode = "full70";
let _mindStageIdx = 0;
let _mindSecLeft = STUDY_STAGES_70[0].sec;
let _mindTimerId = null;
let _errFilter = "all";
let _mindAudience = (function () {
  try {
    const saved = localStorage.getItem(MIND_AUDIENCE_KEY);
    if (saved && SUBJECT_GUIDES_BY_AUDIENCE[saved]) return saved;
  } catch {}
  return "uni";
})();
let _activeMindSubject = Object.keys(SUBJECT_GUIDES_BY_AUDIENCE[_mindAudience])[0];
let _skillCatFilter = "all";

function switchMindTop(topId) {
  const target = topId === "advice" ? "advice" : "tools";
  document.querySelectorAll(".mind-top-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mindTop === target);
  });
  const toolsPane = document.getElementById("mind-top-tools");
  const advicePane = document.getElementById("mind-top-advice");
  if (toolsPane) {
    toolsPane.style.display = target === "tools" ? "block" : "none";
    toolsPane.classList.toggle("active", target === "tools");
  }
  if (advicePane) {
    advicePane.style.display = target === "advice" ? "block" : "none";
    advicePane.classList.toggle("active", target === "advice");
  }
}

document.querySelectorAll(".mind-top-btn").forEach((b) => {
  b.addEventListener("click", () => switchMindTop(b.dataset.mindTop));
});

function switchMindSubtab(subId) {
  switchMindTop("tools");
  document.querySelectorAll(".mindset-subtab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mindSubtab === subId);
  });
  document.querySelectorAll(".mind-subpanel").forEach((p) => {
    p.classList.toggle("active", p.id === `mind-sub-${subId}`);
  });
}

document.querySelectorAll(".mindset-subtab-btn").forEach((b) => {
  b.addEventListener("click", () => switchMindSubtab(b.dataset.mindSubtab));
});

function _getMindStages() {
  return _mindMode === "pomo25" ? STUDY_STAGES_POMO : STUDY_STAGES_70;
}

function _formatMMSS(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function _playMindChime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.46);
  } catch {}
}

function renderMindTimer() {
  const stages = _getMindStages();
  const cur = stages[_mindStageIdx] || stages[0];
  const bar = document.getElementById("mindStagesBar");
  if (bar) {
    bar.innerHTML = stages.map((st, idx) => `
      <button type="button" class="mind-stage-pill ${idx === _mindStageIdx ? "active" : (idx < _mindStageIdx ? "done" : "")}" data-st="${idx}">
        ${idx < _mindStageIdx ? "✓ " : ""}${_escHtml(st.name.replace(/^Chặng \d\/\d: /, ""))}
      </button>
    `).join("");
    bar.querySelectorAll(".mind-stage-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopMindTimer();
        _mindStageIdx = Number(btn.dataset.st || 0);
        _mindSecLeft = _getMindStages()[_mindStageIdx].sec;
        renderMindTimer();
      });
    });
  }
  const titleEl = document.getElementById("mindStageTitle");
  const dispEl = document.getElementById("mindTimerDisplay");
  const guideEl = document.getElementById("mindStageGuide");
  const startBtn = document.getElementById("mindStartBtn");
  if (titleEl) titleEl.textContent = cur.name;
  if (dispEl) dispEl.textContent = _formatMMSS(_mindSecLeft);
  if (guideEl) guideEl.textContent = cur.guide;
  if (startBtn) startBtn.textContent = _mindTimerId ? "⏸ Tạm dừng" : "▶ Bắt đầu";
}

function stopMindTimer() {
  if (_mindTimerId) {
    clearInterval(_mindTimerId);
    _mindTimerId = null;
  }
}

document.querySelectorAll(".mind-mode-btn").forEach((b) => {
  b.addEventListener("click", () => {
    stopMindTimer();
    _mindMode = b.dataset.mode || "full70";
    _mindStageIdx = 0;
    _mindSecLeft = _getMindStages()[0].sec;
    document.querySelectorAll(".mind-mode-btn").forEach((x) => x.classList.toggle("active", x === b));
    renderMindTimer();
  });
});

document.getElementById("mindStartBtn")?.addEventListener("click", () => {
  if (_mindTimerId) {
    stopMindTimer();
    renderMindTimer();
    return;
  }
  _mindTimerId = setInterval(() => {
    _mindSecLeft -= 1;
    if (_mindSecLeft <= 0) {
      _playMindChime();
      const stages = _getMindStages();
      if (_mindStageIdx + 1 < stages.length) {
        _mindStageIdx += 1;
        _mindSecLeft = stages[_mindStageIdx].sec;
      } else {
        stopMindTimer();
        _mindSecLeft = 0;
      }
    }
    renderMindTimer();
  }, 1000);
  renderMindTimer();
});

document.getElementById("mindResetBtn")?.addEventListener("click", () => {
  stopMindTimer();
  _mindSecLeft = _getMindStages()[_mindStageIdx].sec;
  renderMindTimer();
});

document.getElementById("mindNextStageBtn")?.addEventListener("click", () => {
  stopMindTimer();
  const stages = _getMindStages();
  _mindStageIdx = (_mindStageIdx + 1) % stages.length;
  _mindSecLeft = stages[_mindStageIdx].sec;
  renderMindTimer();
});

// Blurting / Feynman scratchpad notes
function _loadJsonLS(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || "null"); return v ?? fallback; } catch { return fallback; }
}
function _saveJsonLS(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

function renderRecallNotes() {
  const list = _loadJsonLS(MIND_RECALL_KEY, []);
  const box = document.getElementById("mindRecallSavedList");
  if (!box) return;
  if (!list.length) { box.innerHTML = ""; return; }
  box.innerHTML = list.slice(0, 5).map((n, idx) => `
    <div class="body-finding-card">
      <div class="body-finding-head">
        <strong>${_escHtml(n.subject || "Ghi chú Active Recall")}</strong>
        <span style="font-size:0.76rem;color:var(--muted)">${_escHtml(n.date)}</span>
      </div>
      <div style="font-size:0.84rem;white-space:pre-wrap;color:var(--text)">${_escHtml(n.text)}</div>
      <div style="margin-top:6px;text-align:right"><button type="button" class="btn-sec btn-xs del-recall-btn" data-idx="${idx}">Xóa</button></div>
    </div>
  `).join("");
  box.querySelectorAll(".del-recall-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const arr = _loadJsonLS(MIND_RECALL_KEY, []);
      arr.splice(Number(btn.dataset.idx), 1);
      _saveJsonLS(MIND_RECALL_KEY, arr);
      renderRecallNotes();
    });
  });
}

document.getElementById("mindSaveRecallBtn")?.addEventListener("click", () => {
  const pad = document.getElementById("mindRecallPad");
  const text = (pad?.value || "").trim();
  if (!text) return;
  const subj = (document.getElementById("mindSessionSubject")?.value || "").trim() || "Ghi chú Blurting / Feynman";
  const arr = _loadJsonLS(MIND_RECALL_KEY, []);
  arr.unshift({ subject: subj, text, date: new Date().toLocaleString("vi-VN") });
  _saveJsonLS(MIND_RECALL_KEY, arr.slice(0, 20));
  pad.value = "";
  renderRecallNotes();
});

// Notes, Flashcards & Spaced Repetition (1-3-7-14)
const MIND_DOCS_KEY = "mog_mind_docs_v1";
const MIND_NOTES_KEY = "mog_mind_notes_v1";
const MIND_MIGRATED_KEY = "mog_mind_errors_migrated_v1";
const SR_STEPS = [1, 3, 7, 14];

let _activeNoteTab = "review";
let _noteFilterType = "all";
let _noteFilterSubject = "all";
let _fcIndex = 0;
let _fcFlipped = false;
let _expandedDocId = null;

function _addDaysISO(baseIso, days) {
  const d = new Date(baseIso + "T00:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
function _todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function migrateLegacyErrorsToNotes() {
  const legacy = _loadJsonLS(MIND_ERRORS_KEY, []);
  if (!Array.isArray(legacy) || !legacy.length) return;
  const docs = _loadJsonLS(MIND_DOCS_KEY, []);
  const notes = _loadJsonLS(MIND_NOTES_KEY, []);
  const existingIds = new Set(notes.map((n) => n.id));
  const legacyDocId = "doc_legacy_errors";
  let added = 0;

  legacy.forEach((it, idx) => {
    if (!it) return;
    const nid = it.id || ("err_mig_" + idx);
    if (existingIds.has(nid)) return;
    const created = it.createdDate || _todayISO();
    const done = Array.isArray(it.doneSteps) ? it.doneSteps : [];
    const nextStep = SR_STEPS.find((d) => !done.includes(d));
    const nextReviewDate = nextStep ? _addDaysISO(created, nextStep) : "9999-12-31";
    notes.push({
      id: nid,
      docId: legacyDocId,
      type: "mistake",
      subject: it.subject || "Kỹ năng / Khác",
      topic: it.topic || "Tổng hợp",
      front: it.mistake || "Lỗi cần ôn lại",
      back: it.fix || "Xem lại cách giải chuẩn",
      note_detail: it.reason || "",
      createdDate: created,
      doneSteps: done,
      nextReviewDate,
    });
    existingIds.add(nid);
    added++;
  });

  if (added > 0) {
    if (!docs.some((d) => d.id === legacyDocId)) {
      docs.push({
        id: legacyDocId,
        title: "Sổ Lỗi Sai (Đã chuyển đổi)",
        subject: "Tổng hợp",
        summary: "Dữ liệu được tự động chuyển đổi từ Sổ Lỗi Sai cũ để tiếp tục ôn theo lịch 1-3-7-14 ngày.",
        createdDate: _todayISO(),
      });
    }
    _saveJsonLS(MIND_DOCS_KEY, docs);
    _saveJsonLS(MIND_NOTES_KEY, notes);
  }
  try { localStorage.setItem(MIND_MIGRATED_KEY, "1"); } catch {}
}

function _getDueNotes(notes, filterType = "all", filterSubject = "all") {
  const today = _todayISO();
  return notes.filter((n) => {
    const done = Array.isArray(n.doneSteps) ? n.doneSteps : [];
    const nextStep = SR_STEPS.find((d) => !done.includes(d));
    if (!nextStep) return false;
    const dueDate = n.nextReviewDate || _addDaysISO(n.createdDate || today, nextStep);
    if (dueDate > today) return false;
    if (filterType === "mistake" && n.type !== "mistake") return false;
    if (filterSubject !== "all" && n.subject !== filterSubject) return false;
    return true;
  });
}

function _noteTypeLabel(t) {
  if (t === "formula") return "Công thức";
  if (t === "mistake") return "Lỗi sai";
  return "Ý chính";
}

function switchNoteSubpane(tabName) {
  _activeNoteTab = ["review", "docs", "upload"].includes(tabName) ? tabName : "review";
  document.querySelectorAll(".mind-note-tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.noteTab === _activeNoteTab);
  });
  document.querySelectorAll("#mind-sub-notes .note-subpane").forEach((p) => {
    const isMatch = p.id === `note-pane-${_activeNoteTab}`;
    p.style.display = isMatch ? "block" : "none";
    p.classList.toggle("active", isMatch);
  });
  if (_activeNoteTab === "review") renderFlashcardStage();
  else if (_activeNoteTab === "docs") renderDocsAndNotes();
}

document.querySelectorAll(".mind-note-tab-btn").forEach((b) => {
  b.addEventListener("click", () => switchNoteSubpane(b.dataset.noteTab));
});

function _refreshSubjectFilterOptions(notes) {
  const sel = document.getElementById("noteSubjectFilter");
  if (!sel) return;
  const subjects = Array.from(new Set(notes.map((n) => n.subject).filter(Boolean))).sort();
  const prev = _noteFilterSubject;
  sel.innerHTML = `<option value="all">Mọi môn học (${notes.length})</option>` +
    subjects.map((s) => `<option value="${_escHtml(s)}">${_escHtml(s)}</option>`).join("");
  sel.value = subjects.includes(prev) ? prev : "all";
  _noteFilterSubject = sel.value;
}

function renderFlashcardStage() {
  const stage = document.getElementById("noteFlashcardStage");
  if (!stage) return;
  const docs = _loadJsonLS(MIND_DOCS_KEY, []);
  const notes = _loadJsonLS(MIND_NOTES_KEY, []);
  _refreshSubjectFilterOptions(notes);

  const allDue = _getDueNotes(notes, "all", "all");
  const badge = document.getElementById("mindDueBadge");
  if (badge) {
    badge.textContent = `${allDue.length} thẻ cần ôn hôm nay`;
    badge.className = allDue.length > 0 ? "pill warn" : "pill ok";
  }

  const dueList = _getDueNotes(notes, _noteFilterType, _noteFilterSubject);
  if (!dueList.length) {
    stage.innerHTML = `
      <div class="flashcard-shell" style="text-align:center;padding:24px 16px">
        <div style="font-size:1.05rem;font-weight:700;color:#86EFAC;margin-bottom:6px">${notes.length ? "🎉 Bạn đã hoàn thành thẻ đến hạn hôm nay!" : "Chưa có thẻ Note nào để ôn"}</div>
        <div style="font-size:0.85rem;color:var(--muted);margin-bottom:14px">${notes.length ? "Có thể chuyển sang Tài liệu & Note để xem lại toàn bộ hoặc tải thêm tài liệu mới." : "Tải ảnh bài học/PDF hoặc thêm Note thủ công để hệ thống tự lên lịch ôn 1-3-7-14 ngày."}</div>
        <button type="button" class="btn-primary" id="fcGoUploadBtn" style="margin-top:0;width:auto;padding:9px 18px">📤 Tải tài liệu / Tạo Note ngay</button>
      </div>
    `;
    document.getElementById("fcGoUploadBtn")?.addEventListener("click", () => switchNoteSubpane("upload"));
    return;
  }

  if (_fcIndex >= dueList.length) _fcIndex = 0;
  const card = dueList[_fcIndex];
  const docObj = docs.find((d) => d.id === card.docId);
  const doneArr = Array.isArray(card.doneSteps) ? card.doneSteps : [];
  const nextStep = SR_STEPS.find((d) => !doneArr.includes(d)) || 1;
  const typeCls = `type-${card.type || "key_point"}`;

  stage.innerHTML = `
    <div class="flashcard-shell">
      <div class="flashcard-top">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span class="note-type-badge ${typeCls}">${_noteTypeLabel(card.type)}</span>
          <span class="pill">${_escHtml(card.subject || "Tổng hợp")}</span>
          <span style="font-size:0.82rem;color:var(--muted)">${_escHtml(card.topic || "")}</span>
        </div>
        <span class="pill">Thẻ ${_fcIndex + 1}/${dueList.length} • Mốc +${nextStep}d</span>
      </div>

      <div class="flashcard-face" id="fcFlipSurface" role="button" tabindex="0" title="Bấm để lật thẻ">
        <div class="flashcard-q">${_escHtml(card.front)}</div>
        ${_fcFlipped ? `
          <div style="border-top:1px solid rgba(255,255,255,0.12);padding-top:10px;margin-top:4px">
            <div class="flashcard-a">✅ ${_escHtml(card.back)}</div>
            ${card.note_detail ? `<div class="flashcard-detail" style="margin-top:6px">💡 ${_escHtml(card.note_detail)}</div>` : ""}
            ${(() => {
              const imgs = Array.isArray(docObj?.images) && docObj.images.length ? docObj.images : (docObj?.imageDataUrl ? [docObj.imageDataUrl] : []);
              return imgs.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${imgs.map((src) => `<img src="${src}" alt="Ảnh tài liệu" style="max-height:200px;max-width:100%;border-radius:10px;border:1px solid rgba(255,255,255,0.14);object-fit:contain" />`).join("")}</div>` : "";
            })()}
            <div class="flashcard-src" style="margin-top:6px">📄 Nguồn: ${_escHtml(docObj?.title || "Ghi chú cá nhân")}</div>
          </div>
        ` : `<div style="font-size:0.8rem;color:#93C5FD;margin-top:6px">👆 Bấm vào thẻ để lật xem đáp án &amp; giải thích</div>`}
      </div>

      ${_fcFlipped ? `
        <div class="flashcard-actions">
          <button type="button" class="fc-rate-btn forgot" data-rate="forgot">Quên (ôn ngày mai)</button>
          <button type="button" class="fc-rate-btn blurry" data-rate="blurry">Nhớ mờ (+1 ngày)</button>
          <button type="button" class="fc-rate-btn solid" data-rate="solid">Nhớ chắc (lên mốc)</button>
        </div>
      ` : `
        <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px">
          <button type="button" class="btn-sec btn-xs" id="fcSkipNextBtn">Bỏ qua thẻ sau →</button>
          <button type="button" class="btn-primary" id="fcRevealBtn" style="margin-top:0;width:auto;padding:9px 20px">Lật xem đáp án</button>
        </div>
      `}
    </div>
  `;

  const flipFn = () => {
    _fcFlipped = !_fcFlipped;
    renderFlashcardStage();
  };
  document.getElementById("fcFlipSurface")?.addEventListener("click", flipFn);
  document.getElementById("fcRevealBtn")?.addEventListener("click", () => {
    _fcFlipped = true;
    renderFlashcardStage();
  });
  document.getElementById("fcSkipNextBtn")?.addEventListener("click", () => {
    _fcIndex = (_fcIndex + 1) % dueList.length;
    _fcFlipped = false;
    renderFlashcardStage();
  });

  stage.querySelectorAll(".fc-rate-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rate = btn.dataset.rate;
      const allNotes = _loadJsonLS(MIND_NOTES_KEY, []);
      const target = allNotes.find((x) => x.id === card.id);
      if (target) {
        const today = _todayISO();
        target.doneSteps = Array.isArray(target.doneSteps) ? target.doneSteps : [];
        if (rate === "forgot") {
          target.doneSteps = [];
          target.nextReviewDate = _addDaysISO(today, 1);
        } else if (rate === "blurry") {
          target.nextReviewDate = _addDaysISO(today, 1);
        } else {
          const curStep = SR_STEPS.find((d) => !target.doneSteps.includes(d));
          if (curStep) target.doneSteps.push(curStep);
          const nextAfter = SR_STEPS.find((d) => !target.doneSteps.includes(d));
          target.nextReviewDate = nextAfter ? _addDaysISO(today, nextAfter) : "9999-12-31";
        }
        _saveJsonLS(MIND_NOTES_KEY, allNotes);
      }
      _fcFlipped = false;
      renderFlashcardStage();
    });
  });
}

function renderDocsAndNotes() {
  const box = document.getElementById("mindDocsList");
  if (!box) return;
  const docs = _loadJsonLS(MIND_DOCS_KEY, []);
  const notes = _loadJsonLS(MIND_NOTES_KEY, []);
  if (!docs.length && !notes.length) {
    box.innerHTML = `<p style="color:var(--muted);margin:0">Chưa có tài liệu nào. Hãy bấm <strong>+ Thêm Note thủ công</strong> hoặc qua mục <strong>Tải tài liệu &amp; Quiz</strong> để AI tự tạo bộ Note.</p>`;
    return;
  }

  // Group orphan notes if any
  const docIds = new Set(docs.map((d) => d.id));
  const groups = [...docs];
  const orphans = notes.filter((n) => !docIds.has(n.docId));
  if (orphans.length) {
    groups.push({ id: "doc_misc", title: "Ghi chú lẻ", subject: "Tổng hợp", summary: "", createdDate: _todayISO() });
  }

  box.innerHTML = "";
  groups.forEach((doc) => {
    const docNotes = notes.filter((n) => (doc.id === "doc_misc" ? !docIds.has(n.docId) : n.docId === doc.id));
    if (!docNotes.length && doc.id === "doc_misc") return;
    const isOpen = _expandedDocId === doc.id || groups.length === 1;
    const wrap = document.createElement("div");
    wrap.className = "doc-group-card";
    wrap.innerHTML = `
      <div class="doc-group-head">
        <div style="min-width:0">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="pill">${_escHtml(doc.subject || "Tổng hợp")}</span>
            <strong>${_escHtml(doc.title || "Tài liệu")}</strong>
          </div>
          ${doc.summary ? `<div style="font-size:0.8rem;color:var(--muted);margin-top:4px">${_escHtml(doc.summary)}</div>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
          <span class="pill">${docNotes.length} note</span>
          <button type="button" class="btn-sec btn-xs btn-danger del-doc-btn" title="Xóa tài liệu">Xóa</button>
        </div>
      </div>
      <div class="doc-notes-body" style="display:${isOpen ? "flex" : "none"}">
        ${(() => {
          const imgs = Array.isArray(doc.images) && doc.images.length ? doc.images : (doc.imageDataUrl ? [doc.imageDataUrl] : []);
          return imgs.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${imgs.map((src) => `<img src="${src}" alt="Ảnh tài liệu" style="max-height:220px;max-width:100%;border-radius:10px;border:1px solid rgba(255,255,255,0.14);object-fit:contain" />`).join("")}</div>` : "";
        })()}
        ${docNotes.length ? docNotes.map((n) => `
          <div class="doc-note-item">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span class="note-type-badge type-${n.type || "key_point"}">${_noteTypeLabel(n.type)}</span>
                <strong style="font-size:0.84rem">${_escHtml(n.topic || "")}</strong>
              </div>
              <button type="button" class="btn-sec btn-xs btn-danger del-note-btn" data-nid="${_escHtml(n.id)}">Xóa</button>
            </div>
            <div style="font-size:0.85rem;color:#F8FAFC;margin-bottom:3px"><strong>Hỏi / Ý:</strong> ${_escHtml(n.front)}</div>
            <div style="font-size:0.84rem;color:#86EFAC"><strong>Đáp án:</strong> ${_escHtml(n.back)}</div>
            ${n.note_detail ? `<div style="font-size:0.8rem;color:var(--muted);margin-top:3px">💡 ${_escHtml(n.note_detail)}</div>` : ""}
          </div>
        `).join("") : `<div style="font-size:0.82rem;color:var(--muted)">Tài liệu này chưa có ghi chú nào.</div>`}
      </div>
    `;

    wrap.querySelector(".doc-group-head").addEventListener("click", (ev) => {
      if (ev.target.closest(".del-doc-btn")) return;
      _expandedDocId = _expandedDocId === doc.id ? null : doc.id;
      renderDocsAndNotes();
    });
    wrap.querySelector(".del-doc-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!confirm(`Xóa tài liệu "${doc.title}" và toàn bộ ${docNotes.length} note bên trong?`)) return;
      const nextDocs = _loadJsonLS(MIND_DOCS_KEY, []).filter((d) => d.id !== doc.id);
      const nextNotes = _loadJsonLS(MIND_NOTES_KEY, []).filter((n) => n.docId !== doc.id);
      _saveJsonLS(MIND_DOCS_KEY, nextDocs);
      _saveJsonLS(MIND_NOTES_KEY, nextNotes);
      renderNotesModule();
    });
    wrap.querySelectorAll(".del-note-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nid = btn.dataset.nid;
        const nextNotes = _loadJsonLS(MIND_NOTES_KEY, []).filter((n) => n.id !== nid);
        _saveJsonLS(MIND_NOTES_KEY, nextNotes);
        renderNotesModule();
      });
    });
    box.appendChild(wrap);
  });
}

function renderNotesModule() {
  migrateLegacyErrorsToNotes();
  renderFlashcardStage();
  if (_activeNoteTab === "docs") renderDocsAndNotes();
}

function renderMindErrors() {
  renderNotesModule();
}

document.querySelectorAll(".note-filter-btn").forEach((b) => {
  b.addEventListener("click", () => {
    _noteFilterType = b.dataset.nfilter || "all";
    document.querySelectorAll(".note-filter-btn").forEach((x) => x.classList.toggle("active", x === b));
    _fcIndex = 0;
    _fcFlipped = false;
    renderFlashcardStage();
  });
});

document.getElementById("noteSubjectFilter")?.addEventListener("change", (e) => {
  _noteFilterSubject = e.target.value || "all";
  _fcIndex = 0;
  _fcFlipped = false;
  renderFlashcardStage();
});

document.getElementById("toggleManualNoteBtn")?.addEventListener("click", () => {
  const wrap = document.getElementById("manualNoteFormWrap");
  const upWrap = document.getElementById("docsUploadFormWrap");
  if (upWrap) upWrap.style.display = "none";
  if (!wrap) return;
  wrap.style.display = wrap.style.display === "none" ? "block" : "none";
});
document.getElementById("cancelManualNoteBtn")?.addEventListener("click", () => {
  const wrap = document.getElementById("manualNoteFormWrap");
  if (wrap) wrap.style.display = "none";
});

document.getElementById("toggleDocsUploadBtn")?.addEventListener("click", () => {
  const upWrap = document.getElementById("docsUploadFormWrap");
  const manualWrap = document.getElementById("manualNoteFormWrap");
  if (manualWrap) manualWrap.style.display = "none";
  if (!upWrap) return;
  upWrap.style.display = upWrap.style.display === "none" ? "block" : "none";
});
document.getElementById("cancelDocsUploadBtn")?.addEventListener("click", () => {
  const upWrap = document.getElementById("docsUploadFormWrap");
  if (upWrap) upWrap.style.display = "none";
});

function _compressImageToDataUrl(file, maxDim = 760, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Không đọc được tệp ảnh."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Định dạng ảnh không hợp lệ."));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

document.getElementById("docsQuickUploadForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fileEl = document.getElementById("docsUploadFile");
  const titleEl = document.getElementById("docsUploadTitle");
  const subjEl = document.getElementById("docsUploadSubject");
  const noteEl = document.getElementById("docsUploadNote");
  const statusEl = document.getElementById("docsUploadStatus");
  const btnEl = document.getElementById("docsUploadSubmitBtn");

  const files = Array.from(fileEl?.files || []);
  const firstFile = files[0] || null;
  const docTitle = (titleEl?.value || "").trim() || (firstFile ? firstFile.name : "Tài liệu ôn tập");
  const docSubj = (subjEl?.value || "").trim() || "Tổng hợp";
  const reminderNote = (noteEl?.value || "").trim();

  btnEl.disabled = true;
  btnEl.textContent = "Đang lưu...";
  try {
    const images = [];
    const fileNames = [];
    let fileSummary = reminderNote;

    for (const f of files.slice(0, 10)) {
      fileNames.push(f.name);
      if (f.type && f.type.startsWith("image/")) {
        const dataUrl = await _compressImageToDataUrl(f, 720, 0.68);
        images.push(dataUrl);
      } else if (/\.(txt|md)$/i.test(f.name)) {
        const txt = (await f.text()).trim();
        if (!fileSummary && txt) fileSummary = txt.slice(0, 260);
      }
    }
    if (!fileSummary && fileNames.length) {
      fileSummary = `Đã đính kèm ${fileNames.length} tệp: ${fileNames.join(", ")}`;
    }

    const today = _todayISO();
    const docs = _loadJsonLS(MIND_DOCS_KEY, []);
    const notes = _loadJsonLS(MIND_NOTES_KEY, []);
    const docId = "doc_local_" + Date.now().toString(36);

    docs.unshift({
      id: docId,
      title: docTitle,
      subject: docSubj,
      summary: fileSummary || "Tài liệu lưu cục bộ để nhắc ôn cách quãng 1-3-7-14 ngày.",
      images,
      imageDataUrl: images[0] || "",
      createdDate: today,
    });

    notes.unshift({
      id: "note_local_" + Date.now().toString(36),
      docId,
      type: "key_point",
      subject: docSubj,
      topic: "Nhắc ôn tài liệu",
      front: `Ôn tập tài liệu: ${docTitle}`,
      back: reminderNote || (images.length ? `Mở ${images.length} ảnh tài liệu bên dưới để tự kiểm tra lại kiến thức.` : "Xem lại nội dung trọng tâm của tài liệu này."),
      note_detail: fileNames.length ? `Tệp: ${fileNames.join(", ")}` : "",
      createdDate: today,
      doneSteps: [],
      nextReviewDate: today,
    });

    _saveJsonLS(MIND_DOCS_KEY, docs);
    _saveJsonLS(MIND_NOTES_KEY, notes);
    _expandedDocId = docId;
    renderNotesModule();
    renderDocsAndNotes();
    e.target.reset();
    if (statusEl) statusEl.textContent = `✅ Đã lưu "${docTitle}" (${images.length} ảnh) & đặt lịch nhắc ôn 1-3-7-14 ngày!`;
  } catch (err) {
    if (statusEl) statusEl.textContent = `❌ ${err.message}`;
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = "+ Lưu & Đặt lịch nhắc ôn";
  }
});

document.getElementById("mindManualNoteForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const docTitle = document.getElementById("manualNoteDocTitle").value.trim() || "Ghi chú tự nhập";
  const subject = document.getElementById("manualNoteSubject").value || "Kỹ năng / Khác";
  const type = document.getElementById("manualNoteType").value || "key_point";
  const topic = document.getElementById("manualNoteTopic").value.trim();
  const front = document.getElementById("manualNoteFront").value.trim();
  const back = document.getElementById("manualNoteBack").value.trim();
  const note_detail = document.getElementById("manualNoteDetail").value.trim();
  const today = _todayISO();

  const docs = _loadJsonLS(MIND_DOCS_KEY, []);
  let doc = docs.find((d) => d.title.toLowerCase() === docTitle.toLowerCase());
  if (!doc) {
    doc = { id: "doc_" + Date.now().toString(36), title: docTitle, subject, summary: "", createdDate: today };
    docs.unshift(doc);
    _saveJsonLS(MIND_DOCS_KEY, docs);
  }
  const notes = _loadJsonLS(MIND_NOTES_KEY, []);
  notes.unshift({
    id: "note_" + Date.now().toString(36),
    docId: doc.id,
    type,
    subject,
    topic,
    front,
    back,
    note_detail,
    createdDate: today,
    doneSteps: [],
    nextReviewDate: today,
  });
  _saveJsonLS(MIND_NOTES_KEY, notes);
  _expandedDocId = doc.id;
  e.target.reset();
  document.getElementById("manualNoteFormWrap").style.display = "none";
  renderNotesModule();
  renderDocsAndNotes();
});

async function _pushMindHabits(items, btn, originalLabel, phase = "7d") {
  btn.disabled = true;
  try {
    const res = await fetch("/api/habits/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, phase }),
    });
    const data = await parseApiResponse(res, "Không thể đưa vào Checklist");
    btn.textContent = `Đã thêm ${data.added} mục!`;
    setTimeout(() => { btn.textContent = originalLabel; btn.disabled = false; }, 2000);
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
  }
}

document.getElementById("syncDueNotesBtn")?.addEventListener("click", (ev) => {
  const notes = _loadJsonLS(MIND_NOTES_KEY, []);
  const due = _getDueNotes(notes, "all", "all");
  const habits = due.map((n) => `[Ôn ${_noteTypeLabel(n.type)}] ${n.subject} — ${n.topic}: ${n.front}`);
  if (!habits.length) {
    alert("Hiện chưa có thẻ nào đến hạn ôn hôm nay!");
    return;
  }
  _pushMindHabits(habits, ev.currentTarget, "+ Đưa thẻ đến hạn vào Checklist", "7d");
});

// Audience Strategies, Subjects & 10 Methods
function renderMindMethodsAndSubjects() {
  document.querySelectorAll(".mind-aud-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.aud === _mindAudience);
  });

  const dict = SUBJECT_GUIDES_BY_AUDIENCE[_mindAudience] || SUBJECT_GUIDES_UNI;
  const keys = Object.keys(dict);
  if (!dict[_activeMindSubject]) _activeMindSubject = keys[0];

  const subjChips = document.getElementById("mindSubjectChips");
  const subjDetail = document.getElementById("mindSubjectDetail");
  if (subjChips && subjDetail) {
    subjChips.innerHTML = keys.map((k) => `
      <button type="button" class="goal-chip ${k === _activeMindSubject ? "active" : ""}" data-subj="${_escHtml(k)}">${_escHtml(k)}</button>
    `).join("");
    subjChips.querySelectorAll(".goal-chip").forEach((c) => {
      c.addEventListener("click", () => {
        _activeMindSubject = c.dataset.subj;
        renderMindMethodsAndSubjects();
      });
    });
    const info = dict[_activeMindSubject];
    subjDetail.innerHTML = `
      <div class="body-wk-day">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <h4 style="margin:0">${_escHtml(_activeMindSubject)} — ${_escHtml(info.core)}</h4>
          <button type="button" class="btn-sec btn-xs" id="syncSubjStrategyBtn">+ Đưa chiến lược vào Checklist</button>
        </div>
        <ul class="body-wk-ex-list">${info.steps.map((s) => `<li>${_escHtml(s)}</li>`).join("")}</ul>
      </div>
    `;
    document.getElementById("syncSubjStrategyBtn")?.addEventListener("click", (ev) => {
      const habit = `[Học tập] ${_activeMindSubject}: ${info.core}`;
      _pushMindHabits([habit], ev.currentTarget, "+ Đưa chiến lược vào Checklist", "7d");
    });
  }

  const mGrid = document.getElementById("mindMethodsGrid");
  if (mGrid) {
    mGrid.innerHTML = "";
    STUDY_METHODS_DOC19.forEach((m) => {
      const card = document.createElement("div");
      card.className = "body-wk-day";
      card.innerHTML = `
        <h4>${_escHtml(m.title)}</h4>
        <p style="font-size:0.84rem;color:var(--muted);margin:0 0 10px;line-height:1.5">${_escHtml(m.desc)}</p>
        <button type="button" class="btn-sec btn-xs">+ Thêm vào Checklist</button>
      `;
      card.querySelector("button").addEventListener("click", (ev) => {
        _pushMindHabits([m.habit], ev.currentTarget, "+ Thêm vào Checklist", "7d");
      });
      mGrid.appendChild(card);
    });
  }
}

document.querySelectorAll(".mind-aud-btn").forEach((b) => {
  b.addEventListener("click", () => {
    const aud = b.dataset.aud;
    if (!SUBJECT_GUIDES_BY_AUDIENCE[aud]) return;
    _mindAudience = aud;
    try { localStorage.setItem(MIND_AUDIENCE_KEY, aud); } catch {}
    _activeMindSubject = Object.keys(SUBJECT_GUIDES_BY_AUDIENCE[aud])[0];
    renderMindMethodsAndSubjects();
  });
});

// Exam Countdown & Automatic Study Planner
function _daysUntilISO(dateStr) {
  if (!dateStr) return 0;
  const today = new Date(_todayISO() + "T00:00:00");
  const target = new Date(dateStr + "T00:00:00");
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function renderMindExams() {
  const box = document.getElementById("mindExamsList");
  if (!box) return;
  const list = _loadJsonLS(MIND_EXAMS_KEY, []);
  if (!list.length) {
    box.innerHTML = `<div style="color:var(--muted);font-size:0.86rem;text-align:center;padding:12px">Chưa có lịch ôn thi nào. Hãy nhập môn thi sắp tới để app tự chia lộ trình học từng giai đoạn.</div>`;
    return;
  }
  const sorted = [...list].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  box.innerHTML = "";
  sorted.forEach((ex) => {
    const days = _daysUntilISO(ex.date);
    const ch = Math.max(1, Number(ex.chapters) || 1);
    let badgeCls = "pill ok";
    let badgeTxt = `Còn ${days} ngày`;
    if (days < 0) { badgeCls = "pill"; badgeTxt = "Đã qua ngày thi"; }
    else if (days === 0) { badgeCls = "pill warn"; badgeTxt = "🔥 Thi hôm nay!"; }
    else if (days <= 3) { badgeCls = "pill warn"; badgeTxt = `⚡ Còn ${days} ngày`; }

    const studyDays = Math.max(1, Math.round(Math.max(1, days) * 0.7));
    const reviewDays = Math.max(1, Math.max(1, days) - studyDays);
    const pace = (ch / studyDays).toFixed(1).replace(/\.0$/, "");

    const phases = [
      `Giai đoạn 1 (${studyDays} ngày đầu): Học sâu & làm bài tập ${ch} chương/chủ đề (~${pace} chương/ngày), áp dụng Blurting + Sổ Lỗi Sai.`,
      `Giai đoạn 2 (${Math.max(1, reviewDays - 1)} ngày tiếp): Luyện đề thi các khóa trước (Past Paper) bấm giờ thật & xử lý các dạng hay mất điểm.`,
      `Ngày cuối trước thi: Tổng duyệt Sổ Lỗi Sai 1-3-7-14, đọc lại tờ công thức 1 trang A4 và ngủ đủ giấc trước giờ thi.`,
    ];

    const card = document.createElement("div");
    card.className = "exam-plan-card";
    card.innerHTML = `
      <div class="exam-plan-head">
        <div>
          <strong style="font-size:0.98rem">${_escHtml(ex.name)}</strong>
          <div style="font-size:0.8rem;color:var(--muted);margin-top:2px">Ngày thi: ${_escHtml(ex.date)} • ${ch} chương/chủ đề${ex.note ? ` • ${_escHtml(ex.note)}` : ""}</div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span class="${badgeCls}">${badgeTxt}</span>
          <button type="button" class="btn-sec btn-xs sync-exam-btn">+ Checklist</button>
          <button type="button" class="btn-sec btn-xs del-exam-btn">Xóa</button>
        </div>
      </div>
      <ul class="exam-phase-list">${phases.map((p) => `<li>${_escHtml(p)}</li>`).join("")}</ul>
    `;
    card.querySelector(".sync-exam-btn").addEventListener("click", (ev) => {
      const habits = [
        `[Ôn thi ${ex.name}] Học ~${pace} chương/ngày (${ch} chương) + ghi Sổ Lỗi Sai`,
        `[Ôn thi ${ex.name}] Luyện đề thi cũ bấm giờ thật & ôn lại lỗi sai trước ngày ${ex.date}`,
      ];
      _pushMindHabits(habits, ev.currentTarget, "+ Checklist", "7d");
    });
    card.querySelector(".del-exam-btn").addEventListener("click", () => {
      const next = _loadJsonLS(MIND_EXAMS_KEY, []).filter((x) => x.id !== ex.id);
      _saveJsonLS(MIND_EXAMS_KEY, next);
      renderMindExams();
    });
    box.appendChild(card);
  });
}

document.getElementById("mindExamForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const arr = _loadJsonLS(MIND_EXAMS_KEY, []);
  arr.unshift({
    id: "ex_" + Date.now().toString(36),
    name: document.getElementById("examName").value.trim(),
    date: document.getElementById("examDate").value,
    chapters: Number(document.getElementById("examChapters").value) || 1,
    note: document.getElementById("examNote").value.trim(),
  });
  _saveJsonLS(MIND_EXAMS_KEY, arr.slice(0, 20));
  e.target.reset();
  renderMindExams();
});

// Eisenhower Deadline Matrix
const EISEN_QUADS = [
  { id: "q1", title: "🔥 Làm ngay", sub: "Khẩn cấp & Quan trọng" },
  { id: "q2", title: "📅 Lên lịch", sub: "Quan trọng, chưa khẩn cấp" },
  { id: "q3", title: "🤝 Nhờ / Chia việc", sub: "Khẩn cấp, ít quan trọng" },
  { id: "q4", title: "🧹 Cắt giảm / Làm sau", sub: "Không khẩn, ít quan trọng" },
];

function renderMindDeadlines() {
  const grid = document.getElementById("mindEisenhowerGrid");
  if (!grid) return;
  const all = _loadJsonLS(MIND_DEADLINES_KEY, []);
  grid.innerHTML = "";
  EISEN_QUADS.forEach((q) => {
    const items = all.filter((x) => x.quad === q.id).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    const quadEl = document.createElement("div");
    quadEl.className = `eisen-quad ${q.id}`;
    quadEl.innerHTML = `
      <div class="eisen-quad-head">
        <span>${q.title}</span>
        <span style="font-size:0.74rem;color:var(--muted);font-weight:500">${q.sub} (${items.length})</span>
      </div>
      <div class="eisen-list" style="display:flex;flex-direction:column;gap:7px"></div>
    `;
    const listEl = quadEl.querySelector(".eisen-list");
    if (!items.length) {
      listEl.innerHTML = `<div style="font-size:0.78rem;color:var(--muted);opacity:0.75;padding:4px 2px">Trống</div>`;
    } else {
      items.forEach((it) => {
        const d = _daysUntilISO(it.date);
        const dTxt = d < 0 ? "Quá hạn" : (d === 0 ? "Hôm nay!" : `Còn ${d} ngày`);
        const row = document.createElement("div");
        row.className = `eisen-item ${it.done ? "done" : ""}`;
        row.innerHTML = `
          <label class="eisen-item-main">
            <input type="checkbox" ${it.done ? "checked" : ""} />
            <div>
              <div class="eisen-item-title">${_escHtml(it.title)}</div>
              <div class="eisen-item-meta">Hạn: ${_escHtml(it.date)} • ${dTxt}</div>
            </div>
          </label>
          <div class="eisen-item-actions">
            <button type="button" class="btn-sec btn-xs dl-sync-btn" title="Đưa vào Checklist">+✓</button>
            <button type="button" class="btn-sec btn-xs dl-del-btn" title="Xóa">✕</button>
          </div>
        `;
        row.querySelector("input").addEventListener("change", (ev) => {
          const next = _loadJsonLS(MIND_DEADLINES_KEY, []);
          const found = next.find((x) => x.id === it.id);
          if (found) found.done = ev.target.checked;
          _saveJsonLS(MIND_DEADLINES_KEY, next);
          renderMindDeadlines();
        });
        row.querySelector(".dl-sync-btn").addEventListener("click", (ev) => {
          _pushMindHabits([`[Deadline ${it.date}] ${it.title}`], ev.currentTarget, "+✓", "7d");
        });
        row.querySelector(".dl-del-btn").addEventListener("click", () => {
          const next = _loadJsonLS(MIND_DEADLINES_KEY, []).filter((x) => x.id !== it.id);
          _saveJsonLS(MIND_DEADLINES_KEY, next);
          renderMindDeadlines();
        });
        listEl.appendChild(row);
      });
    }
    grid.appendChild(quadEl);
  });
}

document.getElementById("mindDeadlineForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const arr = _loadJsonLS(MIND_DEADLINES_KEY, []);
  arr.unshift({
    id: "dl_" + Date.now().toString(36),
    title: document.getElementById("dlTitle").value.trim(),
    date: document.getElementById("dlDate").value,
    quad: document.getElementById("dlQuad").value || "q1",
    done: false,
  });
  _saveJsonLS(MIND_DEADLINES_KEY, arr.slice(0, 40));
  e.target.reset();
  renderMindDeadlines();
});

// Life Skills, University/Career Skills, 10-10-10 Decisions & 3-Min Reflection
function renderLifeSkillsSection() {
  const grid = document.getElementById("lifeSkillsGrid");
  if (grid) {
    grid.innerHTML = "";
    const filtered = LIFE_SKILLS_PILLARS.filter((sk) => _skillCatFilter === "all" || sk.cat === _skillCatFilter);
    filtered.forEach((sk) => {
      const card = document.createElement("div");
      card.className = "body-wk-day";
      card.innerHTML = `
        <h4>${_escHtml(sk.title)}</h4>
        <p style="font-size:0.84rem;color:var(--muted);margin:0 0 10px;line-height:1.5">${_escHtml(sk.desc)}</p>
        <button type="button" class="btn-sec btn-xs">+ Đưa bài tập vào Checklist</button>
      `;
      card.querySelector("button").addEventListener("click", (ev) => {
        _pushMindHabits([sk.drill], ev.currentTarget, "+ Đưa bài tập vào Checklist", "30d");
      });
      grid.appendChild(card);
    });
  }
  renderMindDecisions();
  renderMindReflections();
}

document.querySelectorAll(".skill-cat-btn").forEach((b) => {
  b.addEventListener("click", () => {
    _skillCatFilter = b.dataset.scat || "all";
    document.querySelectorAll(".skill-cat-btn").forEach((x) => x.classList.toggle("active", x === b));
    renderLifeSkillsSection();
  });
});

function renderMindDecisions() {
  const list = _loadJsonLS(MIND_DECISIONS_KEY, []);
  const box = document.getElementById("mindDecisionsList");
  if (!box) return;
  if (!list.length) { box.innerHTML = ""; return; }
  box.innerHTML = list.slice(0, 6).map((d, idx) => `
    <div class="body-finding-card">
      <div class="body-finding-head">
        <strong>${_escHtml(d.problem)}</strong>
        <button type="button" class="btn-sec btn-xs del-dec-btn" data-idx="${idx}">Xóa</button>
      </div>
      <div style="font-size:0.81rem;color:var(--muted);margin-bottom:5px">10p: ${_escHtml(d.m10)} • 10 tháng: ${_escHtml(d.mo10)} • 10 năm: ${_escHtml(d.y10)}</div>
      <div style="font-size:0.85rem;color:#86efac"><strong>Chốt hành động:</strong> ${_escHtml(d.action)}</div>
    </div>
  `).join("");
  box.querySelectorAll(".del-dec-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const arr = _loadJsonLS(MIND_DECISIONS_KEY, []);
      arr.splice(Number(b.dataset.idx), 1);
      _saveJsonLS(MIND_DECISIONS_KEY, arr);
      renderMindDecisions();
    });
  });
}

document.getElementById("mindDecisionForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const arr = _loadJsonLS(MIND_DECISIONS_KEY, []);
  arr.unshift({
    problem: document.getElementById("decProblem").value.trim(),
    m10: document.getElementById("dec10m").value.trim(),
    mo10: document.getElementById("dec10mo").value.trim(),
    y10: document.getElementById("dec10y").value.trim(),
    action: document.getElementById("decAction").value.trim(),
    date: _todayISO(),
  });
  _saveJsonLS(MIND_DECISIONS_KEY, arr.slice(0, 20));
  e.target.reset();
  renderMindDecisions();
});

function renderMindReflections() {
  const list = _loadJsonLS(MIND_REFLECT_KEY, []);
  const box = document.getElementById("mindReflectList");
  if (!box) return;
  if (!list.length) { box.innerHTML = ""; return; }
  box.innerHTML = list.slice(0, 7).map((r, idx) => `
    <div class="body-finding-card">
      <div class="body-finding-head">
        <strong>Ngày ${_escHtml(r.date)}</strong>
        <button type="button" class="btn-sec btn-xs del-ref-btn" data-idx="${idx}">Xóa</button>
      </div>
      <div style="font-size:0.84rem;color:#86efac">✓ Làm tốt: ${_escHtml(r.win)}</div>
      <div style="font-size:0.83rem;color:var(--muted)">✎ Bài học: ${_escHtml(r.lesson)}</div>
      <div style="font-size:0.84rem;color:#bae6fd">🎯 Ưu tiên ngày mai: ${_escHtml(r.next)}</div>
    </div>
  `).join("");
  box.querySelectorAll(".del-ref-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const arr = _loadJsonLS(MIND_REFLECT_KEY, []);
      arr.splice(Number(b.dataset.idx), 1);
      _saveJsonLS(MIND_REFLECT_KEY, arr);
      renderMindReflections();
    });
  });
}

document.getElementById("mindReflectForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const arr = _loadJsonLS(MIND_REFLECT_KEY, []);
  arr.unshift({
    date: _todayISO(),
    win: document.getElementById("refWin").value.trim(),
    lesson: document.getElementById("refLesson").value.trim(),
    next: document.getElementById("refNext").value.trim(),
  });
  _saveJsonLS(MIND_REFLECT_KEY, arr.slice(0, 30));
  e.target.reset();
  renderMindReflections();
});

function initMindsetTabOnOpen() {
  if (_mindTabInit) return;
  _mindTabInit = true;
  renderMindTimer();
  renderRecallNotes();
  renderMindErrors();
  renderMindExams();
  renderMindDeadlines();
  renderExpenseTracker();
  renderMindMethodsAndSubjects();
  renderLifeSkillsSection();
}

// ==================== WELCOME OVERVIEW MODAL (5H SNOOZE) ====================
const WELCOME_HIDE_UNTIL_KEY = "mog_welcome_hide_until_v1";
const WELCOME_SNOOZE_MS = 5 * 60 * 60 * 1000;
let _welcomeShownThisSession = false;

function openWelcomeModal() {
  const modal = document.getElementById("welcomeModal");
  if (!modal) return;
  const hideCheck = document.getElementById("welcomeHide5hCheck");
  if (hideCheck) {
    const hideUntil = Number(localStorage.getItem(WELCOME_HIDE_UNTIL_KEY) || 0);
    hideCheck.checked = hideUntil > Date.now();
  }
  modal.classList.add("open");
}

function closeWelcomeModal() {
  const modal = document.getElementById("welcomeModal");
  if (!modal || !modal.classList.contains("open")) return;
  const hideCheck = document.getElementById("welcomeHide5hCheck");
  try {
    if (hideCheck && hideCheck.checked) {
      localStorage.setItem(WELCOME_HIDE_UNTIL_KEY, String(Date.now() + WELCOME_SNOOZE_MS));
    } else {
      localStorage.removeItem(WELCOME_HIDE_UNTIL_KEY);
    }
  } catch {}
  modal.classList.remove("open");
}

function maybeShowWelcomeModal() {
  if (_welcomeShownThisSession) return;
  _welcomeShownThisSession = true;
  let hideUntil = 0;
  try {
    hideUntil = Number(localStorage.getItem(WELCOME_HIDE_UNTIL_KEY) || 0);
  } catch {}
  if (Date.now() < hideUntil) return;
  openWelcomeModal();
}

(function initWelcomeModalEvents() {
  const modal = document.getElementById("welcomeModal");
  if (!modal) return;

  document.getElementById("welcomeCloseBtn")?.addEventListener("click", closeWelcomeModal);
  document.getElementById("welcomeXBtn")?.addEventListener("click", closeWelcomeModal);

  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeWelcomeModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal.classList.contains("open")) {
      closeWelcomeModal();
    }
  });

  modal.querySelectorAll("[data-jump-tab]").forEach((cardBtn) => {
    cardBtn.addEventListener("click", () => {
      const targetTab = cardBtn.dataset.jumpTab;
      closeWelcomeModal();
      if (targetTab) {
        const tabEl = document.querySelector(`.tab-btn[data-tab="${targetTab}"]`);
        if (tabEl) tabEl.click();
      }
    });
  });

  document.getElementById("openWelcomeBtn")?.addEventListener("click", () => {
    const settingsMenu = document.getElementById("settingsPopover");
    const settingsBtn = document.getElementById("settingsToggleBtn");
    if (settingsMenu) settingsMenu.classList.remove("open");
    if (settingsBtn) settingsBtn.setAttribute("aria-expanded", "false");
    openWelcomeModal();
  });
})();

// ==================== COMMUNITY CHAT (7-DAY AUTO-EXPIRE + RULES) ====================
(function initCommunityChat() {
  const RULES_OK_KEY = "mog_community_rules_ok_v1";
  const NICK_KEY = "mog_community_nick_v1";

  const fab = document.getElementById("communityChatFab");
  const panel = document.getElementById("communityChatPanel");
  const closeBtn = document.getElementById("communityChatCloseBtn");
  const refreshBtn = document.getElementById("communityRefreshBtn");
  const rulesToggleBtn = document.getElementById("communityRulesToggleBtn");
  const rulesBox = document.getElementById("communityRulesBox");
  const rulesGate = document.getElementById("communityRulesGate");
  const acceptRulesBtn = document.getElementById("communityAcceptRulesBtn");
  const threadEl = document.getElementById("communityChatMessages");
  const formEl = document.getElementById("communityChatForm");
  const nickInput = document.getElementById("communityNickInput");
  const msgInput = document.getElementById("communityChatInput");
  const sendBtn = document.getElementById("communityChatSendBtn");

  if (!fab || !panel || !threadEl || !formEl) return;

  let pollTimer = null;

  try {
    const savedNick = localStorage.getItem(NICK_KEY) || "";
    if (nickInput && savedNick) nickInput.value = savedNick;
  } catch {}

  function hasAcceptedRules() {
    try {
      return localStorage.getItem(RULES_OK_KEY) === "1";
    } catch {
      return false;
    }
  }

  function syncRulesGateUI() {
    const accepted = hasAcceptedRules();
    if (rulesGate) rulesGate.style.display = accepted ? "none" : "block";
    if (formEl) formEl.style.display = accepted ? "flex" : "none";
  }

  function formatCommunityTime(isoStr) {
    if (!isoStr) return "";
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return "";
    const diffMs = Date.now() - dt.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    let timeText = "";
    if (diffMin < 1) timeText = "Vừa xong";
    else if (diffMin < 60) timeText = `${diffMin}p trước`;
    else if (diffMin < 1440) timeText = `${Math.floor(diffMin / 60)}g trước`;
    else timeText = dt.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });

    const remainDays = Math.max(1, Math.ceil((7 * 86400000 - Math.max(0, diffMs)) / 86400000));
    return `${timeText} • còn ${remainDays}n`;
  }

  async function loadCommunityMessages(scrollToBottom = false) {
    try {
      const res = await fetch("/api/community/messages");
      const data = await parseApiResponse(res, "Không tải được tin nhắn cộng đồng");
      const list = Array.isArray(data.messages) ? data.messages : [];
      const wasAtBottom = threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight < 48;

      if (!list.length) {
        threadEl.innerHTML = `<div style="text-align:center;color:var(--muted);font-size:0.84rem;padding:24px 10px;line-height:1.5">Chưa có tin nhắn nào trong 7 ngày qua.<br/>Hãy là người đầu tiên chia sẻ kinh nghiệm cùng cộng đồng MOG AI!</div>`;
        return;
      }

      threadEl.innerHTML = list.map((m) => `
        <div class="community-msg ${m.is_mine ? "mine" : ""}">
          <div class="community-msg-head">
            <span class="community-msg-author">
              ${_escHtml(m.display_name || "Thành viên")}
              ${m.is_admin ? `<span class="community-admin-tag">ADMIN</span>` : ""}
            </span>
            <span class="community-msg-meta">
              <span>${_escHtml(formatCommunityTime(m.created_at))}</span>
              ${m.can_delete ? `<button type="button" class="community-del-btn" data-del-id="${m.id}">Xóa</button>` : ""}
            </span>
          </div>
          <div class="community-msg-body">${_escHtml(m.content || "")}</div>
        </div>
      `).join("");

      threadEl.querySelectorAll(".community-del-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.delId;
          if (!id || !confirm("Xóa tin nhắn này khỏi phòng chat cộng đồng?")) return;
          try {
            const delRes = await fetch(`/api/community/messages/${id}`, { method: "DELETE" });
            await parseApiResponse(delRes, "Không xóa được tin nhắn");
            loadCommunityMessages(false);
          } catch (err) {
            alert(err.message);
          }
        });
      });

      if (scrollToBottom || wasAtBottom) {
        threadEl.scrollTop = threadEl.scrollHeight;
      }
    } catch (err) {
      if (!threadEl.children.length) {
        threadEl.innerHTML = `<div style="color:#fca5a5;font-size:0.83rem;padding:12px">${_escHtml(err.message)}</div>`;
      }
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (panel.classList.contains("open")) {
        loadCommunityMessages(false);
      }
    }, 15000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function closeCommunityPanel() {
    panel.classList.remove("open");
    stopPolling();
  }

  function openCommunityPanel() {
    const aiPanel = document.getElementById("quickChatPanel");
    if (aiPanel) aiPanel.classList.remove("open");
    panel.classList.add("open");
    syncRulesGateUI();
    loadCommunityMessages(true);
    startPolling();
  }

  fab.addEventListener("click", () => {
    if (panel.classList.contains("open")) closeCommunityPanel();
    else openCommunityPanel();
  });

  // Close community panel if user opens AI chat panel
  document.getElementById("quickChatFab")?.addEventListener("click", () => {
    if (panel.classList.contains("open")) closeCommunityPanel();
  });

  closeBtn?.addEventListener("click", closeCommunityPanel);
  refreshBtn?.addEventListener("click", () => loadCommunityMessages(true));

  rulesToggleBtn?.addEventListener("click", () => {
    if (!rulesBox) return;
    rulesBox.style.display = rulesBox.style.display === "none" ? "block" : "none";
  });

  acceptRulesBtn?.addEventListener("click", () => {
    try {
      localStorage.setItem(RULES_OK_KEY, "1");
    } catch {}
    syncRulesGateUI();
    msgInput?.focus();
  });

  nickInput?.addEventListener("change", () => {
    try {
      localStorage.setItem(NICK_KEY, nickInput.value.trim());
    } catch {}
  });

  formEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!hasAcceptedRules()) {
      syncRulesGateUI();
      return;
    }
    const content = msgInput.value.trim();
    if (!content) return;
    const displayName = nickInput ? nickInput.value.trim() : "";
    try {
      localStorage.setItem(NICK_KEY, displayName);
    } catch {}

    sendBtn.disabled = true;
    try {
      const res = await fetch("/api/community/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, display_name: displayName || null }),
      });
      await parseApiResponse(res, "Không gửi được tin nhắn");
      msgInput.value = "";
      await loadCommunityMessages(true);
    } catch (err) {
      alert(err.message);
    } finally {
      sendBtn.disabled = false;
      msgInput.focus();
    }
  });
})();

// ==================== MINDSET UPLOAD: AI NOTES EXTRACTION + KNOWLEDGE QUIZ ====================
(function initMindsetUploadTools() {
  let _uploadMode = "notes";
  const upModeBtns = document.querySelectorAll(".study-upmode-btn");
  const studyForm = document.getElementById("mindStudyUploadForm");
  const studyFile = document.getElementById("studyUploadFile");
  const studySubj = document.getElementById("studySubjectHint");
  const studyNote = document.getElementById("studyUploadNote");
  const studyNoteWrap = document.getElementById("studyNoteHintWrap");
  const studyQuizWrap = document.getElementById("studyQuizNumWrap");
  const studyQuizNum = document.getElementById("studyQuizNumSelect");
  const studyStatus = document.getElementById("studyUploadStatus");
  const studyBtn = document.getElementById("studyUploadBtn");
  const extractedBox = document.getElementById("mindExtractedNotesBox");
  const quizBox = document.getElementById("mindQuizContainer");

  let _activeQuiz = null;
  let _quizAnswers = {};

  function syncUploadModeUI() {
    upModeBtns.forEach((b) => b.classList.toggle("active", b.dataset.upmode === _uploadMode));
    if (studyNoteWrap) studyNoteWrap.style.display = _uploadMode === "notes" ? "block" : "none";
    if (studyQuizWrap) studyQuizWrap.style.display = _uploadMode === "quiz" ? "block" : "none";
    if (studyBtn) {
      studyBtn.textContent = _uploadMode === "notes" ? "✨ Trích xuất Note ôn tập" : "⚡ Tạo Quiz kiểm tra";
    }
  }
  upModeBtns.forEach((b) => {
    b.addEventListener("click", () => {
      _uploadMode = b.dataset.upmode === "quiz" ? "quiz" : "notes";
      syncUploadModeUI();
    });
  });
  syncUploadModeUI();

  function renderActiveQuiz() {
    if (!quizBox || !_activeQuiz) return;
    const qs = _activeQuiz.questions || [];
    const answeredCount = Object.keys(_quizAnswers).length;
    let correctCount = 0;
    let wrongCount = 0;
    qs.forEach((q, i) => {
      if (_quizAnswers[i] !== undefined) {
        if (_quizAnswers[i] === q.answer_index) correctCount++;
        else wrongCount++;
      }
    });

    const letters = ["A", "B", "C", "D"];
    quizBox.innerHTML = `
      <div class="quiz-summary-bar">
        <div>
          <strong style="font-size:0.96rem">${_escHtml(_activeQuiz.title || "Bài kiểm tra kiến thức")}</strong>
          ${_activeQuiz.summary ? `<div style="font-size:0.81rem;color:var(--muted);margin-top:3px">${_escHtml(_activeQuiz.summary)}</div>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="pill ${answeredCount === qs.length && wrongCount === 0 ? "ok" : ""}">Đúng ${correctCount}/${qs.length}</span>
          ${wrongCount > 0 ? `<button type="button" id="saveQuizWrongBtn" class="btn-sec btn-xs">🗂️ Lưu ${wrongCount} câu sai thành Note Lỗi sai</button>` : ""}
        </div>
      </div>
      ${qs.map((q, idx) => {
        const picked = _quizAnswers[idx];
        const isAnswered = picked !== undefined;
        return `
          <div class="quiz-q-card">
            <div class="quiz-q-title">Câu ${idx + 1}/${qs.length} <span style="font-size:0.76rem;color:var(--muted);font-weight:500">(${_escHtml(q.topic || "")})</span>: ${_escHtml(q.question)}</div>
            <div class="quiz-opts">
              ${q.options.map((opt, oIdx) => {
                let cls = "quiz-opt-btn";
                if (isAnswered) {
                  if (oIdx === q.answer_index) cls += " correct";
                  else if (oIdx === picked) cls += " wrong";
                }
                return `<button type="button" class="${cls}" data-q="${idx}" data-o="${oIdx}" ${isAnswered ? "disabled" : ""}><strong>${letters[oIdx] || (oIdx + 1)}.</strong> ${_escHtml(opt)}</button>`;
              }).join("")}
            </div>
            ${isAnswered ? `<div class="quiz-explain">${picked === q.answer_index ? "✅ <strong>Chính xác!</strong>" : "❌ <strong>Chưa đúng.</strong>"} ${_escHtml(q.explanation || "")}</div>` : ""}
          </div>
        `;
      }).join("")}
    `;

    quizBox.querySelectorAll(".quiz-opt-btn:not(:disabled)").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qIdx = Number(btn.dataset.q);
        const oIdx = Number(btn.dataset.o);
        _quizAnswers[qIdx] = oIdx;
        renderActiveQuiz();
      });
    });

    document.getElementById("saveQuizWrongBtn")?.addEventListener("click", (ev) => {
      const docs = _loadJsonLS(MIND_DOCS_KEY, []);
      const notes = _loadJsonLS(MIND_NOTES_KEY, []);
      const today = _todayISO();
      const docTitle = _activeQuiz.title || "Bài kiểm tra kiến thức";
      const docSubj = _activeQuiz.subject || "Kỹ năng / Khác";
      let doc = docs.find((d) => d.title === docTitle);
      if (!doc) {
        doc = {
          id: "doc_quiz_" + Date.now().toString(36),
          title: docTitle,
          subject: docSubj,
          summary: _activeQuiz.summary || "",
          createdDate: today,
        };
        docs.unshift(doc);
      }
      let saved = 0;
      qs.forEach((q, idx) => {
        if (_quizAnswers[idx] !== undefined && _quizAnswers[idx] !== q.answer_index) {
          notes.unshift({
            id: "note_q_" + Date.now().toString(36) + "_" + idx,
            docId: doc.id,
            type: "mistake",
            subject: docSubj,
            topic: q.topic || docTitle,
            front: q.question,
            back: `Đáp án đúng: "${q.options[q.answer_index] || ""}"`,
            note_detail: `Đã chọn nhầm "${q.options[_quizAnswers[idx]] || ""}". ${q.explanation || ""}`.trim(),
            createdDate: today,
            doneSteps: [],
            nextReviewDate: today,
          });
          saved++;
        }
      });
      _saveJsonLS(MIND_DOCS_KEY, docs);
      _saveJsonLS(MIND_NOTES_KEY, notes);
      _expandedDocId = doc.id;
      renderNotesModule();
      ev.currentTarget.textContent = `✅ Đã lưu ${saved} câu vào Tài liệu & Note!`;
      ev.currentTarget.disabled = true;
    });
  }

  studyForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!studyFile || !studyFile.files || !studyFile.files[0]) {
      alert("Vui lòng chọn ảnh, PDF hoặc file ghi chú để tải lên.");
      return;
    }
    const fd = new FormData();
    fd.append("file", studyFile.files[0]);
    fd.append("subject_hint", studySubj ? studySubj.value.trim() : "");

    studyBtn.disabled = true;
    if (_uploadMode === "notes") {
      fd.append("note", studyNote ? studyNote.value.trim() : "");
      studyBtn.textContent = "Đang trích xuất...";
      if (studyStatus) studyStatus.textContent = "AI đang đọc tài liệu & tạo bộ Note (Ý chính / Công thức / Lỗi sai)...";
      try {
        const res = await fetch("/api/mindset/extract-notes", { method: "POST", body: fd });
        const data = await parseApiResponse(res, "Không trích xuất được Note từ tệp");
        const list = Array.isArray(data.notes) ? data.notes : [];
        if (!list.length) {
          if (studyStatus) studyStatus.textContent = "Không trích xuất được Note rõ ràng từ tệp này. Hãy thử ảnh rõ nét hoặc ghi chú thêm.";
        } else {
          const today = _todayISO();
          const docs = _loadJsonLS(MIND_DOCS_KEY, []);
          const notes = _loadJsonLS(MIND_NOTES_KEY, []);
          const docId = "doc_" + Date.now().toString(36);
          const docTitle = data.doc_title || (studyFile.files[0]?.name || "Tài liệu học tập");
          const docSubj = data.subject || studySubj?.value.trim() || "Kỹ năng / Khác";
          docs.unshift({
            id: docId,
            title: docTitle,
            subject: docSubj,
            summary: data.summary || "",
            createdDate: today,
          });
          list.slice().reverse().forEach((n, idx) => {
            notes.unshift({
              id: "note_" + Date.now().toString(36) + "_" + idx,
              docId,
              type: ["key_point", "formula", "mistake"].includes(n.type) ? n.type : "key_point",
              subject: n.subject || docSubj,
              topic: n.topic || "Tổng hợp",
              front: n.front || "",
              back: n.back || "",
              note_detail: n.note_detail || "",
              createdDate: today,
              doneSteps: [],
              nextReviewDate: today,
            });
          });
          _saveJsonLS(MIND_DOCS_KEY, docs);
          _saveJsonLS(MIND_NOTES_KEY, notes);
          _expandedDocId = docId;
          renderNotesModule();
          if (extractedBox) {
            extractedBox.innerHTML = `
              <div class="doc-group-card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
                  <strong>📄 ${_escHtml(docTitle)} (${list.length} Note)</strong>
                  <div style="display:flex;gap:6px">
                    <button type="button" class="btn-sec btn-xs" id="jumpToDocsBtn">Xem Tài liệu &amp; Note</button>
                    <button type="button" class="btn-primary btn-xs" id="jumpToReviewBtn" style="margin-top:0;width:auto;padding:6px 12px">Ôn Flashcard ngay</button>
                  </div>
                </div>
                ${data.summary ? `<div style="font-size:0.83rem;color:var(--muted);margin-bottom:8px">${_escHtml(data.summary)}</div>` : ""}
                <div style="display:flex;flex-direction:column;gap:6px">
                  ${list.slice(0, 4).map((n) => `
                    <div class="doc-note-item">
                      <span class="note-type-badge type-${n.type || "key_point"}">${_noteTypeLabel(n.type)}</span>
                      <span style="font-size:0.84rem;margin-left:6px">${_escHtml(n.front)}</span>
                    </div>
                  `).join("")}
                </div>
              </div>
            `;
            document.getElementById("jumpToDocsBtn")?.addEventListener("click", () => switchNoteSubpane("docs"));
            document.getElementById("jumpToReviewBtn")?.addEventListener("click", () => switchNoteSubpane("review"));
          }
          studyForm.reset();
          const qTxt = data.quota && !data.quota.unlimited ? ` • Còn ${data.quota.remaining_today}/${data.quota.limit_per_day} lượt hôm nay (${data.quota.remaining_total}/${data.quota.limit_total} tổng)` : "";
          if (studyStatus) studyStatus.textContent = `✅ Đã lưu ${list.length} Note vào "${docTitle}"!${qTxt}`;
        }
      } catch (err) {
        if (studyStatus) studyStatus.textContent = `❌ ${err.message}`;
      } finally {
        studyBtn.disabled = false;
        syncUploadModeUI();
      }
    } else {
      fd.append("num_questions", studyQuizNum ? studyQuizNum.value : "5");
      studyBtn.textContent = "Đang tạo đề...";
      if (studyStatus) studyStatus.textContent = "AI đang đọc tài liệu và soạn câu hỏi kiểm tra hiểu sâu...";
      try {
        const res = await fetch("/api/mindset/quiz-from-upload", { method: "POST", body: fd });
        const data = await parseApiResponse(res, "Không tạo được bài kiểm tra từ tệp");
        if (!data.questions || !data.questions.length) {
          if (studyStatus) studyStatus.textContent = "Không tạo được câu hỏi từ tệp này. Hãy thử ảnh rõ nét hoặc tài liệu có nhiều chữ hơn.";
        } else {
          _activeQuiz = data;
          _quizAnswers = {};
          renderActiveQuiz();
          const qTxt = data.quota && !data.quota.unlimited ? ` • Còn ${data.quota.remaining_today}/${data.quota.limit_per_day} lượt hôm nay (${data.quota.remaining_total}/${data.quota.limit_total} tổng)` : "";
          if (studyStatus) studyStatus.textContent = `✅ Đã tạo ${data.questions.length} câu kiểm tra kiến thức!${qTxt}`;
        }
      } catch (err) {
        if (studyStatus) studyStatus.textContent = `❌ ${err.message}`;
      } finally {
        studyBtn.disabled = false;
        syncUploadModeUI();
      }
    }
  });

  // Offline CSV / JSON Import & JSON Backup Export for Docs + Notes
  const localImportInput = document.getElementById("noteLocalImportInput");
  localImportInput?.addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      const docs = _loadJsonLS(MIND_DOCS_KEY, []);
      const notes = _loadJsonLS(MIND_NOTES_KEY, []);
      const today = _todayISO();
      let added = 0;

      if (f.name.toLowerCase().endsWith(".json")) {
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.docs) && Array.isArray(parsed.notes)) {
          const docIds = new Set(docs.map((d) => d.id));
          const noteIds = new Set(notes.map((n) => n.id));
          parsed.docs.forEach((d) => {
            if (d && d.id && !docIds.has(d.id)) { docs.unshift(d); docIds.add(d.id); }
          });
          parsed.notes.forEach((n) => {
            if (n && n.front && !noteIds.has(n.id)) { notes.unshift(n); noteIds.add(n.id); added++; }
          });
        } else {
          const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.errors) ? parsed.errors : []);
          const impDocId = "doc_imp_" + Date.now().toString(36);
          if (arr.length) {
            docs.unshift({ id: impDocId, title: f.name, subject: "Nhập từ JSON", summary: "", createdDate: today });
          }
          arr.forEach((it, idx) => {
            const front = it?.front || it?.mistake;
            if (!front) return;
            notes.unshift({
              id: it.id || ("note_imp_" + Date.now().toString(36) + "_" + idx),
              docId: it.docId || impDocId,
              type: it.type || "mistake",
              subject: String(it.subject || "Kỹ năng / Khác"),
              topic: String(it.topic || "Tổng hợp"),
              front: String(front),
              back: String(it.back || it.fix || ""),
              note_detail: String(it.note_detail || it.reason || ""),
              createdDate: it.createdDate || today,
              doneSteps: Array.isArray(it.doneSteps) ? it.doneSteps : [],
              nextReviewDate: it.nextReviewDate || today,
            });
            added++;
          });
        }
      } else {
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const impDocId = "doc_csv_" + Date.now().toString(36);
        let hasAny = false;
        lines.forEach((line, idx) => {
          const cols = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
          if (idx === 0 && /môn|subject|lỗi|mistake|front/i.test(cols[0] + " " + (cols[2] || ""))) return;
          if (cols.length >= 2) {
            if (!hasAny) {
              docs.unshift({ id: impDocId, title: f.name, subject: cols[0] || "CSV", summary: "", createdDate: today });
              hasAny = true;
            }
            notes.unshift({
              id: "note_csv_" + Date.now().toString(36) + "_" + idx,
              docId: impDocId,
              type: "mistake",
              subject: cols[0] || "Kỹ năng / Khác",
              topic: cols[1] || "Tổng hợp",
              front: cols[2] || cols[1] || "",
              back: cols[4] || "Ôn lại mốc 1-3-7-14",
              note_detail: cols[3] || "",
              createdDate: today,
              doneSteps: [],
              nextReviewDate: today,
            });
            added++;
          }
        });
      }
      _saveJsonLS(MIND_DOCS_KEY, docs);
      _saveJsonLS(MIND_NOTES_KEY, notes);
      renderNotesModule();
      renderDocsAndNotes();
      alert(`Đã nhập thành công ${added} Note!`);
    } catch (err) {
      alert("Không đọc được tệp CSV/JSON: " + err.message);
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("noteExportJsonBtn")?.addEventListener("click", () => {
    const docs = _loadJsonLS(MIND_DOCS_KEY, []);
    const notes = _loadJsonLS(MIND_NOTES_KEY, []);
    if (!notes.length && !docs.length) {
      alert("Danh sách Tài liệu & Note hiện đang trống.");
      return;
    }
    const blob = new Blob([JSON.stringify({ docs, notes }, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mog-notes-backup-${_todayISO()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  async function refreshMindsetAiQuotaUI() {
    try {
      const res = await fetch("/api/mindset/ai-quota");
      if (!res.ok) return;
      const q = await res.json();
      const label = q.unlimited
        ? "Admin: Không giới hạn lượt tải tệp AI • Chỉ đọc tạm trong RAM."
        : `Hạn mức tải tệp AI: còn ${q.remaining_today}/${q.limit_per_day} lượt hôm nay • ${q.remaining_total}/${q.limit_total} lượt tổng (tệp chỉ đọc tạm trong RAM).`;
      if (studyStatus) studyStatus.textContent = label;
    } catch {}
  }

  document.querySelector('.tab-btn[data-tab="mindset"]')?.addEventListener("click", refreshMindsetAiQuotaUI);
})();

// ==================== WAITING EXPERIENCE: 1.618 GOLDEN TIMING & 4-4-4 BREATH ====================
(function initWaitingExperience() {
  const MODE_KEY = "mog_wait_exp_mode_v1";
  const BEST_KEY = "mog_golden_best_v1";

  const modal = document.getElementById("waitExpModal");
  const statusText = document.getElementById("waitExpStatusText");
  const pulseDot = document.getElementById("waitPulseDot");
  const closeBtn = document.getElementById("waitExpCloseBtn");
  const readyBar = document.getElementById("waitReadyBar");
  const viewResultBtn = document.getElementById("waitViewResultBtn");
  const previewBtn = document.getElementById("previewWaitExpBtn");
  const modeButtons = document.querySelectorAll("#waitModeSelector .wait-mode-opt");
  const tabButtons = document.querySelectorAll("#waitExpModal .wait-tab-btn");

  const scanPane = document.getElementById("waitScanPane");
  const gamePane = document.getElementById("waitGamePane");
  const breathPane = document.getElementById("waitBreathPane");

  // Biometric scan elements
  const scanPhaseLive = document.getElementById("scanPhaseLive");
  const scanPhaseSynth = document.getElementById("scanPhaseSynth");
  const scanTopBarFill = document.getElementById("scanTopBarFill");
  const scanPhotoImg = document.getElementById("scanPhotoImg");
  const scanPhotoFallback = document.getElementById("scanPhotoFallback");
  const scanBioSvg = document.getElementById("scanBiometricSvg");
  const scanMetricCode = document.getElementById("scanMetricCode");
  const scanMetricSub = document.getElementById("scanMetricSub");
  const scanPctNum = document.getElementById("scanPctNum");
  const scanSynthBarFill = document.getElementById("scanSynthBarFill");
  const scanSynthSub = document.getElementById("scanSynthSub");
  const scanChecklistEl = document.getElementById("scanChecklistEl");

  // Game elements
  const scoreEl = document.getElementById("goldenScoreVal");
  const comboEl = document.getElementById("goldenComboVal");
  const bestEl = document.getElementById("goldenBestVal");
  const zoneEl = document.getElementById("goldenZoneEl");
  const cursorEl = document.getElementById("goldenCursorEl");
  const feedbackEl = document.getElementById("goldenFeedback");
  const tapBtn = document.getElementById("goldenTapBtn");
  const trackArea = document.getElementById("goldenTrackArea");

  // Breath elements
  const orbEl = document.getElementById("breathOrbEl");
  const phaseEl = document.getElementById("breathPhaseText");
  const countEl = document.getElementById("breathCountText");
  const tipEl = document.getElementById("breathTipText");
  const cycleEl = document.getElementById("breathCycleText");

  if (!modal) return;

  let savedMode = "scan";
  try {
    const m = localStorage.getItem(MODE_KEY);
    if (["scan", "game", "breath", "off"].includes(m)) savedMode = m;
  } catch {}

  let bestScore = 0;
  try {
    bestScore = Math.max(0, Number(localStorage.getItem(BEST_KEY) || 0) || 0);
  } catch {}

  let activeTab = savedMode === "off" ? "scan" : savedMode;
  let isPreview = false;
  let onResultViewCb = null;

  // Biometric scan state
  let sTimer = null;
  let sTick = 0;
  const SCAN_METRICS = [
    {
      code: "CANTHAL TILT",
      sub: "ĐỘ NGHIÊNG KHÓE MẮT",
      svg: `<line x1="78" y1="138" x2="128" y2="130" stroke="#fffbeb" stroke-width="2.4" stroke-linecap="round"/><circle cx="78" cy="138" r="3" fill="#fde68a"/><circle cx="128" cy="130" r="3" fill="#fde68a"/><line x1="172" y1="130" x2="222" y2="138" stroke="#fffbeb" stroke-width="2.4" stroke-linecap="round"/><circle cx="172" cy="130" r="3" fill="#fde68a"/><circle cx="222" cy="138" r="3" fill="#fde68a"/>`,
    },
    {
      code: "EAR • EYE RATIO",
      sub: "TỶ LỆ KHUNG HÌNH MẮT",
      svg: `<line x1="86" y1="134" x2="122" y2="134" stroke="#fffbeb" stroke-width="2"/><line x1="104" y1="118" x2="104" y2="150" stroke="#fffbeb" stroke-width="2"/><circle cx="104" cy="134" r="14" fill="none" stroke="rgba(253,230,138,0.65)" stroke-width="1.3" stroke-dasharray="3 3"/>`,
    },
    {
      code: "FWHR & THIRDS",
      sub: "TỶ LỆ KHUNG XƯƠNG & 1/3 MẶT",
      svg: `<rect x="74" y="96" width="152" height="106" rx="8" fill="none" stroke="rgba(253,230,138,0.8)" stroke-width="1.6" stroke-dasharray="6 4"/><line x1="74" y1="149" x2="226" y2="149" stroke="rgba(255,255,255,0.6)" stroke-width="1.2"/><line x1="150" y1="62" x2="150" y2="262" stroke="rgba(255,255,255,0.45)" stroke-width="1.2" stroke-dasharray="4 4"/>`,
    },
    {
      code: "JAWLINE & GONIAL",
      sub: "VIỀN HÀM & GÓC HÀM",
      svg: `<path d="M84 196 L106 238 L150 258 L194 238 L216 196" fill="none" stroke="#fde68a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="106" cy="238" r="3.5" fill="#fffbeb"/><circle cx="150" cy="258" r="3.5" fill="#fffbeb"/><circle cx="194" cy="238" r="3.5" fill="#fffbeb"/>`,
    },
    {
      code: "HARMONY INDEX",
      sub: "ĐỘ HÀI HÒA & CÂN ĐỐI TỔNG THỂ",
      svg: `<ellipse cx="150" cy="158" rx="82" ry="108" fill="none" stroke="rgba(253,230,138,0.82)" stroke-width="1.8" stroke-dasharray="6 4"/><line x1="150" y1="42" x2="150" y2="274" stroke="rgba(255,255,255,0.5)" stroke-width="1.2"/>`,
    },
  ];
  const SYNTH_ITEMS = [
    "Cấu trúc hàm & cằm",
    "Mắt & vùng quanh mắt",
    "Gò má & khung xương",
    "Tỉ lệ Harmony & đối xứng",
    "Mũi & môi",
    "Chất lượng da & độ gọn mặt",
    "Điểm Tổng thể & Tiềm năng",
    "Lộ trình cá nhân hóa",
  ];

  // Game state
  let gRaf = null;
  let gLastTs = 0;
  let gPos = 15;
  let gDir = 1;
  let gScore = 0;
  let gCombo = 0;
  let gZoneWidth = 18;

  // Breath state
  let bTimer = null;
  let bStepIdx = 0;
  let bSecLeft = 4;
  let bCycle = 1;
  const BREATH_STEPS = [
    { cls: "inhale", label: "Hít vào", tip: "Hít chậm bằng mũi — thả lỏng cơ hàm và vai." },
    { cls: "hold", label: "Giữ nhẹ", tip: "Đặt lưỡi áp nhẹ vòm họng, giữ lưng cổ thẳng." },
    { cls: "exhale", label: "Thở ra", tip: "Thở ra êm qua miệng — xua căng thẳng cơ mặt." },
  ];

  function syncModeButtons() {
    modeButtons.forEach((b) => {
      b.classList.toggle("active", b.dataset.waitMode === savedMode);
    });
  }

  function setSavedMode(mode) {
    if (!["scan", "game", "breath", "off"].includes(mode)) return;
    savedMode = mode;
    try { localStorage.setItem(MODE_KEY, savedMode); } catch {}
    syncModeButtons();
  }

  function stopScanLoop() {
    if (sTimer) { clearInterval(sTimer); sTimer = null; }
  }

  function _renderSynthChecklist(doneCount) {
    if (!scanChecklistEl) return;
    scanChecklistEl.innerHTML = SYNTH_ITEMS.map((label, idx) => {
      const isDone = idx < doneCount;
      return `<div class="scan-check-row ${isDone ? "done" : ""}"><span>${label}</span><span class="scan-check-circle">${isDone ? "✓" : ""}</span></div>`;
    }).join("");
  }

  function startScanLoop() {
    stopScanLoop();
    sTick = 0;
    // Load user's local preview photo (stays 100% in browser RAM)
    const faceImg = document.getElementById("frontPreview");
    const bodyImg = document.getElementById("bodyFrontPreview");
    const src = (faceImg && faceImg.getAttribute("src")) || (bodyImg && bodyImg.getAttribute("src")) || "";
    if (scanPhotoImg && scanPhotoFallback) {
      if (src) {
        scanPhotoImg.src = src;
        scanPhotoImg.style.display = "block";
        scanPhotoFallback.style.display = "none";
      } else {
        scanPhotoImg.style.display = "none";
        scanPhotoFallback.style.display = "flex";
      }
    }
    if (scanPhaseLive) scanPhaseLive.style.display = "block";
    if (scanPhaseSynth) scanPhaseSynth.style.display = "none";
    _renderSynthChecklist(0);

    const applyLiveMetric = (idx) => {
      const m = SCAN_METRICS[idx % SCAN_METRICS.length];
      if (scanMetricCode) scanMetricCode.textContent = m.code;
      if (scanMetricSub) scanMetricSub.textContent = m.sub;
      if (scanBioSvg) scanBioSvg.innerHTML = m.svg;
      if (scanTopBarFill) scanTopBarFill.style.width = `${Math.min(96, 18 + idx * 19)}%`;
    };
    applyLiveMetric(0);

    sTimer = setInterval(() => {
      if (!modal.classList.contains("open") || activeTab !== "scan") return;
      sTick += 1;
      // Phase 1: ~6 seconds (ticks 0..5) scanning user's face metrics
      if (sTick < 5) {
        applyLiveMetric(sTick);
      } else {
        // Phase 2: Preparing results checklist
        if (scanPhaseLive) scanPhaseLive.style.display = "none";
        if (scanPhaseSynth) scanPhaseSynth.style.display = "block";
        const synthStep = sTick - 5;
        const pct = Math.min(95, 16 + synthStep * 11);
        const doneCount = Math.min(SYNTH_ITEMS.length - 1, Math.floor((pct / 100) * SYNTH_ITEMS.length));
        if (scanPctNum) scanPctNum.textContent = `${pct}%`;
        if (scanSynthBarFill) scanSynthBarFill.style.width = `${pct}%`;
        if (scanSynthSub) scanSynthSub.textContent = `Đang tổng hợp ${SYNTH_ITEMS[Math.min(doneCount, SYNTH_ITEMS.length - 1)].toLowerCase()}...`;
        _renderSynthChecklist(doneCount);
      }
    }, 1200);
  }

  function completeScanVisual() {
    stopScanLoop();
    if (scanPhaseLive) scanPhaseLive.style.display = "none";
    if (scanPhaseSynth) scanPhaseSynth.style.display = "block";
    if (scanPctNum) scanPctNum.textContent = "100%";
    if (scanSynthBarFill) scanSynthBarFill.style.width = "100%";
    if (scanSynthSub) scanSynthSub.textContent = "Đã hoàn tất phân tích & lộ trình cá nhân hóa!";
    _renderSynthChecklist(SYNTH_ITEMS.length);
  }

  function stopGameLoop() {
    if (gRaf) { cancelAnimationFrame(gRaf); gRaf = null; }
    gLastTs = 0;
  }

  function stopBreathLoop() {
    if (bTimer) { clearInterval(bTimer); bTimer = null; }
  }

  function updateZoneVisual() {
    if (!zoneEl) return;
    gZoneWidth = Math.max(9, 18 - Math.min(gCombo, 9) * 0.9);
    zoneEl.style.width = `${gZoneWidth}%`;
    zoneEl.style.left = `${50 - gZoneWidth / 2}%`;
  }

  function renderGameStats() {
    if (scoreEl) scoreEl.textContent = String(gScore);
    if (comboEl) comboEl.textContent = `x${gCombo}`;
    if (bestEl) bestEl.textContent = String(bestScore);
  }

  function startGameLoop() {
    stopGameLoop();
    gScore = 0;
    gCombo = 0;
    gPos = 12;
    gDir = 1;
    updateZoneVisual();
    renderGameStats();
    if (feedbackEl) {
      feedbackEl.className = "golden-feedback";
      feedbackEl.textContent = "Chạm đúng vạch sáng 1.618 để nối combo!";
    }
    const tick = (ts) => {
      if (!modal.classList.contains("open") || activeTab !== "game") return;
      if (!gLastTs) gLastTs = ts;
      const dt = Math.min(0.05, (ts - gLastTs) / 1000);
      gLastTs = ts;
      const speed = 72 + Math.min(gCombo, 12) * 9.5;
      gPos += gDir * speed * dt;
      if (gPos >= 96) { gPos = 96; gDir = -1; }
      else if (gPos <= 4) { gPos = 4; gDir = 1; }
      if (cursorEl) cursorEl.style.left = `${gPos}%`;
      gRaf = requestAnimationFrame(tick);
    };
    gRaf = requestAnimationFrame(tick);
  }

  function handleGoldenTap() {
    if (!modal.classList.contains("open") || activeTab !== "game") return;
    const dist = Math.abs(gPos - 50);
    const halfZone = gZoneWidth / 2;
    if (dist <= 2.6) {
      gCombo += 1;
      const pts = 25 + gCombo * 5;
      gScore += pts;
      if (feedbackEl) {
        feedbackEl.className = "golden-feedback perfect";
        feedbackEl.textContent = `✨ PERFECT 1.618! +${pts} (Combo x${gCombo})`;
      }
      try { navigator.vibrate?.(18); } catch {}
    } else if (dist <= halfZone) {
      gCombo += 1;
      const pts = 10 + gCombo * 2;
      gScore += pts;
      if (feedbackEl) {
        feedbackEl.className = "golden-feedback good";
        feedbackEl.textContent = `Chuẩn tỉ lệ! +${pts} (Combo x${gCombo})`;
      }
      try { navigator.vibrate?.(10); } catch {}
    } else {
      gCombo = 0;
      if (feedbackEl) {
        feedbackEl.className = "golden-feedback miss";
        feedbackEl.textContent = "Lệch nhẹ rồi — canh lại tâm 1.618!";
      }
    }
    if (gScore > bestScore) {
      bestScore = gScore;
      try { localStorage.setItem(BEST_KEY, String(bestScore)); } catch {}
    }
    updateZoneVisual();
    renderGameStats();
  }

  function applyBreathVisual() {
    const st = BREATH_STEPS[bStepIdx];
    if (orbEl) orbEl.className = `breath-orb ${st.cls}`;
    if (phaseEl) phaseEl.textContent = st.label;
    if (countEl) countEl.textContent = String(bSecLeft);
    if (tipEl) tipEl.textContent = st.tip;
    if (cycleEl) cycleEl.textContent = `Chu kỳ ${bCycle} • Nhịp 4-4-4`;
  }

  function startBreathLoop() {
    stopBreathLoop();
    bStepIdx = 0;
    bSecLeft = 4;
    bCycle = 1;
    if (orbEl) orbEl.className = "breath-orb";
    requestAnimationFrame(() => applyBreathVisual());
    bTimer = setInterval(() => {
      if (!modal.classList.contains("open") || activeTab !== "breath") return;
      bSecLeft -= 1;
      if (bSecLeft <= 0) {
        bStepIdx = (bStepIdx + 1) % BREATH_STEPS.length;
        if (bStepIdx === 0) bCycle += 1;
        bSecLeft = 4;
      }
      applyBreathVisual();
    }, 1000);
  }

  function switchActiveTab(tab) {
    activeTab = ["scan", "game", "breath"].includes(tab) ? tab : "scan";
    tabButtons.forEach((b) => b.classList.toggle("active", b.dataset.waitTab === activeTab));
    if (scanPane) scanPane.style.display = activeTab === "scan" ? "block" : "none";
    if (gamePane) gamePane.style.display = activeTab === "game" ? "block" : "none";
    if (breathPane) breathPane.style.display = activeTab === "breath" ? "block" : "none";
    stopScanLoop();
    stopGameLoop();
    stopBreathLoop();
    if (activeTab === "scan") startScanLoop();
    else if (activeTab === "game") startGameLoop();
    else startBreathLoop();
  }

  function closeModal() {
    stopScanLoop();
    stopGameLoop();
    stopBreathLoop();
    modal.classList.remove("open");
    if (readyBar) readyBar.style.display = "none";
    const cb = onResultViewCb;
    onResultViewCb = null;
    if (cb && !isPreview) cb();
  }

  modeButtons.forEach((b) => {
    b.addEventListener("click", () => {
      setSavedMode(b.dataset.waitMode);
    });
  });

  tabButtons.forEach((b) => {
    b.addEventListener("click", () => {
      const t = b.dataset.waitTab;
      switchActiveTab(t);
      if (savedMode !== "off") setSavedMode(t);
    });
  });

  previewBtn?.addEventListener("click", () => {
    const settingsMenu = document.getElementById("settingsPopover");
    const settingsBtn = document.getElementById("settingsToggleBtn");
    if (settingsMenu) settingsMenu.classList.remove("open");
    if (settingsBtn) settingsBtn.setAttribute("aria-expanded", "false");
    isPreview = true;
    onResultViewCb = null;
    if (statusText) statusText.textContent = "Chế độ chơi thử (không tốn lượt)";
    if (pulseDot) pulseDot.className = "wait-pulse-dot done";
    if (readyBar) readyBar.style.display = "none";
    modal.classList.add("open");
    switchActiveTab(savedMode === "off" ? "scan" : savedMode);
  });

  tapBtn?.addEventListener("click", handleGoldenTap);
  trackArea?.addEventListener("click", handleGoldenTap);
  closeBtn?.addEventListener("click", closeModal);
  viewResultBtn?.addEventListener("click", closeModal);

  document.addEventListener("keydown", (e) => {
    if (!modal.classList.contains("open")) return;
    if (e.key === "Escape") closeModal();
    else if (e.code === "Space" && activeTab === "game") {
      e.preventDefault();
      handleGoldenTap();
    }
  });

  syncModeButtons();
  renderGameStats();

  window.MogWaitExp = {
    start(msg) {
      if (savedMode === "off") return;
      isPreview = false;
      onResultViewCb = null;
      if (statusText) statusText.textContent = msg || "Gemini đang phân tích...";
      if (pulseDot) pulseDot.className = "wait-pulse-dot";
      if (readyBar) readyBar.style.display = "none";
      modal.classList.add("open");
      switchActiveTab(savedMode);
    },
    finish(onViewCb) {
      if (!modal.classList.contains("open") || isPreview) {
        if (typeof onViewCb === "function") onViewCb();
        return;
      }
      onResultViewCb = typeof onViewCb === "function" ? onViewCb : null;
      if (statusText) statusText.textContent = "Hoàn tất phân tích!";
      if (pulseDot) pulseDot.className = "wait-pulse-dot done";
      if (activeTab === "scan") completeScanVisual();
      if (readyBar) readyBar.style.display = "flex";
    },
    stop() {
      onResultViewCb = null;
      closeModal();
    },
  };
})();

// ==================== PERSONAL EXPENSE TRACKER (MINDSET -> CÔNG CỤ) ====================
const EXP_TX_KEY = "mog_expenses_tx_v1";
const EXP_BUDGET_KEY = "mog_expenses_budget_v1";
const EXP_CATS = {
  expense: ["Ăn uống", "Gym & Chăm sóc", "Học tập", "Đi lại", "Giải trí", "Khác"],
  income: ["Trợ cấp / Lương", "Làm thêm", "Thưởng / Khác"],
};

let _expMonth = _todayISO().slice(0, 7);
let _expTxType = "expense";
let _expCategory = EXP_CATS.expense[0];

function _fmtVnd(n) {
  const val = Math.round(Number(n) || 0);
  return val.toLocaleString("vi-VN") + " đ";
}

function _renderExpCategoryChips() {
  const box = document.getElementById("expCategoryChips");
  if (!box) return;
  const list = EXP_CATS[_expTxType] || EXP_CATS.expense;
  if (!list.includes(_expCategory)) _expCategory = list[0];
  box.innerHTML = list.map((c) => `
    <button type="button" class="goal-chip exp-cat-chip ${c === _expCategory ? "active" : ""}" data-ecat="${_escHtml(c)}">${_escHtml(c)}</button>
  `).join("");
  box.querySelectorAll(".exp-cat-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      _expCategory = btn.dataset.ecat;
      _renderExpCategoryChips();
    });
  });
}

function renderExpenseTracker() {
  const monthInput = document.getElementById("expMonthInput");
  if (monthInput && !monthInput.value) monthInput.value = _expMonth;
  const curMonth = (monthInput?.value || _expMonth || _todayISO().slice(0, 7)).slice(0, 7);
  _expMonth = curMonth;

  const dateInput = document.getElementById("expDateInput");
  if (dateInput && !dateInput.value) dateInput.value = _todayISO();

  const allTx = _loadJsonLS(EXP_TX_KEY, []);
  const budgets = _loadJsonLS(EXP_BUDGET_KEY, {});
  const budget = Number(budgets[curMonth] ?? budgets._default ?? 0) || 0;

  const budgetInput = document.getElementById("expBudgetInput");
  if (budgetInput && document.activeElement !== budgetInput) {
    budgetInput.value = budget > 0 ? String(budget) : "";
  }

  const monthTx = allTx
    .filter((t) => (t.date || "").slice(0, 7) === curMonth)
    .sort((a, b) => (b.date + (b.createdAt || "")).localeCompare(a.date + (a.createdAt || "")));

  let spent = 0;
  let income = 0;
  const byCat = {};
  monthTx.forEach((t) => {
    const amt = Number(t.amount) || 0;
    if (t.type === "income") {
      income += amt;
    } else {
      spent += amt;
      const cat = t.category || "Khác";
      byCat[cat] = (byCat[cat] || 0) + amt;
    }
  });

  const spentEl = document.getElementById("expTotalSpent");
  const incEl = document.getElementById("expTotalIncome");
  const remEl = document.getElementById("expBudgetRemain");
  const pctEl = document.getElementById("expBudgetPctText");
  const barEl = document.getElementById("expBudgetBar");
  const dailyEl = document.getElementById("expDailyQuotaText");

  if (spentEl) spentEl.textContent = _fmtVnd(spent);
  if (incEl) incEl.textContent = _fmtVnd(income);

  const remain = budget > 0 ? budget - spent : (income - spent);
  if (remEl) {
    remEl.textContent = budget > 0 ? _fmtVnd(remain) : "Chưa đặt";
    remEl.style.color = budget > 0 ? (remain < 0 ? "#FCA5A5" : "#86EFAC") : "var(--muted)";
  }

  const pct = budget > 0 ? Math.round((spent / budget) * 100) : 0;
  if (pctEl) pctEl.textContent = budget > 0 ? `${pct}%` : "—";
  if (barEl) {
    barEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    barEl.className = "exp-progress-fill " + (pct > 90 ? "tone-danger" : (pct >= 70 ? "tone-warn" : "tone-ok"));
  }

  if (dailyEl) {
    if (budget <= 0) {
      dailyEl.textContent = "Đặt ngân sách tháng để xem định mức/ngày.";
    } else {
      const [yy, mm] = curMonth.split("-").map(Number);
      const daysInMonth = new Date(yy, mm, 0).getDate();
      const todayIso = _todayISO();
      let daysLeft = daysInMonth;
      if (todayIso.slice(0, 7) === curMonth) {
        daysLeft = Math.max(1, daysInMonth - Number(todayIso.slice(8, 10)) + 1);
      } else if (todayIso.slice(0, 7) > curMonth) {
        daysLeft = 1;
      }
      const perDay = Math.max(0, remain / daysLeft);
      dailyEl.textContent = remain >= 0
        ? `Định mức còn lại: ${_fmtVnd(perDay)} / ngày (${daysLeft} ngày)`
        : `Đã vượt ngân sách ${_fmtVnd(Math.abs(remain))}!`;
    }
  }

  // Category breakdown
  const statsBox = document.getElementById("expCategoryStats");
  if (statsBox) {
    const entries = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    if (!entries.length) {
      statsBox.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.85rem">Chưa có khoản chi nào trong tháng ${curMonth}.</p>`;
    } else {
      statsBox.innerHTML = entries.map(([cat, amt]) => {
        const p = spent > 0 ? Math.round((amt / spent) * 100) : 0;
        return `
          <div class="exp-cat-stat-row">
            <div class="exp-cat-stat-head">
              <strong>${_escHtml(cat)}</strong>
              <span class="num-tab">${_fmtVnd(amt)} <span style="color:var(--muted)">(${p}%)</span></span>
            </div>
            <div class="exp-progress-track" style="height:7px">
              <div class="exp-progress-fill tone-ok" style="width:${p}%;background:linear-gradient(90deg,#38bdf8,#818cf8)"></div>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // Transaction list
  const listBox = document.getElementById("expTxList");
  if (listBox) {
    if (!monthTx.length) {
      listBox.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.85rem">Chưa có giao dịch nào trong tháng ${curMonth}.</p>`;
    } else {
      listBox.innerHTML = monthTx.map((t) => `
        <div class="exp-tx-row">
          <div class="exp-tx-main">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="pill">${_escHtml(t.category || "Khác")}</span>
              <span style="font-size:0.76rem;color:var(--muted)">${_escHtml(t.date || "")}</span>
            </div>
            ${t.note ? `<div style="font-size:0.84rem;color:var(--text);margin-top:3px">${_escHtml(t.note)}</div>` : ""}
          </div>
          <div class="exp-tx-right">
            <span class="exp-tx-amt ${t.type === "income" ? "income" : "expense"}">${t.type === "income" ? "+" : "-"}${_fmtVnd(t.amount)}</span>
            <button type="button" class="btn-sec btn-xs btn-danger del-exp-tx-btn" data-txid="${_escHtml(t.id)}">Xóa</button>
          </div>
        </div>
      `).join("");
      listBox.querySelectorAll(".del-exp-tx-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const next = _loadJsonLS(EXP_TX_KEY, []).filter((x) => x.id !== btn.dataset.txid);
          _saveJsonLS(EXP_TX_KEY, next);
          renderExpenseTracker();
        });
      });
    }
  }
  _renderExpCategoryChips();
}

document.getElementById("expMonthInput")?.addEventListener("change", (e) => {
  _expMonth = (e.target.value || _todayISO().slice(0, 7)).slice(0, 7);
  renderExpenseTracker();
});

document.getElementById("expBudgetForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = Math.max(0, Number(document.getElementById("expBudgetInput")?.value || 0) || 0);
  const budgets = _loadJsonLS(EXP_BUDGET_KEY, {});
  budgets[_expMonth] = val;
  budgets._default = val;
  _saveJsonLS(EXP_BUDGET_KEY, budgets);
  renderExpenseTracker();
});

document.querySelectorAll(".exp-type-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    _expTxType = btn.dataset.txType === "income" ? "income" : "expense";
    document.querySelectorAll(".exp-type-btn").forEach((b) => b.classList.toggle("active", b === btn));
    _renderExpCategoryChips();
  });
});

document.querySelectorAll(".exp-quick-amt-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const inp = document.getElementById("expAmountInput");
    if (!inp) return;
    const cur = Math.max(0, Number(inp.value || 0) || 0);
    inp.value = String(cur + Number(btn.dataset.add || 0));
  });
});

document.getElementById("expTxForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const amount = Math.max(0, Number(document.getElementById("expAmountInput")?.value || 0) || 0);
  if (!amount) return;
  const note = (document.getElementById("expNoteInput")?.value || "").trim();
  const date = document.getElementById("expDateInput")?.value || _todayISO();
  const all = _loadJsonLS(EXP_TX_KEY, []);
  all.unshift({
    id: "tx_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    type: _expTxType,
    amount,
    category: _expCategory,
    note,
    date,
    createdAt: new Date().toISOString(),
  });
  _saveJsonLS(EXP_TX_KEY, all);
  document.getElementById("expAmountInput").value = "";
  document.getElementById("expNoteInput").value = "";
  _expMonth = date.slice(0, 7);
  const mInp = document.getElementById("expMonthInput");
  if (mInp) mInp.value = _expMonth;
  renderExpenseTracker();
});

document.getElementById("expExportCsvBtn")?.addEventListener("click", () => {
  const all = _loadJsonLS(EXP_TX_KEY, []);
  const monthTx = all.filter((t) => (t.date || "").slice(0, 7) === _expMonth);
  if (!monthTx.length) { alert("Không có giao dịch nào trong tháng để xuất CSV."); return; }
  const rows = ["date,type,category,amount,note"];
  monthTx.forEach((t) => {
    const safeNote = String(t.note || "").replace(/"/g, '""');
    rows.push(`${t.date},${t.type},"${t.category}",${t.amount},"${safeNote}"`);
  });
  const blob = new Blob(["\uFEFF" + rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mog-chi-tieu-${_expMonth}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

document.getElementById("expExportJsonBtn")?.addEventListener("click", () => {
  const transactions = _loadJsonLS(EXP_TX_KEY, []);
  const budgets = _loadJsonLS(EXP_BUDGET_KEY, {});
  if (!transactions.length) { alert("Chưa có giao dịch nào để sao lưu."); return; }
  const blob = new Blob([JSON.stringify({ transactions, budgets }, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mog-chi-tieu-backup-${_todayISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

document.getElementById("expImportJsonInput")?.addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    const incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.transactions) ? parsed.transactions : []);
    const all = _loadJsonLS(EXP_TX_KEY, []);
    const ids = new Set(all.map((x) => x.id));
    let added = 0;
    incoming.forEach((t, idx) => {
      if (!t || !t.amount) return;
      const tid = t.id || ("tx_imp_" + Date.now().toString(36) + "_" + idx);
      if (ids.has(tid)) return;
      all.push({
        id: tid,
        type: t.type === "income" ? "income" : "expense",
        amount: Number(t.amount) || 0,
        category: String(t.category || "Khác"),
        note: String(t.note || ""),
        date: String(t.date || _todayISO()),
        createdAt: t.createdAt || new Date().toISOString(),
      });
      ids.add(tid);
      added++;
    });
    if (parsed && parsed.budgets && typeof parsed.budgets === "object") {
      const b = Object.assign({}, parsed.budgets, _loadJsonLS(EXP_BUDGET_KEY, {}));
      _saveJsonLS(EXP_BUDGET_KEY, b);
    }
    _saveJsonLS(EXP_TX_KEY, all);
    renderExpenseTracker();
    alert(`Đã nhập thành công ${added} giao dịch!`);
  } catch (err) {
    alert("Không đọc được tệp JSON: " + err.message);
  } finally {
    e.target.value = "";
  }
});
