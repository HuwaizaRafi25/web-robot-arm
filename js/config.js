export const APP_CONFIG = {
  // 1. Login Statis (tanpa database)
  users: [
    { user: "operator", pass: "polman2026", defaultRole: "operator" },
    { user: "cctv", pass: "polman2026", defaultRole: "cctv" },
  ],

  // 2. Broker MQTT EMQX Cloud Serverless (WSS Port 8084 WAJIB untuk HTTPS Vercel!)
  mqtt: {
    url: "wss://w0554b16.ala.eu-central-1.emqxsl.com:8084/mqtt", // GANTI sesuai EMQX Cloud kamu
    username: "arm_uas",
    password: "AEC2GACOR!",
    topics: {
      cmd: "polman/k6/arm/cmd",
      ack: "polman/k6/arm/ack",
      status: "polman/k6/arm/status",
      cctvSignal: "polman/k6/cctv/signal",
      cctvFrame: "polman/k6/cctv/frame",
    },
    sendIntervalMs: 65, // ~15 Hz throttle ke ESP32 (halus & anti-flood)
  },

  // 3. Kalibrasi Fisik Robot Arm Seven (Sesuai hasil tes & pengukuranmu)
  arm: {
    L1: 12.0, // cm: poros shoulder -> poros elbow
    L2: 12.0, // cm: poros elbow -> ujung gripper fisik
    limits: {
      base: { min: 0, max: 180 },
      shoulder: { min: 0, max: 90 },
      elbow: { min: 20, max: 180 },
      grip: { min: 0, max: 100 }, // 100 = buka, 0 = tutup/capit
    },
    home: { base: 90, shoulder: 60, elbow: 100, grip: 100 },
    gripOpenAngle: 100,
    gripCloseAngle: 10, // sisakan 10° agar servo SG90 tidak stall panas saat mencapit
    // Offset mekanis sesuai kalibrasi (saat siku tegak lurus 90°, sudut servomu = 100°)
    shoulderOffsetDeg: 0,
    elbowOffsetDeg: 10,
    mirrorBase: true, // tangan ke kiri layar -> Base naik ke kiri
    // Ruang kerja aman kamera -> (R, Z) dalam cm
    workspace: {
      rMin: 7.5,  rMax: 22.0,  // Maju-mundur penuh (L1+L2 = 24 cm)
      zMin: -8.5, zMax: 16.5,  // -8.5 cm = capit turun menyentuh meja/lantai!
      sizeMin: 0.17,           // Tangan jauh (~75 cm)
      sizeMax: 0.44,           // Tangan maju (~30 cm, tak perlu terlalu nempel lensa)
    },
    dwellPinchMs: 700,
    dwellResetMs: 900,
    pinchCooldownMs: 1200,
  },

  // 4. Konfigurasi 3D Digital Twin (5 File STL -> bisa di-tune live lalu paste JSON di sini!)
  twin3d: {
    stlScale: 0.02,
    parts: {
      base_large: {
        pos: [-0.1, 0, 0.1],
        rot: [-90, 0, 45],
      },
      pivot_base: {
        pos: [0, 0.3, 0],
        rot: [0, 0, 90],
      },
      base_rotation: {
        pos: [0, 0, 0],
        rot: [0, 90, 90],
      },
      pivot_shoulder: {
        pos: [0.9, -0.2, 0],
        rot: [90, -180, 90],
      },
      lower_arm: {
        pos: [2, 3.9, -0.09],
        rot: [90, -90, -30],
      },
      pivot_elbow: {
        pos: [0, 2.1, 1.2],
        rot: [0, 0, 0],
      },
      gripper_upper_arm: {
        pos: [2.3, 3.85, -1.55],
        rot: [100, 0, 90],
      },
      pivot_grip: {
        pos: [0.04, 0, 1.1],
        rot: [10, 90, 180],
      },
      gripper: {
        pos: [-3.25, -2.3, -3.8],
        rot: [0, 0, 0],
      },
    },
  },
};
