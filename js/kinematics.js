import { APP_CONFIG } from "./config.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp  = (a, b, t) => a + (b - a) * t;
const rad2deg = (r) => (r * 180) / Math.PI;

export class ArmKinematicsController {
  constructor() {
    this.cfg = APP_CONFIG.arm;
    this.angles = { ...this.cfg.home };
    this.gripClosed = false;
    this.gripMode = "toggle"; // "toggle" (best practice) atau "hold"
    this.emaAlpha = 0.30;
    this.lastRZ = { r: 12.0, z: 12.0 };

    // State dwell-time anti-false-positive
    this.pinchStartMs = 0;
    this.resetStartMs = 0;
    this.lastPinchToggleMs = 0;
  }

  resetHome() {
    this.angles = { ...this.cfg.home };
    this.gripClosed = false;
    this.pinchStartMs = 0;
    this.resetStartMs = 0;
    return { ...this.angles };
  }

  /**
   * 2-DOF Planar Inverse Kinematics (Segitiga Sama Kaki L1 = L2 = 12 cm)
   * Konfigurasi Elbow-Up agar siku tidak menabrak meja.
   */
  solve2DOF(R, Z) {
    const L1 = this.cfg.L1;
    const L2 = this.cfg.L2;
    const maxD = L1 + L2 - 1.2; // batas aman 22.8 cm (hindari singularitas lurus 24 cm)
    const minD = 5.5;

    let D = Math.hypot(R, Z);
    if (D > maxD) {
      const s = maxD / D;
      R *= s; Z *= s; D = maxD;
    } else if (D < minD) {
      const s = minD / Math.max(D, 1e-4);
      R *= s; Z *= s; D = minD;
    }

    const alpha = Math.atan2(Z, R);
    const cosGamma = clamp((L1 * L1 + D * D - L2 * L2) / (2 * L1 * D), -1, 1);
    const gamma = Math.acos(cosGamma);

    const cosBeta = clamp((L1 * L1 + L2 * L2 - D * D) / (2 * L1 * L2), -1, 1);
    const beta = Math.acos(cosBeta);

    // Shoulder = 0° horizontal depan, 90° tegak ke atas
    const shoulderGeom = rad2deg(alpha + gamma);
    // Elbow = sudut dalam siku (90° fisik = 100° servo -> offset +10°)
    const elbowGeom = rad2deg(beta);

    const lim = this.cfg.limits;
    return {
      shoulder: clamp(shoulderGeom + this.cfg.shoulderOffsetDeg, lim.shoulder.min, lim.shoulder.max),
      elbow:    clamp(elbowGeom + this.cfg.elbowOffsetDeg, lim.elbow.min, lim.elbow.max),
      rClamped: R,
      zClamped: Z,
    };
  }

  /**
   * Memproses 1 deteksi terbaik dari SSDLite-MobileNetV3 menjadi target 4 servo.
   * det = { label: "open"|"pinch"|"fist"|"reset", score, box: [x1, y1, x2, y2] } atau null
   */
  processDetection(det, nowMs = performance.now()) {
    let dwell = { active: false, pct: 0, text: "" };
    let actionEvent = null;

    if (!det) {
      this.pinchStartMs = 0;
      this.resetStartMs = 0;
      return { angles: { ...this.angles }, dwell, rz: this.lastRZ, gripClosed: this.gripClosed, actionEvent };
    }

    const { label, box } = det;
    const [x1, y1, x2, y2] = box;
    const cx = (x1 + x2) * 0.5;
    const cy = (y1 + y2) * 0.5;
    const size = Math.sqrt(Math.max(1e-5, (x2 - x1) * (y2 - y1))); // akar luas -> linear thd jarak kamera

    // 1. Kelas FIST -> Idle / Pause Tracking (aman untuk istirahat)
    if (label === "fist") {
      this.pinchStartMs = 0;
      this.resetStartMs = 0;
      return { angles: { ...this.angles }, dwell, rz: this.lastRZ, gripClosed: this.gripClosed, actionEvent: "IDLE" };
    }

    // 2. Kelas RESET (Thumbs-Up) -> Dwell 0.9s lalu kembali Home
    if (label === "reset") {
      this.pinchStartMs = 0;
      if (!this.resetStartMs) this.resetStartMs = nowMs;
      const pct = clamp((nowMs - this.resetStartMs) / this.cfg.dwellResetMs, 0, 1);
      dwell = { active: true, pct, text: `RESET HOME ${Math.round(pct * 100)}%` };
      if (pct >= 1) {
        this.resetHome();
        actionEvent = "RESET_HOME";
      }
      return { angles: { ...this.angles }, dwell, rz: this.lastRZ, gripClosed: this.gripClosed, actionEvent };
    } else {
      this.resetStartMs = 0;
    }

    // 3. Kelas PINCH -> Best Practice: Freeze Posisi + Toggle Dwell 0.7s (anti Depth-Jump!)
    if (label === "pinch") {
      if (this.gripMode === "toggle") {
        if (nowMs - this.lastPinchToggleMs >= this.cfg.pinchCooldownMs) {
          if (!this.pinchStartMs) this.pinchStartMs = nowMs;
          const pct = clamp((nowMs - this.pinchStartMs) / this.cfg.dwellPinchMs, 0, 1);
          dwell = { active: true, pct, text: this.gripClosed ? "LEPAS CAPIT..." : "MENCAPIT..." };
          if (pct >= 1) {
            this.gripClosed = !this.gripClosed;
            this.angles.grip = this.gripClosed ? this.cfg.gripCloseAngle : this.cfg.gripOpenAngle;
            this.lastPinchToggleMs = nowMs;
            this.pinchStartMs = 0;
            actionEvent = this.gripClosed ? "GRIP_CLOSE" : "GRIP_OPEN";
          }
        }
        // Posisi Base/Shoulder/Elbow DIBEKUKAN saat pinch!
        return { angles: { ...this.angles }, dwell, rz: this.lastRZ, gripClosed: this.gripClosed, actionEvent };
      } else {
        // Mode Hold (opsional untuk eksperimen laporan UAS)
        this.gripClosed = true;
        this.angles.grip = this.cfg.gripCloseAngle;
      }
    } else {
      this.pinchStartMs = 0;
      if (this.gripMode === "hold" && label === "open") {
        this.gripClosed = false;
        this.angles.grip = this.cfg.gripOpenAngle;
      }
    }

    // 4. Kelas OPEN (atau Hold-Pinch) -> Dynamic Safe-Margin Active Zone + 2-DOF IK
    const ws = this.cfg.workspace;
    const boxW = Math.max(0.05, x2 - x1);
    const boxH = Math.max(0.05, y2 - y1);

    // Margin dinamis = setengah ukuran kotak tangan + 6% ruang aman (dibatasi 14%..36%)
    // Saat tangan maju & membesar, rentang aktif otomatis menyempit agar 100% jangkauan tetap tercapai!
    const marginX = clamp(0.5 * boxW + 0.06, 0.14, 0.36);
    const marginY = clamp(0.5 * boxH + 0.06, 0.14, 0.36);

    const uX = clamp((cx - marginX) / (1.0 - 2.0 * marginX), 0, 1);
    const uY = clamp((cy - marginY) / (1.0 - 2.0 * marginY), 0, 1);

    const xNorm = this.cfg.mirrorBase ? (1.0 - uX) : uX;
    const tgtBase = clamp(xNorm * 180.0, this.cfg.limits.base.min, this.cfg.limits.base.max);

    const rNorm = clamp((size - ws.sizeMin) / (ws.sizeMax - ws.sizeMin), 0, 1);
    const zNorm = 1.0 - uY; // uY=1 (tangan turun di zona bawah) -> Z=-8.5 cm (menyentuh lantai!)
    const targetR = lerp(ws.rMin, ws.rMax, rNorm);
    const targetZ = lerp(ws.zMin, ws.zMax, zNorm);

    const ik = this.solve2DOF(targetR, targetZ);
    this.lastRZ = { r: ik.rClamped, z: ik.zClamped };

    const a = this.emaAlpha;
    const smooth = (cur, tgt) => (Math.abs(tgt - cur) < 1.0 ? cur : lerp(cur, tgt, a));
    this.angles.base     = smooth(this.angles.base, tgtBase);
    this.angles.shoulder = smooth(this.angles.shoulder, ik.shoulder);
    this.angles.elbow    = smooth(this.angles.elbow, ik.elbow);

    return { angles: { ...this.angles }, dwell, rz: this.lastRZ, gripClosed: this.gripClosed, actionEvent };
  }
}