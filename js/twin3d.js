import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { APP_CONFIG } from "./config.js";

const deg2rad = (d) => (d * Math.PI) / 180;

export class RobotTwin3D {
  constructor(container) {
    this.container = container;
    this.calib = structuredClone(APP_CONFIG.twin3d);
    this.nodes = {};
    this.axesHelpers = [];
    this.angles = { ...APP_CONFIG.arm.home };

    this.initScene();
    this.buildKinematicChain();
    this.animate();
  }

  initScene() {
    const w = this.container.clientWidth || 400;
    const h = this.container.clientHeight || 300;
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 100);
    this.camera.position.set(5.2, 4.4, 6.2);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 1.8, 0);

    // Pencahayaan modern studio
    this.scene.add(new THREE.AmbientLight(0x94a3b8, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.35);
    key.position.set(5, 9, 6);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x38bdf8, 0.8);
    rim.position.set(-6, 4, -5);
    this.scene.add(rim);

    // Grid lantai lab
    const grid = new THREE.GridHelper(10, 20, 0x38bdf8, 0x1e293b);
    this.scene.add(grid);

    new ResizeObserver(() => {
      const nw = this.container.clientWidth, nh = this.container.clientHeight;
      if (nw > 0 && nh > 0) {
        this.camera.aspect = nw / nh;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(nw, nh);
      }
    }).observe(this.container);
  }

  makePivot(key, parent) {
    const g = new THREE.Group();
    const ah = new THREE.AxesHelper(0.9);
    ah.visible = false;
    g.add(ah);
    this.axesHelpers.push(ah);
    parent.add(g);
    this.nodes[key] = g;
    this.applyTransform(key);
    return g;
  }

  buildKinematicChain() {
    const root = new THREE.Group();
    this.scene.add(root);

    // Rantai Kinematik 5 Part: base_large -> pivot_base -> pivot_shoulder -> pivot_elbow -> pivot_grip
    const pBase     = this.makePivot("pivot_base", root);
    const pShoulder = this.makePivot("pivot_shoulder", pBase);
    const pElbow    = this.makePivot("pivot_elbow", pShoulder);
    const pGrip     = this.makePivot("pivot_grip", pElbow);

    const loader = new STLLoader();
    const specs = [
      { key: "base_large",        parent: root,      color: 0x334155, fallback: () => new THREE.CylinderGeometry(1.1, 1.25, 0.8, 24) },
      { key: "base_rotation",     parent: pBase,     color: 0x0284c7, fallback: () => new THREE.CylinderGeometry(0.75, 0.8, 0.6, 20) },
      { key: "lower_arm",         parent: pShoulder, color: 0x38bdf8, fallback: () => { const g = new THREE.BoxGeometry(0.32, 2.4, 0.38); g.translate(0, 1.2, 0); return g; } },
      { key: "gripper_upper_arm", parent: pElbow,    color: 0x818cf8, fallback: () => { const g = new THREE.BoxGeometry(0.30, 0.30, 2.4); g.translate(0, 0, 1.2); return g; } },
      { key: "gripper",           parent: pGrip,     color: 0x22c55e, fallback: () => { const g = new THREE.BoxGeometry(0.16, 0.22, 0.85); g.translate(0.18, 0, 0.42); return g; } },
    ];

    for (const sp of specs) {
      const holder = new THREE.Group();
      sp.parent.add(holder);
      this.nodes[sp.key] = holder;
      this.applyTransform(sp.key);

      const mat = new THREE.MeshStandardMaterial({ color: sp.color, roughness: 0.35, metalness: 0.25 });
      loader.load(
        `./stl/${sp.key}.stl`,
        (geom) => {
          geom.computeVertexNormals();
          const mesh = new THREE.Mesh(geom, mat);
          mesh.scale.setScalar(this.calib.stlScale);
          holder.add(mesh);
        },
        undefined,
        () => {
          // Fallback elegan jika file STL belum dimasukkan ke ./stl/
          holder.add(new THREE.Mesh(sp.fallback(), mat));
        }
      );
    }
    this.setAngles(this.angles);
  }

  applyTransform(key) {
    const node = this.nodes[key];
    const t = this.calib.parts[key];
    if (!node || !t) return;
    node.position.set(t.pos[0], t.pos[1], t.pos[2]);
    node.rotation.set(deg2rad(t.rot[0]), deg2rad(t.rot[1]), deg2rad(t.rot[2]));
  }

  setCalibrationMode(enabled) {
    this.axesHelpers.forEach((a) => (a.visible = enabled));
  }

  updatePartCalib(key, pos, rot) {
    this.calib.parts[key] = { pos, rot };
    this.applyTransform(key);
    this.setAngles(this.angles);
  }

  getCalibJSON() {
    return JSON.stringify(this.calib, null, 2);
  }

  /**
   * Sinkronkan rotasi 4 poros servo sesuai orientasi fisik Robot Arm Seven:
   * - Base (0-180, naik = ke kiri): rotasi Y (+Y = kiri)
   * - Shoulder (0=horizontal depan, 90=tegak lurus atas): rotasi X
   * - Elbow (20-180, 100=mendatar ke depan saat shoulder 90°, naik=mengayun naik): rotasi X
   * - Grip (100=buka, 0=tutup; 1 rahang kanan horizontal ala capit kepiting): rotasi Y
   */
  setAngles({ base, shoulder, elbow, grip }) {
    this.angles = { base, shoulder, elbow, grip };
    const pB = this.nodes.pivot_base;
    const pS = this.nodes.pivot_shoulder;
    const pE = this.nodes.pivot_elbow;
    const pG = this.nodes.pivot_grip;
    if (!pB || !pS || !pE || !pG) return;

    const rB = this.calib.parts.pivot_base.rot;
    const rS = this.calib.parts.pivot_shoulder.rot;
    const rE = this.calib.parts.pivot_elbow.rot;
    const rG = this.calib.parts.pivot_grip.rot;

    pB.rotation.set(deg2rad(rB[0]), deg2rad(rB[1] + (base - 90)), deg2rad(rB[2]));
    pS.rotation.set(deg2rad(rS[0] + (90 - shoulder)), deg2rad(rS[1]), deg2rad(rS[2]));
    pE.rotation.set(deg2rad(rE[0] - (elbow - 100)), deg2rad(rE[1]), deg2rad(rE[2]));
    // Capit kepiting horizontal: 100° membuka ke kanan (-Y), 0° menutup ke kiri
    const gripOpenRatio = grip / 100;
    pG.rotation.set(deg2rad(rG[0]), deg2rad(rG[1] - gripOpenRatio * 48), deg2rad(rG[2]));
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}