import { APP_CONFIG } from "./config.js";
import { ArmKinematicsController } from "./kinematics.js";
import { SSDLiteEngine } from "./ai-engine.js";
import { MqttCctvBridge } from "./mqtt-cctv.js";
import { RobotTwin3D } from "./twin3d.js";

const $ = (id) => document.getElementById(id);

let bridge = null;
let twin = null;
let aiEngine = null;
let kin = new ArmKinematicsController();

let controlMode = "ai"; // "ai" atau "manual"
let aiRunning = false;
let isCalibrating = false;
let lastLocalControlMs = 0;
let lastLocalModeSwitchMs = 0;
let isEstop = false;
let hpFacing = "environment";
let lastInferMs = 0;
let lastRttMs = 0;
let audioCtx = null;
const uasLogs = []; // Menyimpan log pengujian untuk Export CSV Laporan UAS

function ensureAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}

function playHomeSound() {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = now + idx * 0.08;
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.15);
    });
  } catch (_) {}
}

function applyHomeReset(resetKin = true) {
  const h = resetKin ? kin.resetHome() : { ...kin.angles };
  syncSliders(h);
  twin.setAngles(h);
  updateAngleReadouts(h);
  playHomeSound();
  return bridge.sendArmCommand("home");
}

// ===================== 1. LOGIN STATIS =====================
$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const u = $("inpUser").value.trim();
  const p = $("inpPass").value;
  const role = $("inpRole").value;
  const ok = APP_CONFIG.users.some((acc) => acc.user === u && acc.pass === p);
  if (!ok) {
    $("loginErr").classList.remove("hidden");
    return;
  }

  $("loginErr").classList.add("hidden");
  $("loginScreen").classList.add("hidden");
  if (role === "cctv") initCctvRole();
  else initOperatorRole();
});

// ===================== 2. ROLE HP KAMERA CCTV LAB =====================
function initCctvRole() {
  $("cctvRoleScreen").classList.remove("hidden");
  bridge = new MqttCctvBridge("cctv", {
    onMqttState: (ok) => {
      const b = $("camMqttBadge");
      b.textContent = ok ? "MQTT: Terhubung" : "MQTT: Putus...";
      b.className = `pill ${ok ? "pill-ok" : "pill-err"}`;
    },
  });
  bridge.connect();

  $("btnStartHpCam").onclick = async () => {
    try {
      await bridge.startPhoneCamera($("hpLocalVideo"), hpFacing);
      $("hpStatusOverlay").textContent = "🟢 STANDBY CCTV AKTIF (WebRTC Siap)";
    } catch (err) {
      $("hpStatusOverlay").textContent = "Gagal akses kamera: " + err.message;
    }
  };

  $("btnFlipHpCam").onclick = async () => {
    hpFacing = hpFacing === "environment" ? "user" : "environment";
    await bridge.startPhoneCamera($("hpLocalVideo"), hpFacing);
  };

  $("btnToggleFallback").onclick = () => {
    const on = bridge.toggleFallbackStream($("hpLocalVideo"));
    $("btnToggleFallback").textContent =
      `⚡ Fallback MQTT: ${on ? "ON (6 FPS)" : "OFF"}`;
  };

  $("btnLogoutCam").onclick = () => location.reload();
}

// ===================== 3. ROLE OPERATOR DASHBOARD =====================
async function initOperatorRole() {
  $("operatorScreen").classList.remove("hidden");
  twin = new RobotTwin3D($("twinContainer"));
  setupCalibratorUI();
  setupManualControls();

  // Koneksi MQTT WSS ke ESP32-S3 & HP CCTV
  bridge = new MqttCctvBridge("operator", {
    onMqttState: (ok) => {
      $("badgeMqtt").textContent = ok ? "MQTT: Online" : "MQTT: Offline";
      $("badgeMqtt").className = `pill ${ok ? "pill-ok" : "pill-err"}`;
      if (ok) syncModeToEsp(controlMode);
    },
    onEspStatus: (online) => {
      $("badgeEsp").textContent = online ? "ESP32: Online" : "ESP32: Offline";
      $("badgeEsp").className = `pill ${online ? "pill-ok" : "pill-warn"}`;
      if (online) syncModeToEsp(controlMode);
    },
    onEspAck: (data, rttMs) => {
      if (
        (data.mode === "ai" || data.mode === "manual") &&
        data.mode !== controlMode &&
        performance.now() - lastLocalModeSwitchMs > 1500
      ) {
        switchMode(data.mode, false);
      }
      if (typeof data.b === "number") {
        updateAngleReadouts({
          base: data.b,
          shoulder: data.s,
          elbow: data.e,
          grip: data.g,
        });
        // Hanya sinkronkan 3D dari ESP32 jika TIDAK sedang kalibrasi & sedang idle > 1 detik
        if (!isCalibrating && performance.now() - lastLocalControlMs > 1000) {
          twin.setAngles({
            base: data.b,
            shoulder: data.s,
            elbow: data.e,
            grip: data.g,
          });
        }
      }
      if (rttMs !== null) {
        lastRttMs = rttMs;
        const oneWay = Math.round(rttMs / 2);
        const e2e = Math.round(
          lastInferMs + oneWay + (data.exec_us || 0) / 1000,
        );
        $("mNetMs").textContent = `MQTT RTT: ${rttMs} ms`;
        $("mE2E").textContent = `${e2e} ms`;
      }
    },
    onCctvWebRtcStream: (stream) => {
      $("cctvFallbackImg").classList.add("hidden");
      $("cctvRemoteVideo").classList.remove("hidden");
      $("cctvRemoteVideo").srcObject = stream;
      $("cctvBadge").textContent = "🟢 Live WebRTC P2P";
    },
    onCctvFallbackFrame: (dataUrl) => {
      $("cctvRemoteVideo").classList.add("hidden");
      $("cctvFallbackImg").classList.remove("hidden");
      $("cctvFallbackImg").src = dataUrl;
      $("cctvBadge").textContent = "🟡 Live Fallback MQTT";
    },
  });
  bridge.connect();

  // Muat Model AI SSDLite-MobileNetV3 (Auto TF.js / ONNX)
  aiEngine = new SSDLiteEngine();
  try {
    const info = await aiEngine.init();
    $("badgeModel").textContent = `AI: ${info.runtime}`;
    $("badgeModel").className = "pill pill-ok";
    $("rngConf").value = info.conf.toFixed(2);
    $("lblConfVal").textContent = info.conf.toFixed(2);
  } catch (err) {
    $("badgeModel").textContent = "AI: Belum Ada Model";
    $("badgeModel").className = "pill pill-warn";
    console.warn(err);
  }

  // Tombol Topbar
  $("btnModeAI").onclick = () => switchMode("ai");
  $("btnModeManual").onclick = () => switchMode("manual");
  $("btnReconnectCctv").onclick = () => bridge.requestCctvStream();
  $("btnLogout").onclick = () => location.reload();

  $("btnHome").onclick = () => {
    isEstop = false;
    $("btnEstop").classList.remove("active-estop");
    $("btnEstop").textContent = "🛑 E-STOP";
    applyHomeReset(true);
  };

  $("btnEstop").onclick = () => {
    isEstop = !isEstop;
    $("btnEstop").classList.toggle("active-estop", isEstop);
    $("btnEstop").textContent = isEstop ? "▶ RESUME" : "🛑 E-STOP";
    bridge.sendArmCommand(isEstop ? "estop" : "resume");
  };

  // Opsi AI
  $("selGripMode").onchange = (e) => {
    kin.gripMode = e.target.value;
  };
  $("rngConf").oninput = (e) => {
    aiEngine.confThreshold = parseFloat(e.target.value);
    $("lblConfVal").textContent = aiEngine.confThreshold.toFixed(2);
  };
  $("rngEma").oninput = (e) => {
    kin.emaAlpha = parseFloat(e.target.value);
    $("lblEmaVal").textContent = kin.emaAlpha.toFixed(2);
  };

  $("btnStartAiCam").onclick = toggleAiCamera;
  $("btnExportCsv").onclick = exportUasCsv;
}

function syncModeToEsp(mode) {
  bridge?.sendArmCommand(mode === "ai" ? "mode_ai" : "mode_manual");
}

function switchMode(mode, syncToEsp = true) {
  controlMode = mode;
  $("btnModeAI").classList.toggle("active", mode === "ai");
  $("btnModeManual").classList.toggle("active", mode === "manual");
  $("aiPanelBody").classList.toggle("hidden", mode !== "ai");
  $("manualPanelBody").classList.toggle("hidden", mode !== "manual");
  $("btnStartAiCam").classList.toggle("hidden", mode !== "ai");
  $("leftPanelTitle").textContent =
    mode === "ai"
      ? "🤖 Deteksi Tangan Real-Time (SSDLite-MobileNetV3)"
      : "🎛️ Kontrol Manual Remote 4-DOF";
  if (syncToEsp) {
    lastLocalModeSwitchMs = performance.now();
    syncModeToEsp(mode);
  }
}

// ===================== 4. LOOP INFERENSI AI + KONTROL IK =====================
async function toggleAiCamera() {
  ensureAudioContext();
  const vid = $("aiVideo");
  if (aiRunning) {
    aiRunning = false;
    vid.srcObject?.getTracks().forEach((t) => t.stop());
    vid.srcObject = null;
    $("btnStartAiCam").textContent = "▶ Aktifkan Kamera AI";
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user",
      width: { ideal: 640 },
      height: { ideal: 480 },
    },
    audio: false,
  });
  vid.srcObject = stream;
  await vid.play();
  aiRunning = true;
  $("btnStartAiCam").textContent = "⏹ Stop Kamera AI";
  runAiLoop();
}

async function runAiLoop() {
  const vid = $("aiVideo");
  const canvas = $("aiCanvas");
  const ctx = canvas.getContext("2d");
  let fpsSmooth = 0;

  while (aiRunning) {
    if (controlMode === "ai" && aiEngine?.runtime && vid.readyState >= 2) {
      const { detections, inferMs } = await aiEngine.detect(vid);
      lastInferMs = inferMs;
      const instFps = 1000 / Math.max(inferMs, 1);
      fpsSmooth = fpsSmooth ? fpsSmooth * 0.8 + instFps * 0.2 : instFps;

      // Render bounding box ke overlay canvas
      if (canvas.width !== vid.videoWidth) {
        canvas.width = vid.videoWidth || 640;
        canvas.height = vid.videoHeight || 480;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const best = detections[0] || null;
      for (const d of detections) drawBox(ctx, d, canvas.width, canvas.height);

      const res = kin.processDetection(best);

      // Update UI Metrik
      $("mFps").textContent = `${fpsSmooth.toFixed(1)} FPS`;
      $("mInferMs").textContent = `Infer: ${inferMs.toFixed(1)} ms`;
      $("mGesture").textContent = best ? best.label.toUpperCase() : "—";
      $("mConf").textContent = best
        ? `Conf: ${(best.score * 100).toFixed(1)}%`
        : "Conf: 0%";
      $("mRZ").textContent =
        `${res.rz.r.toFixed(1)}, ${res.rz.z.toFixed(1)} cm`;
      $("mGripState").textContent =
        `Gripper: ${res.gripClosed ? "CLOSED" : "OPEN"}`;

      // Indikator Dwell-Time
      $("dwellWrap").classList.toggle("hidden", !res.dwell.active);
      if (res.dwell.active) {
        $("dwellFill").style.width = `${Math.round(res.dwell.pct * 100)}%`;
        $("dwellLabel").textContent = res.dwell.text;
      }

      // Kirim ke ESP32 + update 3D Twin
      if (!isEstop && best) {
        let sent = false;
        if (res.actionEvent === "RESET_HOME") {
          sent = applyHomeReset(false);
        } else {
          sent = bridge.sendArmAngles(res.angles, Boolean(res.actionEvent));
          twin.setAngles(res.angles);
          updateAngleReadouts(res.angles);
        }
        if (sent && uasLogs.length < 5000) {
          uasLogs.push({
            time: new Date().toISOString(),
            gesture: best.label,
            conf: +best.score.toFixed(3),
            infer_ms: +inferMs.toFixed(2),
            rtt_ms: lastRttMs,
            e2e_ms: Math.round(inferMs + lastRttMs / 2),
            base: +res.angles.base.toFixed(1),
            shoulder: +res.angles.shoulder.toFixed(1),
            elbow: +res.angles.elbow.toFixed(1),
            grip: +res.angles.grip.toFixed(1),
            grip_mode: kin.gripMode,
          });
          $("mLogCount").textContent = uasLogs.length;
        }
      }
    }
    await new Promise((r) => requestAnimationFrame(r));
  }
}

function drawBox(ctx, det, W, H) {
  const palette = {
    open: "#22c55e",
    pinch: "#38bdf8",
    fist: "#f97316",
    reset: "#eab308",
    thumb: "#eab308",
  };
  const color = palette[det.label] || "#ffffff";
  const [x1, y1, x2, y2] = det.box;
  const rx = x1 * W,
    ry = y1 * H,
    rw = (x2 - x1) * W,
    rh = (y2 - y1) * H;

  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.strokeRect(rx, ry, rw, rh);

  const tag = `${det.label.toUpperCase()} ${(det.score * 100).toFixed(0)}%`;
  ctx.font = "bold 14px Inter, sans-serif";
  const tw = ctx.measureText(tag).width + 12;
  ctx.fillStyle = color;
  ctx.fillRect(rx, Math.max(0, ry - 24), tw, 22);
  ctx.fillStyle = "#020617";
  ctx.fillText(tag, rx + 6, Math.max(15, ry - 8));
}

// ===================== 5. KONTROL MANUAL & READOUT =====================
function setupManualControls() {
  const ids = [
    ["sldBase", "valBase", "base"],
    ["sldShoulder", "valShoulder", "shoulder"],
    ["sldElbow", "valElbow", "elbow"],
    ["sldGrip", "valGrip", "grip"],
  ];
  for (const [sId, vId, key] of ids) {
    $(sId).addEventListener("input", (e) => {
      const val = parseFloat(e.target.value);
      $(vId).textContent = `${val}°`;
      kin.angles[key] = val;
      if (controlMode === "manual" && !isEstop) {
        twin.setAngles(kin.angles);
        updateAngleReadouts(kin.angles);
        bridge.sendArmAngles(kin.angles);
      }
    });
  }

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.onclick = () => {
      const p = btn.dataset.preset;
      if (p === "home") kin.angles = { ...APP_CONFIG.arm.home };
      if (p === "reach")
        kin.angles = {
          base: 90,
          shoulder: 35,
          elbow: 135,
          grip: kin.angles.grip,
        };
      if (p === "pick")
        kin.angles = { base: 90, shoulder: 20, elbow: 110, grip: 100 };
      if (p === "toggleGrip") {
        kin.gripClosed = !kin.gripClosed;
        kin.angles.grip = kin.gripClosed
          ? APP_CONFIG.arm.gripCloseAngle
          : APP_CONFIG.arm.gripOpenAngle;
      }
      syncSliders(kin.angles);
      twin.setAngles(kin.angles);
      updateAngleReadouts(kin.angles);
      bridge.sendArmAngles(kin.angles, true);
    };
  });
}

function syncSliders(a) {
  $("sldBase").value = a.base;
  $("valBase").textContent = `${Math.round(a.base)}°`;
  $("sldShoulder").value = a.shoulder;
  $("valShoulder").textContent = `${Math.round(a.shoulder)}°`;
  $("sldElbow").value = a.elbow;
  $("valElbow").textContent = `${Math.round(a.elbow)}°`;
  $("sldGrip").value = a.grip;
  $("valGrip").textContent = `${Math.round(a.grip)}°`;
}

function updateAngleReadouts(a) {
  $("rdBase").textContent = `${Math.round(a.base)}°`;
  $("rdShoulder").textContent = `${Math.round(a.shoulder)}°`;
  $("rdElbow").textContent = `${Math.round(a.elbow)}°`;
  $("rdGrip").textContent = `${Math.round(a.grip)}°`;
}

// ===================== 6. KALIBRATOR PIVOT 3D STL =====================
function setupCalibratorUI() {
  let open = false;
  const loadFields = () => {
    const k = $("calibTarget").value;
    const t = twin.calib.parts[k];
    $("cPx").value = t.pos[0];
    $("cPy").value = t.pos[1];
    $("cPz").value = t.pos[2];
    $("cRx").value = t.rot[0];
    $("cRy").value = t.rot[1];
    $("cRz").value = t.rot[2];
  };

  $("btnToggleCalib").onclick = () => {
    open = !open;
    isCalibrating = open;
    $("calibDrawer").classList.toggle("hidden", !open);
    twin.setCalibrationMode(open);
    if (open) {
      const neutral = { base: 90, shoulder: 90, elbow: 100, grip: 0 };
      kin.angles = { ...neutral };
      syncSliders(neutral);
      twin.setAngles(neutral, true);
      loadFields();
    }
  };

  $("calibTarget").onchange = loadFields;
  ["cPx", "cPy", "cPz", "cRx", "cRy", "cRz"].forEach((id) => {
    $(id).oninput = () => {
      const k = $("calibTarget").value;
      twin.updatePartCalib(
        k,
        [+$("cPx").value || 0, +$("cPy").value || 0, +$("cPz").value || 0],
        [+$("cRx").value || 0, +$("cRy").value || 0, +$("cRz").value || 0],
      );
    };
  });

  $("btnCopyCalib").onclick = async () => {
    await navigator.clipboard.writeText(twin.getCalibJSON());
    $("btnCopyCalib").textContent = "✅ Tersalin!";
    setTimeout(() => ($("btnCopyCalib").textContent = "📋 Copy JSON"), 1500);
  };
}

// ===================== 7. EXPORT CSV LOG LATENSI UNTUK LAPORAN UAS =====================
function exportUasCsv() {
  if (!uasLogs.length)
    return alert("Belum ada data log AI. Jalankan Mode AI dulu!");
  const header = Object.keys(uasLogs[0]).join(",");
  const rows = uasLogs.map((r) => Object.values(r).join(","));
  const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `UAS_Telemetry_SSDLite_Arm_${Date.now()}.csv`;
  a.click();
}
