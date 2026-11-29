export class SSDLiteEngine {
  constructor() {
    this.runtime = null; // "tfjs" atau "onnx"
    this.tfModel = null;
    this.tfInputNHWC = true;
    this.ortSession = null;
    this.classes = ["background", "fist", "open", "pinch", "reset"];
    this.inputSize = 320;
    this.confThreshold = 0.50;
    this.iouThreshold = 0.45;

    // Offscreen canvas 320x320 untuk preprocessing super cepat
    this.canvas = document.createElement("canvas");
    this.canvas.width = 320;
    this.canvas.height = 320;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.chwBuf = new Float32Array(3 * 320 * 320);
  }

  async init() {
    let meta = {
      classes: this.classes,
      default_conf_threshold: 0.50,
      tfjs_available: true,
      tfjs_file: "tfjs_model/model.json",
      onnx_file: "ssdlite_mobilenetv3_hand.onnx",
    };
    try {
      const r = await fetch("./models/model_meta.json");
      if (r.ok) meta = await r.json();
    } catch (_) {}

    this.classes = meta.classes || this.classes;
    this.confThreshold = meta.default_conf_threshold ?? 0.50;

    // 1. Coba muat TensorFlow.js dulu jika tersedia
    if (meta.tfjs_available && window.tf) {
      try {
        await window.tf.ready();
        this.tfModel = await window.tf.loadGraphModel(`./models/${meta.tfjs_file}`);
        const shp = this.tfModel.inputs[0]?.shape || [1, 320, 320, 3];
        this.tfInputNHWC = (shp[3] === 3);
        this.runtime = "tfjs";
        return { runtime: "TF.js (WebGL)", classes: this.classes, conf: this.confThreshold };
      } catch (e) {
        console.warn("[AI] TF.js tidak tersedia / fallback ke ONNX:", e.message);
      }
    }

    // 2. Jalur ONNX Runtime Web (pakai WASM agar 100% bebas bug WebGL /Clip!)
    if (window.ort) {
      window.ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
      window.ort.env.wasm.numThreads = 1;
      this.ortSession = await window.ort.InferenceSession.create(
        `./models/${meta.onnx_file}`,
        { executionProviders: ["wasm"] }
      );
      this.runtime = "onnx";
      return { runtime: "ONNX (WASM)", classes: this.classes, conf: this.confThreshold };
    }

    throw new Error("Model AI tidak ditemukan di folder ./models/");
  }

  async detect(videoEl) {
    if (!this.runtime || videoEl.readyState < 2) return { detections: [], inferMs: 0 };
    const t0 = performance.now();

    // Mirror horizontal saat digambar ke 320x320 agar konsisten dengan tampilan layar operator
    this.ctx.save();
    this.ctx.scale(-1, 1);
    this.ctx.drawImage(videoEl, -320, 0, 320, 320);
    this.ctx.restore();

    let boxesData, scoresData, numAnchors;

    if (this.runtime === "tfjs") {
      const tf = window.tf;
      const out = tf.tidy(() => {
        let img = tf.browser.fromPixels(this.canvas).toFloat().div(255.0).expandDims(0); // [1,320,320,3]
        if (!this.tfInputNHWC) img = img.transpose([0, 3, 1, 2]);
        const res = this.tfModel.execute(img);
        const arr = Array.isArray(res) ? res : [res];
        const bT = arr.find((t) => t.shape[t.shape.length - 1] === 4) || arr[0];
        const sT = arr.find((t) => t !== bT) || arr[1];
        return { b: bT.dataSync(), s: sT.dataSync(), n: bT.shape[bT.shape.length - 2] };
      });
      boxesData = out.b; scoresData = out.s; numAnchors = out.n;
    } else {
      const pixels = this.ctx.getImageData(0, 0, 320, 320).data;
      const area = 320 * 320;
      for (let i = 0; i < area; i++) {
        const p = i * 4;
        this.chwBuf[i]            = pixels[p]     / 255.0; // R
        this.chwBuf[i + area]     = pixels[p + 1] / 255.0; // G
        this.chwBuf[i + 2 * area] = pixels[p + 2] / 255.0; // B
      }
      const tensor = new window.ort.Tensor("float32", this.chwBuf, [1, 3, 320, 320]);
      const res = await this.ortSession.run({ image: tensor });
      boxesData  = res.boxes.data;
      scoresData = res.scores.data;
      numAnchors = res.boxes.dims[1];
    }

    const detections = this.postprocessNMS(boxesData, scoresData, numAnchors);
    return { detections, inferMs: performance.now() - t0 };
  }

  postprocessNMS(boxes, scores, N) {
    const C = this.classes.length;
    const cands = [];
    for (let i = 0; i < N; i++) {
      let bestCls = -1, bestScore = this.confThreshold;
      const sBase = i * C;
      for (let c = 1; c < C; c++) { // skip 0 = background
        const sc = scores[sBase + c];
        if (sc >= bestScore) { bestScore = sc; bestCls = c; }
      }
      if (bestCls > 0) {
        const bBase = i * 4;
        const x1 = boxes[bBase], y1 = boxes[bBase + 1], x2 = boxes[bBase + 2], y2 = boxes[bBase + 3];
        if (x2 > x1 && y2 > y1) {
          cands.push({ classId: bestCls, label: this.classes[bestCls], score: bestScore, box: [x1, y1, x2, y2] });
        }
      }
    }
    cands.sort((a, b) => b.score - a.score);

    const kept = [];
    for (const c of cands) {
      let overlap = false;
      for (const k of kept) {
        if (this.iou(c.box, k.box) > this.iouThreshold) { overlap = true; break; }
      }
      if (!overlap) kept.push(c);
      if (kept.length >= 3) break;
    }
    return kept;
  }

  iou(a, b) {
    const ix1 = Math.max(a[0], b[0]), iy1 = Math.max(a[1], b[1]);
    const ix2 = Math.min(a[2], b[2]), iy2 = Math.min(a[3], b[3]);
    const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
    const areaA = (a[2] - a[0]) * (a[3] - a[1]);
    const areaB = (b[2] - b[0]) * (b[3] - b[1]);
    return inter / (areaA + areaB - inter + 1e-6);
  }
}