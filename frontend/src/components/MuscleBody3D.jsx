// MuscleBody3D — rotierbares 3D-Modell (Meshy-Scan) mit Muskel-Highlighting.
// Das GLB (public/models/muscle-body.glb, meshopt-komprimiert) ist EIN
// verschmolzener Mesh ohne anatomische Teile. Zonen entstehen zur Ladezeit:
// jedes Face wird über die Ellipsoid-Regionen aus lib/muscleRegions.js einem
// Material-Slot zugeordnet (geometry.groups) — Highlight bleibt Material-Tint
// wie beim alten prozeduralen Modell. Zonen-Keys aus shared/muscles.js.
// Props:
//   primary / secondary — string | string[]: Zonen-Keys oder roher muscle-Text
//   heat                — { [zoneKey]: hours } — Frische-Modus: färbt Zonen nach
//                         Stunden seit letztem Training (ersetzt primary/secondary,
//                         kein Puls). null/undefined = normaler Highlight-Modus.
//   view                — 'front' | 'back' (Startposition; danach frei drehbar)
//   height              — CSS-Höhe des Canvas (default 360)
//   background          — CSS-Farbe hinter der Szene (default transparent)
//   interactive         — false schaltet OrbitControls aus (default true)
//   debugZones          — true färbt jede Zone in eigener Farbe (Kalibrierung)
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { MUSCLE_ZONES, expandZones, resolveZoneKeys } from 'shared/muscles';
import { ZONE_REGIONS } from '../lib/muscleRegions.js';
import { prefersReducedMotion } from '../lib/display.js';

const MODEL_URL = '/models/muscle-body.glb';
const MODEL_HEIGHT = 1.9; // Regionen sind in diesem Maß definiert (Füße y=0)

const BODY_BASE = { color: 0xe8e2f2, roughness: 0.55, metalness: 0.05 };
const ZONE_BASE = { color: 0xb4a5d8, roughness: 0.48, metalness: 0.05 };
// off = Körperfarbe: inaktive Zonen dürfen auf der durchgehenden Haut des
// Scans nicht als Flecken sichtbar sein (anders als die alten Zonen-Blobs).
const COL = {
  off:       { color: 0xe8e2f2, emissive: 0x000000, intensity: 0 },
  primary:   { color: 0xf4506a, emissive: 0xe11d48, intensity: 0.45 },
  secondary: { color: 0xf0955f, emissive: 0xc2551f, intensity: 0.16 },
};
// Eine Farbe je MUSCLE_ZONES-Index (Dach-Keys haben keine Faces, verbrauchen aber einen Slot).
const DEBUG_COLORS = [
  0xe6194b, 0xff7f7f, 0xc00040, 0x8b0000, // brust*, oben/mitte/unten
  0x3cb44b, 0xffe119, 0x4363d8, 0xf58231, // schultern*, vorn/seite/hinten
  0x911eb4, 0x46f0f0, 0xf032e6, // bizeps, trizeps, unterarme
  0xbcf60c, 0x7fbf00, 0xd2ff7f, // core*, gerade/seitlich
  0x008080, 0x00b3b3, 0x2f4f4f, 0x9a6324, // ruecken*, lat/oben, unterer_ruecken
  0x800000, 0xb5651d, 0xffa07a, 0xff69b4, // gesaess*, gross/seite, adduktoren
  0x1e90ff, 0x228b22, // quads, hamstrings
  0xffd700, 0xdaa520, 0x8b6914, // waden*, gastro/soleus
];

// Frische-Rampe: <24 h heiß, 24–48 h warm, 48–72 h ausklingend, danach Körperfarbe.
export const HEAT_STEPS = [
  { maxHours: 24, label: '< 24 h', color: 0xf4506a, emissive: 0xe11d48, intensity: 0.35 },
  { maxHours: 48, label: '24–48 h', color: 0xf0955f, emissive: 0xc2551f, intensity: 0.14 },
  { maxHours: 72, label: '48–72 h', color: 0xedd3b2, emissive: 0x000000, intensity: 0 },
];

function heatStyle(hours) {
  if (hours == null) return COL.off;
  for (const step of HEAT_STEPS) {
    if (hours < step.maxHours) return step;
  }
  return COL.off;
}

// Regionen zu flacher Testliste auflösen; slot = Index in MUSCLE_ZONES + 1 (0 = Körper)
const REGION_TESTS = MUSCLE_ZONES.flatMap((key, i) => {
  const regions = ZONE_REGIONS[key] ?? [];
  return regions.flatMap(({ c, r, mirror = true }) => {
    const sides = mirror && c[0] !== 0 ? [1, -1] : [1];
    return sides.map((s) => ({ slot: i + 1, cx: s * c[0], cy: c[1], cz: c[2], irx: 1 / r[0], iry: 1 / r[1], irz: 1 / r[2] }));
  });
});

function classify(x, y, z) {
  let best = 0, bestD = 1;
  for (const t of REGION_TESTS) {
    const dx = (x - t.cx) * t.irx, dy = (y - t.cy) * t.iry, dz = (z - t.cz) * t.irz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d <= bestD) { bestD = d; best = t.slot; }
  }
  return best;
}

// GLB einmal laden, Positionen in den normalisierten Raum backen und Faces
// nach Zonen-Slot in geometry.groups sortieren. Geometrie wird von allen
// Instanzen geteilt — beim Unmount nie disposen.
let modelPromise = null;
function loadGroupedGeometry() {
  if (modelPromise) return modelPromise;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  modelPromise = loader.loadAsync(MODEL_URL).then((gltf) => {
    let src = null;
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => { if (o.isMesh && !src) src = o; });
    const geo = src.geometry;

    // Quantisierte Positionen → Weltkoordinaten → normalisierter Raum (Float32)
    const pos = geo.attributes.position;
    const arr = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    const box = new THREE.Box3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(src.matrixWorld);
      arr[i * 3] = v.x; arr[i * 3 + 1] = v.y; arr[i * 3 + 2] = v.z;
      box.expandByPoint(v);
    }
    const scale = MODEL_HEIGHT / (box.max.y - box.min.y);
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    for (let i = 0; i < pos.count; i++) {
      arr[i * 3] = (arr[i * 3] - cx) * scale;
      arr[i * 3 + 1] = (arr[i * 3 + 1] - box.min.y) * scale;
      arr[i * 3 + 2] = (arr[i * 3 + 2] - cz) * scale;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));

    // Faces klassifizieren und Index-Buffer nach Slot gruppieren
    const index = geo.index.array;
    const faceCount = index.length / 3;
    const slotOf = new Uint8Array(faceCount);
    for (let f = 0; f < faceCount; f++) {
      const a = index[f * 3] * 3, b = index[f * 3 + 1] * 3, c = index[f * 3 + 2] * 3;
      slotOf[f] = classify(
        (arr[a] + arr[b] + arr[c]) / 3,
        (arr[a + 1] + arr[b + 1] + arr[c + 1]) / 3,
        (arr[a + 2] + arr[b + 2] + arr[c + 2]) / 3,
      );
    }
    // Counting-Sort nach Slot: O(Faces) statt O(Slots × Faces).
    const slotCount = MUSCLE_ZONES.length + 1;
    const counts = new Uint32Array(slotCount);
    for (let f = 0; f < faceCount; f++) counts[slotOf[f]]++;
    const writePtr = new Uint32Array(slotCount);
    geo.clearGroups();
    let offset = 0;
    for (let slot = 0; slot < slotCount; slot++) {
      writePtr[slot] = offset;
      geo.addGroup(offset * 3, counts[slot] * 3, slot);
      offset += counts[slot];
    }
    const newIndex = new Uint32Array(index.length);
    for (let f = 0; f < faceCount; f++) {
      const w = writePtr[slotOf[f]]++ * 3;
      newIndex[w] = index[f * 3];
      newIndex[w + 1] = index[f * 3 + 1];
      newIndex[w + 2] = index[f * 3 + 2];
    }
    geo.setIndex(new THREE.BufferAttribute(newIndex, 1));
    // Kalibrierhilfe für /dev/muskeln: Geometrie im normalisierten Raum zugreifbar machen.
    if (import.meta.env.DEV) window.__muscleGeometry = { positions: arr, index: newIndex, slotOf, zones: MUSCLE_ZONES };
    return geo;
  });
  return modelPromise;
}

export default function MuscleBody3D({
  primary = [], secondary = [], heat = null,
  view = 'front', height = 360, background = 'transparent', interactive = true,
  debugZones = false,
}) {
  const hostRef = useRef(null);
  // Startausrichtung, ohne die Szene bei jedem view-Wechsel neu zu bauen.
  const viewRef = useRef(view);
  // Gewünschte Highlights — greifen auch, wenn das GLB erst später fertig lädt.
  const wantRef = useRef({ primary, secondary, heat });
  const sceneRef = useRef(null); // { applyWanted, setView }

  // Szene einmal aufbauen
  useEffect(() => {
    const host = hostRef.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 50);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xcabfe0, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(2, 3, 3);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe4f1, 0.5);
    fill.position.set(-2, 1, -2);
    scene.add(fill);

    // Akku: nur rendern, wenn sich etwas ändert (Puls, Drehen/Dämpfen, neue
    // Farben) und die Szene sichtbar ist — sonst steht rAF komplett still.
    let raf = 0;
    let disposed = false;
    let visible = document.visibilityState === 'visible';
    let intersecting = true;
    let interacting = false;
    const zoneState = Object.fromEntries(MUSCLE_ZONES.map((k) => [k, 'off']));
    const hasPulse = () => !prefersReducedMotion() && MUSCLE_ZONES.some((k) => zoneState[k] === 'primary');

    function frame() {
      raf = 0;
      if (disposed || !visible || !intersecting) return;
      if (hasPulse()) {
        const wave = 0.5 + 0.5 * Math.sin((performance.now() / 1000) * 4.2);
        MUSCLE_ZONES.forEach((key2, i) => {
          if (zoneState[key2] === 'primary') zoneMats[i].emissiveIntensity = 0.25 + 0.55 * wave;
        });
      }
      const moved = controls ? controls.update() : false;
      renderer.render(scene, camera);
      if (hasPulse() || interacting || moved) requestRender();
    }
    function requestRender() {
      if (!raf && !disposed && visible && intersecting) raf = requestAnimationFrame(frame);
    }

    const target = new THREE.Vector3(0, 0.95, 0);
    const dist = 2.6;
    function setView(v) {
      camera.position.set(0, 1.1, v === 'back' ? -dist : dist);
      camera.lookAt(target);
      if (controls) controls.update();
      requestRender();
    }
    let controls = null;
    if (interactive) {
      controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(target);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = false;
      controls.minDistance = 1.2;
      controls.maxDistance = 6;
      controls.addEventListener('start', () => { interacting = true; requestRender(); });
      controls.addEventListener('end', () => { interacting = false; requestRender(); });
      controls.addEventListener('change', requestRender);
    }
    setView(viewRef.current);

    // Material pro Slot: 0 = Körper, danach eine Zone je MUSCLE_ZONES-Index
    const bodyMat = new THREE.MeshStandardMaterial(BODY_BASE);
    const zoneMats = MUSCLE_ZONES.map(() => new THREE.MeshStandardMaterial(ZONE_BASE));

    loadGroupedGeometry().then((geo) => {
      if (disposed) return;
      scene.add(new THREE.Mesh(geo, [bodyMat, ...zoneMats]));
      applyWanted();
    });

    function applyWanted() {
      paint();
      requestRender();
    }

    function paint() {
      if (debugZones) {
        zoneMats.forEach((mat, i) => { mat.color.setHex(DEBUG_COLORS[i % DEBUG_COLORS.length]); mat.emissive.setHex(0x000000); mat.emissiveIntensity = 0; });
        return;
      }
      const { primary: p, secondary: s, heat: h } = wantRef.current;
      if (h) {
        // Frische-Modus: statische Färbung nach Stunden, kein Puls (zoneState bleibt 'off').
        // Dach-Keys (schultern) färben ihre Teilzonen, sofern die nicht selbst frischer sind.
        MUSCLE_ZONES.forEach((key2, i) => {
          zoneState[key2] = 'off';
          const parentHours = Object.entries(h)
            .filter(([k]) => expandZones([k]).includes(key2))
            .map(([, v]) => v);
          const hours = parentHours.length ? Math.min(...parentHours) : null;
          const c = heatStyle(hours);
          const mat = zoneMats[i];
          mat.color.setHex(c.color); mat.emissive.setHex(c.emissive); mat.emissiveIntensity = c.intensity;
        });
        return;
      }
      const prim = new Set(expandZones(resolveZoneKeys(p)));
      const sec = new Set(expandZones(resolveZoneKeys(s)).filter((k) => !prim.has(k)));
      MUSCLE_ZONES.forEach((key2, i) => {
        const state = prim.has(key2) ? 'primary' : sec.has(key2) ? 'secondary' : 'off';
        zoneState[key2] = state;
        const c = COL[state];
        const mat = zoneMats[i];
        mat.color.setHex(c.color); mat.emissive.setHex(c.emissive); mat.emissiveIntensity = c.intensity;
      });
    }

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth || 1, h = host.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    });
    ro.observe(host);

    const io = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      if (intersecting) requestRender();
      else { cancelAnimationFrame(raf); raf = 0; }
    });
    io.observe(host);
    function onVisibility() {
      visible = document.visibilityState === 'visible';
      if (visible) requestRender();
      else { cancelAnimationFrame(raf); raf = 0; }
    }
    document.addEventListener('visibilitychange', onVisibility);

    sceneRef.current = { applyWanted, setView };
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      if (controls) controls.dispose();
      renderer.dispose();
      bodyMat.dispose();
      zoneMats.forEach((m) => m.dispose());
      // Geometrie ist modulweit geteilt — nicht disposen.
      host.removeChild(renderer.domElement);
      sceneRef.current = null;
    };
  }, [interactive, debugZones]);

  // Highlights bei Prop-Änderung
  useEffect(() => {
    wantRef.current = { primary, secondary, heat };
    sceneRef.current?.applyWanted();
  }, [primary, secondary, heat]);

  // Kamera bei view-Änderung
  useEffect(() => { sceneRef.current?.setView(view); }, [view]);

  return <div ref={hostRef} style={{ width: '100%', height, background, touchAction: 'none' }} />;
}
