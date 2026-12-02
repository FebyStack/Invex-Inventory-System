import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * 3D stock still life for the sign-in pages, modelled in code (no model files, no photos): a wooden pallet with a
 * stack of taped kraft boxes carrying barcode labels, and a blue plastic tote. Transparent canvas over the page's
 * background. Items drop in once (critically damped), the scene turns gently with the pointer on desktop, and the
 * loop stops rendering once everything has settled. Reduced motion: one still frame. No WebGL: renders nothing.
 */
export default function StockScene() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch { return; }

    const dark = !document.body.classList.contains('light');
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = dark ? 1.05 : 0.92;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.setAttribute('aria-hidden', 'true');
    el.appendChild(renderer.domElement);

    const disposables: { dispose: () => void }[] = [];
    const keep = <T extends { dispose: () => void }>(x: T) => { disposables.push(x); return x; };

    const scene = new THREE.Scene();
    const pmrem = keep(new THREE.PMREMGenerator(renderer));
    const envMap = keep(pmrem.fromScene(new RoomEnvironment(), 0.04).texture);
    scene.environment = envMap;
    scene.environmentIntensity = dark ? 0.55 : 0.6;

    const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);

    // Studio light: soft key with shadows, cool fill from the sky, a blue rim to separate the shapes from the dark.
    const key = new THREE.DirectionalLight(0xfff4e6, dark ? 2.4 : 2.6);
    key.position.set(4.5, 9, 5.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.radius = 4;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    Object.assign(key.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 30 });
    scene.add(key);
    scene.add(new THREE.HemisphereLight(0xdde8ff, dark ? 0x101016 : 0xc8ccd8, dark ? 0.55 : 0.9));
    const rim = new THREE.DirectionalLight(0x5aa8ff, dark ? 1.6 : 0.7);
    rim.position.set(-6, 3.5, -5);
    scene.add(rim);

    const ground = new THREE.Mesh(keep(new THREE.PlaneGeometry(40, 40)), keep(new THREE.ShadowMaterial({ opacity: dark ? 0.5 : 0.24 })));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // ── Materials ──
    const kraftMap = keep(canvasTexture(256, 256, (g, w, h) => {
      g.fillStyle = '#c9a274'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 2600; i++) { // paper fibres
        const v = Math.random();
        g.fillStyle = v > 0.5 ? `rgba(255,236,200,${0.05 + v * 0.08})` : `rgba(90,60,30,${0.04 + v * 0.08})`;
        g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 3, 1);
      }
    }));
    kraftMap.wrapS = kraftMap.wrapT = THREE.RepeatWrapping;
    const kraft = keep(new THREE.MeshStandardMaterial({ map: kraftMap, roughness: 0.86, metalness: 0 }));
    const tape = keep(new THREE.MeshStandardMaterial({ color: 0xc49a66, roughness: 0.32, metalness: 0, transparent: true, opacity: 0.92 }));
    const labelMap = keep(canvasTexture(256, 160, (g, w, h) => {
      g.fillStyle = '#fbfbfd'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#1d1d1f';
      let x = 20; // barcode
      while (x < w - 24) { const bw = 1 + Math.floor(Math.random() * 4); g.fillRect(x, 22, bw, 84); x += bw + 1 + Math.floor(Math.random() * 3); }
      g.fillStyle = '#86868b'; g.fillRect(20, 118, w * 0.42, 10); g.fillRect(20, 136, w * 0.26, 8);
    }));
    const label = keep(new THREE.MeshStandardMaterial({ map: labelMap, roughness: 0.55 }));
    const wood = keep(new THREE.MeshStandardMaterial({ color: 0xd9bd92, roughness: 0.9 }));
    const tote = keep(new THREE.MeshPhysicalMaterial({ color: 0x1677e8, roughness: 0.32, metalness: 0, clearcoat: 0.7, clearcoatRoughness: 0.25 }));

    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = new THREE.Mesh(keep(geo), mat);
      m.castShadow = true; m.receiveShadow = true;
      return m;
    };

    // ── Models ──
    function box(w: number, h: number, d: number) {
      const g = new THREE.Group();
      g.add(mesh(new RoundedBoxGeometry(w, h, d, 3, 0.035), kraft));
      const strip = mesh(new THREE.BoxGeometry(0.2, 0.012, d + 0.004), tape); // tape across the top seam
      strip.position.y = h / 2 + 0.004;
      g.add(strip);
      const lbl = new THREE.Mesh(keep(new THREE.PlaneGeometry(w * 0.34, w * 0.34 * 0.625)), label);
      lbl.position.set(w * 0.18, h * 0.05, d / 2 + 0.003);
      g.add(lbl);
      return g;
    }

    function pallet() {
      const g = new THREE.Group();
      for (let i = 0; i < 5; i++) { // deck boards
        const b = mesh(new RoundedBoxGeometry(2.6, 0.07, 0.36, 2, 0.015), wood);
        b.position.set(0, 0.29, -0.82 + i * 0.41);
        g.add(b);
      }
      for (const z of [-0.8, 0, 0.8]) for (const x of [-1.1, 0, 1.1]) { // blocks
        const k = mesh(new RoundedBoxGeometry(0.3, 0.2, 0.3, 2, 0.02), wood);
        k.position.set(x, 0.1 + 0.03, z);
        g.add(k);
      }
      for (const z of [-0.8, 0, 0.8]) { // bottom runners
        const r = mesh(new RoundedBoxGeometry(2.6, 0.05, 0.3, 2, 0.012), wood);
        r.position.set(0, 0.025, z);
        g.add(r);
      }
      return g;
    }

    function crate(w: number, h: number, d: number) {
      const t = 0.07;
      const g = new THREE.Group();
      const base = mesh(new RoundedBoxGeometry(w, t, d, 2, 0.025), tote); base.position.y = t / 2; g.add(base);
      const front = mesh(new RoundedBoxGeometry(w, h, t, 2, 0.025), tote); front.position.set(0, h / 2, d / 2 - t / 2); g.add(front);
      const back = front.clone(); back.position.z = -d / 2 + t / 2; g.add(back);
      const left = mesh(new RoundedBoxGeometry(t, h, d, 2, 0.025), tote); left.position.set(-w / 2 + t / 2, h / 2, 0); g.add(left);
      const right = left.clone(); right.position.x = w / 2 - t / 2; g.add(right);
      for (const s of [1, -1]) { // handle slots, darker inset
        const slot = mesh(new RoundedBoxGeometry(0.06, 0.12, d * 0.4, 2, 0.02), keep(new THREE.MeshStandardMaterial({ color: 0x0b3f86, roughness: 0.6 })));
        slot.position.set(s * (w / 2 - t / 2), h * 0.78, 0); g.add(slot);
      }
      return g;
    }

    const rig = new THREE.Group();
    scene.add(rig);

    // Each item: final position, a drop height, a start delay (s), and a resting yaw.
    type Item = { obj: THREE.Object3D; y: number; drop: number; delay: number; yaw: number };
    const items: Item[] = [];
    const place = (obj: THREE.Object3D, x: number, y: number, z: number, yaw: number, delay: number) => {
      obj.position.set(x, y, z);
      obj.rotation.y = yaw;
      rig.add(obj);
      items.push({ obj, y, drop: 2.6, delay, yaw });
    };

    const p = pallet();
    place(p, -0.9, 0, 0, 0.08, 0);
    const deck = 0.325;
    place(box(1.5, 0.95, 1.1), -1.25, deck + 0.475, 0.2, 0.06, 0.12);
    place(box(1.15, 0.75, 0.95), -0.55, deck + 0.375, -0.45, -0.1, 0.2);
    place(box(1.05, 0.7, 0.85), -1.15, deck + 0.95 + 0.35, 0.1, -0.14, 0.32);
    place(box(0.7, 0.5, 0.6), -0.5, deck + 0.75 + 0.25, -0.35, 0.22, 0.42);
    place(crate(1.45, 0.72, 1.0), 1.55, 0, 0.75, -0.32, 0.26);
    place(box(0.6, 0.92, 0.5), 1.45, 0.07 + 0.46, 0.7, -0.12, 0.5); // a box standing in the tote, peeking over the rim

    // ── Framing: measured from the scene itself, so nothing is cropped at any stage shape ──
    const REST_YAW = -0.18;
    rig.rotation.y = REST_YAW;
    rig.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(rig);
    const center = bounds.getCenter(new THREE.Vector3());
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(
      i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z));
    const viewDir = new THREE.Vector3(4.5, 3.2, 6.6).normalize(); // a three-quarter view from slightly above
    function frameCamera() {
      // Start far, then pull in until the farthest corner sits at the frame's margin (leaves room for the pointer turn).
      let dist = 14;
      for (let i = 0; i < 4; i++) {
        camera.position.copy(center).addScaledVector(viewDir, dist);
        camera.lookAt(center);
        camera.updateMatrixWorld(true);
        let extent = 0;
        for (const c of corners) { const n = c.clone().project(camera); extent = Math.max(extent, Math.abs(n.x), Math.abs(n.y)); }
        dist *= extent / 0.88;
      }
      camera.position.copy(center).addScaledVector(viewDir, dist);
      camera.lookAt(center);
    }

    // ── Motion ──
    const state = { yaw: 0, pitch: 0, tYaw: 0, tPitch: 0, vYaw: 0, vPitch: 0 };
    const onPointer = (e: PointerEvent) => {
      state.tYaw = (e.clientX / window.innerWidth - 0.5) * 0.35;
      state.tPitch = (e.clientY / window.innerHeight - 0.5) * 0.08;
      wake();
    };
    if (finePointer && !reduceMotion) window.addEventListener('pointermove', onPointer, { passive: true });

    // Critically damped spring step (Apple: damping 1.0, response ~0.45s).
    const omega = (2 * Math.PI) / 0.45;
    const springStep = (x: number, v: number, target: number, dt: number) => {
      const a = -omega * omega * (x - target) - 2 * omega * v;
      v += a * dt; x += v * dt;
      return [x, v];
    };

    const start = performance.now();
    let last = start;
    let raf = 0;
    let running = false;

    function frame(now: number) {
      const dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      const t = (now - start) / 1000;
      let busy = false;

      for (const it of items) {
        const k = reduceMotion ? 1 : Math.min(1, Math.max(0, (t - it.delay) / 0.9));
        const e = 1 - Math.pow(1 - k, 4); // ease-out: arrives fast, settles without bounce
        it.obj.position.y = it.y + (1 - e) * it.drop;
        it.obj.rotation.y = it.yaw + (1 - e) * 0.35;
        if (k < 1) busy = true;
      }
      [state.yaw, state.vYaw] = springStep(state.yaw, state.vYaw, state.tYaw, dt);
      [state.pitch, state.vPitch] = springStep(state.pitch, state.vPitch, state.tPitch, dt);
      rig.rotation.y = REST_YAW + state.yaw;
      rig.rotation.x = state.pitch;
      if (Math.abs(state.yaw - state.tYaw) > 1e-4 || Math.abs(state.vYaw) > 1e-4 || Math.abs(state.pitch - state.tPitch) > 1e-4) busy = true;

      renderer.render(scene, camera);
      if (busy) raf = requestAnimationFrame(frame);
      else running = false;
    }
    function wake() {
      if (running) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      frameCamera();
      renderer.render(scene, camera);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    wake();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('pointermove', onPointer);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={host} className="auth-3d" />;
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d')!, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
