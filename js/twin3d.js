import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { APP_CONFIG } from "./config.js";

const deg2rad = (d) => (d * Math.PI) / 180;

export class RobotTwin3D {
  constructor(container) {
    this.container = container;
    this.calib = structuredClone(APP_CONFIG.twin3d);
    this.nodes = {}; // Menyimpan offsetGroup (pos/rot kalibrasi) & holder mesh
    this.spins = {}; // Menyimpan spinGroup murni (khusus rotasi servo lokal!)
    this.axesHelpers = [];

    this.targetAngles = { ...APP_CONFIG.arm.home };
    this.displayAngles = { ...APP_CONFIG.arm.home };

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

    this.scene.add(new THREE.AmbientLight(0x94a3b8, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.35);
    key.position.set(5, 9, 6);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x38bdf8, 0.8);
    rim.position.set(-6, 4, -5);
    this.scene.add(rim);

    const grid = new THREE.GridHelper(10, 20, 0x38bdf8, 0x1e293b);
    this.scene.add(grid);

    new ResizeObserver(() => {
      const nw = this.container.clientWidth,
        nh = this.container.clientHeight;
      if (nw > 0 && nh > 0) {
        this.camera.aspect = nw / nh;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(nw, nh);
      }
    }).observe(this.container);
  }

  // 2-Layer Pivot: offsetGroup (kalibrasi tetap) -> spinGroup (putar servo murni lokal!)
  makePivot(key, parent) {
    const offsetGroup = new THREE.Group();
    parent.add(offsetGroup);
    this.nodes[key] = offsetGroup;
    this.applyTransform(key);

    const spinGroup = new THREE.Group();
    offsetGroup.add(spinGroup);
    this.spins[key] = spinGroup;

    const ah = new THREE.AxesHelper(0.95);
    ah.visible = false;
    spinGroup.add(ah);
    this.axesHelpers.push(ah);

    return spinGroup;
  }

  buildKinematicChain() {
    const root = new THREE.Group();
    this.scene.add(root);

    const pBase = this.makePivot("pivot_base", root);
    const pShoulder = this.makePivot("pivot_shoulder", pBase);
    const pElbow = this.makePivot("pivot_elbow", pShoulder);
    const pGrip = this.makePivot("pivot_grip", pElbow);

    const loader = new STLLoader();
    const specs = [
      {
        key: "base_large",
        parent: root,
        color: 0x334155,
        fallback: () => new THREE.CylinderGeometry(1.1, 1.25, 0.8, 24),
      },
      {
        key: "base_rotation",
        parent: pBase,
        color: 0x0284c7,
        fallback: () => new THREE.CylinderGeometry(0.75, 0.8, 0.6, 20),
      },
      {
        key: "lower_arm",
        parent: pShoulder,
        color: 0x38bdf8,
        fallback: () => {
          const g = new THREE.BoxGeometry(0.32, 2.4, 0.38);
          g.translate(0, 1.2, 0);
          return g;
        },
      },
      {
        key: "gripper_upper_arm",
        parent: pElbow,
        color: 0x818cf8,
        fallback: () => {
          const g = new THREE.BoxGeometry(0.3, 0.3, 2.4);
          g.translate(0, 0, 1.2);
          return g;
        },
      },
      {
        key: "gripper",
        parent: pGrip,
        color: 0x22c55e,
        fallback: () => {
          const g = new THREE.BoxGeometry(0.16, 0.22, 0.85);
          g.translate(0.18, 0, 0.42);
          return g;
        },
      },
    ];

    for (const sp of specs) {
      const holder = new THREE.Group();
      sp.parent.add(holder);
      this.nodes[sp.key] = holder;
      this.applyTransform(sp.key);

      const mat = new THREE.MeshStandardMaterial({
        color: sp.color,
        roughness: 0.35,
        metalness: 0.25,
      });
      loader.load(
        `./stl/${sp.key}.stl`,
        (geom) => {
          // Tarik pusat 3 part lengan ke (0,0,0) supaya TIDAK MELAYANG lagi!
          if (
            sp.key === "lower_arm" ||
            sp.key === "gripper_upper_arm" ||
            sp.key === "gripper"
          ) {
            geom.center();
          }
          geom.computeVertexNormals();
          const mesh = new THREE.Mesh(geom, mat);
          mesh.scale.setScalar(this.calib.stlScale);
          holder.add(mesh);
        },
        undefined,
        () => {
          holder.add(new THREE.Mesh(sp.fallback(), mat));
        },
      );
    }
    this.applyJointSpins(this.displayAngles);
  }

  applyTransform(key) {
    const node = this.nodes[key];
    const t = this.calib.parts[key];
    if (!node || !t) return;
    node.position.set(t.pos[0], t.pos[1], t.pos[2]);
    // KUNCI: Semua Pivot wajib rot [0,0,0] agar sumbu putar servo selalu tegak lurus!
    if (key.startsWith("pivot_")) {
      node.rotation.set(0, 0, 0);
      t.rot = [0, 0, 0];
    } else {
      node.rotation.set(
        deg2rad(t.rot[0]),
        deg2rad(t.rot[1]),
        deg2rad(t.rot[2]),
      );
    }
  }

  setCalibrationMode(enabled) {
    this.axesHelpers.forEach((a) => (a.visible = enabled));
  }

  updatePartCalib(key, pos, rot) {
    this.calib.parts[key] = { pos, rot };
    this.applyTransform(key);
  }

  getCalibJSON() {
    return JSON.stringify(this.calib, null, 2);
  }

  setAngles(angles, instant = false) {
    this.targetAngles = { ...angles };
    if (instant) {
      this.displayAngles = { ...angles };
      this.applyJointSpins(this.displayAngles);
    }
  }

  // Hanya memutar spinGroup pada sumbu lokal murni (0% Euler coupling!)
  applyJointSpins({ base, shoulder, elbow, grip }) {
    const sB = this.spins.pivot_base;
    const sS = this.spins.pivot_shoulder;
    const sE = this.spins.pivot_elbow;
    const sG = this.spins.pivot_grip;
    if (!sB || !sS || !sE || !sG) return;

    sB.rotation.set(0, deg2rad(base - 90), 0);
    sS.rotation.set(deg2rad(90 - shoulder), 0, 0);
    sE.rotation.set(deg2rad(-(elbow - 100)), 0, 0);
    sG.rotation.set(0, deg2rad(-(grip / 100) * 48), 0);
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    // Smooth 60 FPS lerp agar 3D tidak pernah patah/geter
    for (const k of ["base", "shoulder", "elbow", "grip"]) {
      this.displayAngles[k] +=
        (this.targetAngles[k] - this.displayAngles[k]) * 0.25;
    }
    this.applyJointSpins(this.displayAngles);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
