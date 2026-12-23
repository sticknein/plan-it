// Plan-It — visualizer
// A deep solar system: the coordinator is a fiery sun at the center; every
// subagent is a planet on a Keplerian orbit around it. If a subagent spawns
// its own subagents, those become moons orbiting the parent planet. Plasma
// streams carry message activity from the sun (or parent) to each body.
// The sky runs deep: asteroid belts, a milky-way band, distant galaxies —
// and one tiny saucer that is definitely not from around here.
// The left rail displays live telemetry, account usage, and session control.
// When a session is waiting on the user, a shooting star streaks across the
// screen and detonates on that session's button.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ------------------------------------------------------------- palette ----
const C = {
  space: 0x030408,
  ember: 0xffb454,
  plasma: 0xffc070,
  moon: 0xc9c4e4,
  label: 0x9fb8d8
};

const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// --------------------------------------------------------------- scene ----
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.background = new THREE.Color(C.space);

const camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 600);
camera.position.set(0, 9, 22);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 4;
controls.maxDistance = 130;
controls.target.set(0, 0, 0);

// starlight fill so night sides aren't pure black
scene.add(new THREE.AmbientLight(0x39445e, 0.35));

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  wakeScene();
});

// ---------------------------------------------------- procedural textures ----
function glowTexture(hex, inner = 0.0) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 128 * inner, 128, 128, 128);
  const c = '#' + hex.toString(16).padStart(6, '0');
  g.addColorStop(0, c + 'cc');
  g.addColorStop(0.35, c + '55');
  g.addColorStop(1, c + '00');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(cv);
}

function galaxyTexture(coreCss, armCss) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const ctx = cv.getContext('2d');
  ctx.globalCompositeOperation = 'lighter';
  // core
  const core = ctx.createRadialGradient(128, 128, 0, 128, 128, 34);
  core.addColorStop(0, coreCss);
  core.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, 256, 256);
  // two logarithmic spiral arms of dot-stars
  for (let n = 0; n < 1600; n++) {
    const arm = n % 2;
    const t = Math.random();
    const theta = t * 3.6 * Math.PI + arm * Math.PI + (Math.random() - 0.5) * 0.35;
    const r = 6 + t * 108 + (Math.random() - 0.5) * (8 + t * 18);
    const x = 128 + Math.cos(theta) * r;
    const y = 128 + Math.sin(theta) * r * 0.62;   // squashed = inclined disc
    const a = (1 - t) * (0.14 + Math.random() * 0.3);
    ctx.fillStyle = Math.random() > 0.75 ? armCss.replace('ALPHA', a.toFixed(3))
      : `rgba(210, 220, 255, ${a.toFixed(3)})`;
    const s = Math.random() < 0.05 ? 2 : 1;
    ctx.fillRect(x, y, s, s);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// equirect planet surfaces, one flavor per agent
function planetTexture(type, seed) {
  const W = 512, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const rand = (() => {          // tiny seeded PRNG so each planet is stable
    let s = seed * 2654435761 % 4294967296;
    return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
  })();

  if (type === 'gas') {
    const palettes = [
      ['#c8a06a', '#8a6844', '#e8d0a8', '#a87c50'],   // jovian tans
      ['#7a9cc8', '#4a6a9a', '#a8c4e0', '#5c7cab'],   // neptune blues
      ['#c88a5c', '#96562e', '#e8b088', '#aa6c3c']    // hot amber
    ];
    const pal = palettes[Math.floor(rand() * palettes.length)];
    let drift = 0;
    for (let y = 0; y < H; y++) {
      drift += (rand() - 0.5) * 1.6;
      const band = Math.sin(y * 0.11 + drift * 0.05) * 0.5 + 0.5;
      const c1 = pal[Math.floor(band * 2)];
      const c2 = pal[Math.floor(band * 2) + 1] || pal[0];
      const g = ctx.createLinearGradient(0, y, W, y);
      g.addColorStop(0, c1); g.addColorStop(0.5, c2); g.addColorStop(1, c1);
      ctx.fillStyle = g;
      ctx.globalAlpha = 0.9;
      ctx.fillRect(0, y, W, 1);
    }
    ctx.globalAlpha = 1;
    // storms
    for (let i = 0; i < 4; i++) {
      const x = rand() * W, y = H * (0.3 + rand() * 0.4), r = 8 + rand() * 22;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(240, 226, 200, 0.5)');
      g.addColorStop(0.6, 'rgba(190, 140, 100, 0.3)');
      g.addColorStop(1, 'rgba(190, 140, 100, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(x, y, r * 1.6, r * 0.7, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (type === 'terran') {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0d2c50'); g.addColorStop(0.5, '#16436e'); g.addColorStop(1, '#0d2c50');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // continents: random-walk splats
    for (let c = 0; c < 9; c++) {
      let x = rand() * W, y = H * (0.15 + rand() * 0.7);
      const hue = 80 + rand() * 40, light = 22 + rand() * 14;
      for (let s = 0; s < 130; s++) {
        const r = 3 + rand() * 9;
        ctx.fillStyle = `hsla(${hue + rand() * 20}, ${30 + rand() * 25}%, ${light + rand() * 10}%, 0.85)`;
        ctx.beginPath();
        ctx.arc((x + W) % W, y, r, 0, Math.PI * 2);
        ctx.fill();
        x += (rand() - 0.5) * 16;
        y += (rand() - 0.5) * 10;
        y = Math.max(H * 0.08, Math.min(H * 0.92, y));
      }
    }
    // polar caps
    for (const [y0, y1, edge] of [[0, H * 0.07, H * 0.05], [H * 0.93, H, H * 0.05]]) {
      for (let x = 0; x < W; x += 2) {
        const ragged = rand() * edge;
        ctx.fillStyle = 'rgba(238, 244, 250, 0.95)';
        if (y0 === 0) ctx.fillRect(x, 0, 2, y1 + ragged);
        else ctx.fillRect(x, y0 - ragged, 2, H - y0 + ragged);
      }
    }
  } else if (type === 'ice') {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#c2d8e6'); g.addColorStop(0.5, '#a8c4d8'); g.addColorStop(1, '#c2d8e6');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 60; i++) {   // streaks
      const y = rand() * H;
      ctx.strokeStyle = `rgba(${rand() > 0.5 ? '255, 255, 255' : '130, 160, 190'}, ${0.1 + rand() * 0.25})`;
      ctx.lineWidth = 1 + rand() * 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(W * 0.3, y + (rand() - 0.5) * 24, W * 0.7, y + (rand() - 0.5) * 24, W, y);
      ctx.stroke();
    }
    for (let i = 0; i < 14; i++) {   // cracks
      ctx.strokeStyle = 'rgba(90, 120, 150, 0.4)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      let x = rand() * W, y = rand() * H;
      ctx.moveTo(x, y);
      for (let s = 0; s < 6; s++) {
        x += (rand() - 0.5) * 90; y += (rand() - 0.5) * 40;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  } else { // rocky
    ctx.fillStyle = '#8a7c6c';
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 4200; i++) {
      const shade = rand();
      ctx.fillStyle = shade > 0.5
        ? `rgba(168, 154, 134, ${0.1 + rand() * 0.25})`
        : `rgba(74, 64, 54, ${0.1 + rand() * 0.25})`;
      ctx.fillRect(rand() * W, rand() * H, 1 + rand() * 3, 1 + rand() * 3);
    }
    for (let i = 0; i < 34; i++) {   // craters
      const x = rand() * W, y = rand() * H, r = 3 + rand() * 14;
      let g2 = ctx.createRadialGradient(x, y, 0, x, y, r);
      g2.addColorStop(0, 'rgba(52, 45, 38, 0.55)');
      g2.addColorStop(0.8, 'rgba(52, 45, 38, 0.3)');
      g2.addColorStop(1, 'rgba(52, 45, 38, 0)');
      ctx.fillStyle = g2;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(190, 176, 152, 0.5)';    // sunlit rim
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(x, y, r, -2.4, -0.6); ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function cloudTexture(seed) {
  const W = 512, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  let s = seed * 7919 % 4294967296;
  const rand = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
  for (let c = 0; c < 26; c++) {
    let x = rand() * W, y = rand() * H;
    for (let n = 0; n < 26; n++) {
      const r = 4 + rand() * 14;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255, 255, 255, ${0.14 + rand() * 0.2})`);
      g.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = g;
      // the gradient is transparent past r, so its bounding box is all it paints
      const x0 = Math.floor(x - r) - 1, y0 = Math.floor(y - r) - 1;
      ctx.fillRect(x0, y0, Math.ceil(x + r) + 1 - x0, Math.ceil(y + r) + 1 - y0);
      x = (x + (rand() - 0.3) * 26 + W) % W;
      y += (rand() - 0.5) * 12;
    }
  }
  return new THREE.CanvasTexture(cv);
}

function ringTexture() {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 8;
  const ctx = cv.getContext('2d');
  for (let x = 0; x < 256; x++) {
    const band = Math.sin(x * 0.22) * 0.5 + Math.sin(x * 0.045) * 0.5;
    const a = Math.max(0, 0.35 + band * 0.3) * (x < 16 || x > 240 ? 0.3 : 1);
    ctx.fillStyle = `rgba(${200 + band * 30}, ${185 + band * 25}, ${160 + band * 20}, ${a})`;
    ctx.fillRect(x, 0, 1, 8);
  }
  return new THREE.CanvasTexture(cv);
}

// ------------------------------------------------------------ deep sky ----
function makeStars(count, spread, size, color, opacity) {
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // shell distribution so stars stay behind the system
    const r = spread * (0.55 + Math.random() * 0.45);
    const th = Math.random() * Math.PI * 2;
    const ph = Math.acos(2 * Math.random() - 1);
    positions[i * 3] = r * Math.sin(ph) * Math.cos(th);
    positions[i * 3 + 1] = r * Math.cos(ph);
    positions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({
    color, size, transparent: true, opacity,
    depthWrite: false, blending: THREE.AdditiveBlending
  }));
}
const skyGroup = new THREE.Group();
scene.add(skyGroup);
skyGroup.add(makeStars(3200, 420, 0.5, 0xdfe8ff, 0.75));
skyGroup.add(makeStars(1400, 400, 0.75, 0xffe8c8, 0.5));
skyGroup.add(makeStars(1000, 440, 0.9, 0xbcd2ff, 0.45));

// milky-way band: a dense ribbon of faint stars along one tilted great circle
(() => {
  const g = new THREE.Group();
  const count = 5200;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const th = Math.random() * Math.PI * 2;
    const lat = (Math.random() + Math.random() + Math.random() - 1.5) * 0.16; // gaussian-ish
    const r = 380 + Math.random() * 60;
    pos[i * 3] = r * Math.cos(lat) * Math.cos(th);
    pos[i * 3 + 1] = r * Math.sin(lat);
    pos[i * 3 + 2] = r * Math.cos(lat) * Math.sin(th);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.add(new THREE.Points(geo, new THREE.PointsMaterial({
    color: 0xd8dcf0, size: 0.55, transparent: true, opacity: 0.4,
    depthWrite: false, blending: THREE.AdditiveBlending
  })));
  // gauzy glow patches along the band
  for (let i = 0; i < 7; i++) {
    const th = (i / 7) * Math.PI * 2;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(i % 2 ? 0x4a4470 : 0x36405e), transparent: true,
      opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    sp.position.set(Math.cos(th) * 390, (Math.random() - 0.5) * 40, Math.sin(th) * 390);
    sp.scale.setScalar(160 + Math.random() * 80);
    g.add(sp);
  }
  g.rotation.z = 1.05;
  g.rotation.x = 0.2;
  skyGroup.add(g);
})();

// distant galaxies: tilted discs, not billboards, so they read as objects
[
  { core: 'rgba(255, 238, 214, 0.9)', arm: 'rgba(168, 188, 255, ALPHA)', pos: [-260, 120, -290], scale: 130, rot: [1.15, 0.4, 0.3] },
  { core: 'rgba(255, 224, 235, 0.85)', arm: 'rgba(214, 178, 255, ALPHA)', pos: [300, -70, -260], scale: 70, rot: [0.9, -0.5, 0.8] },
  { core: 'rgba(224, 238, 255, 0.8)', arm: 'rgba(160, 214, 255, ALPHA)', pos: [140, 210, -330], scale: 52, rot: [1.4, 0.2, -0.4] }
].forEach(({ core, arm, pos, scale, rot }) => {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: galaxyTexture(core, arm), transparent: true, opacity: 0.85,
      depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending
    })
  );
  mesh.position.set(...pos);
  mesh.scale.setScalar(scale);
  mesh.rotation.set(...rot);
  skyGroup.add(mesh);
});

// ------------------------------------------------------- asteroid belts ----
function makeRockGeometry() {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = 0.72 + Math.random() * 0.55;
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * (0.6 + Math.random() * 0.5), p.getZ(i) * k);
  }
  geo.computeVertexNormals();
  return geo;
}

function makeBelt(inner, outer, count, ySpread, sizeMin, sizeMax) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a8478, roughness: 1, metalness: 0.05 });
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let chunk = 0; chunk < 3; chunk++) {   // three rock shapes for variety
    const n = Math.floor(count / 3);
    const inst = new THREE.InstancedMesh(makeRockGeometry(), mat, n);
    for (let i = 0; i < n; i++) {
      const r = inner + Math.random() * (outer - inner);
      const a = Math.random() * Math.PI * 2;
      const y = (Math.random() + Math.random() - 1) * ySpread;
      e.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      q.setFromEuler(e);
      const s = sizeMin + Math.random() * (sizeMax - sizeMin);
      m.compose(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), q, new THREE.Vector3(s, s, s));
      inst.setMatrixAt(i, m);
    }
    group.add(inst);
  }
  scene.add(group);
  return group;
}
const innerBelt = makeBelt(13.5, 17, 950, 0.4, 0.03, 0.13);
const outerBelt = makeBelt(30, 37, 800, 1.3, 0.05, 0.22);

// --------------------------------------------------- tiny visitor (👽) ----
const ufo = (() => {
  const g = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: 0x9fb0bc, metalness: 0.92, roughness: 0.26 });
  const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), hullMat);
  hull.scale.set(1, 0.22, 1);
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.34, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshPhysicalMaterial({
      color: 0x8adfc8, roughness: 0.12, transparent: true, opacity: 0.6,
      emissive: 0x2a8f6a, emissiveIntensity: 0.7
    }));
  dome.position.y = 0.14;
  g.add(hull, dome);
  const lights = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 8, 6),
      new THREE.MeshStandardMaterial({ color: 0x332200, emissive: 0xffe066, emissiveIntensity: 1.5 }));
    bulb.position.set(Math.cos(a) * 0.82, -0.02, Math.sin(a) * 0.82);
    g.add(bulb);
    lights.push(bulb);
  }
  g.scale.setScalar(0.9);
  scene.add(g);
  return {
    group: g, lights, angle: Math.random() * Math.PI * 2, zip: 0,
    nextZip: 25 + Math.random() * 30,
    // escort duty: 0 = out in deep space, 1 = down among the planets riding
    // shotgun on the selected subagent (see updateVisitor)
    escort: 0, orbitAngle: 0, drift: new THREE.Vector3(), post: new THREE.Vector3()
  };
})();

// ------------------------------------------------------ selection halo ----
// A single halo — a soft additive shell inside a wider bloom — that moves to
// whichever subagent is selected, so the chosen world reads as chosen from any
// angle. One instance, re-parented on selection: nothing to build or free as
// planets come and go.
const HALO_HEX = 0x6fe7dd;   // --glacier, the console's own accent
const selectionHalo = (() => {
  const group = new THREE.Group();
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(1, 32, 22),
    new THREE.MeshBasicMaterial({
      color: HALO_HEX, transparent: true, opacity: 0, side: THREE.BackSide,
      blending: THREE.AdditiveBlending, depthWrite: false
    })
  );
  const bloom = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture(HALO_HEX, 0.3), transparent: true, opacity: 0,
    depthWrite: false, blending: THREE.AdditiveBlending
  }));
  group.add(shell, bloom);
  group.visible = false;
  scene.add(group);
  return { group, shell, bloom, host: null, level: 0, r: 0.5 };
})();

// ------------------------------------------------------------ the sun ----
const SUN_R = 1.8;

const SNOISE = /* glsl */`
vec3 mod289(vec3 x){return x - floor(x * (1.0/289.0)) * 289.0;}
vec4 mod289(vec4 x){return x - floor(x * (1.0/289.0)) * 289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}
float snoise(vec3 v){
  const vec2 Cc = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, Cc.yyy));
  vec3 x0 = v - i + dot(i, Cc.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + Cc.xxx;
  vec3 x2 = x0 - i2 + Cc.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0;
  vec4 s1 = floor(b1)*2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}`;

const sunUniforms = {
  uTime: { value: 0 },
  uActivity: { value: 0 }
};

function makeSun() {
  const group = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    uniforms: sunUniforms,
    vertexShader: /* glsl */`
      varying vec3 vPos;
      varying vec3 vNormal;
      void main() {
        vPos = position;
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: SNOISE + /* glsl */`
      uniform float uTime;
      uniform float uActivity;
      varying vec3 vPos;
      varying vec3 vNormal;
      float fbm(vec3 p) {
        float v = 0.0, amp = 0.55;
        for (int i = 0; i < 5; i++) {
          v += amp * snoise(p);
          p *= 2.05;
          amp *= 0.52;
        }
        return v;
      }
      void main() {
        vec3 p = normalize(vPos);
        // granulation + slowly boiling cells
        float n = fbm(p * 3.0 + vec3(uTime * 0.045, uTime * 0.03, 0.0));
        float n2 = fbm(p * 8.5 - vec3(0.0, uTime * 0.07, uTime * 0.02));
        float v = 0.6 + 0.42 * n + 0.28 * n2 + uActivity * 0.35;
        vec3 col = mix(vec3(0.32, 0.04, 0.0), vec3(1.0, 0.32, 0.04), smoothstep(0.15, 0.72, v));
        col = mix(col, vec3(1.0, 0.82, 0.4), smoothstep(0.68, 1.02, v));
        col = mix(col, vec3(1.0, 0.98, 0.88), smoothstep(0.98, 1.3, v));
        // limb darkening
        float limb = clamp(dot(vNormal, vec3(0.0, 0.0, 1.0)), 0.0, 1.0);
        col *= 0.5 + 0.5 * pow(limb, 0.6);
        gl_FragColor = vec4(col * (1.7 + uActivity * 0.8), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const core = new THREE.Mesh(new THREE.SphereGeometry(SUN_R, 64, 48), mat);
  group.add(core);

  // layered corona
  const coronas = [];
  [[0xffdd88, 6.2, 0.6], [0xff8833, 10.5, 0.34], [0xff5522, 17, 0.18]].forEach(([hex, s, o]) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(hex), transparent: true, opacity: o,
      depthWrite: false, blending: THREE.AdditiveBlending
    }));
    sp.scale.setScalar(s);
    group.add(sp);
    coronas.push(sp);
  });

  const light = new THREE.PointLight(0xffe0b0, 260, 0, 2);
  group.add(light);

  const label = labelSprite('coordinator', '#ffb454');
  label.position.y = 3.1;
  group.add(label);

  return { group, core, coronas, light, label };
}

// --------------------------------------------------------------- labels ----
function labelSprite(text, colorCss, subtext) {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = subtext ? 150 : 96;
  const ctx = cv.getContext('2d');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = colorCss;
  ctx.shadowBlur = 18;
  ctx.fillStyle = colorCss;
  ctx.font = '500 44px "IBM Plex Mono", monospace';
  ctx.fillText(text.slice(0, 20), 256, subtext ? 44 : 48);
  if (subtext) {
    // the agent's task, dimmer and smaller under its name
    ctx.font = '400 26px "IBM Plex Mono", monospace';
    ctx.globalAlpha = 0.75;
    ctx.fillText(subtext.length > 30 ? subtext.slice(0, 29) + '…' : subtext, 256, 108);
  }
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false
  }));
  // y scale tracks canvas height so glyphs keep their aspect ratio
  sp.scale.set(3.4, subtext ? 1.0 : 0.64, 1);
  return sp;
}

const sun = makeSun();
scene.add(sun.group);

// --------------------------------------------------------- shooting star ----
// When a Claude session is waiting on the user (permission request, or the
// turn ended), a shooting star streaks in from the right edge of the screen
// and detonates on that session's button in the rail, then selects it.
// Drawn on a 2D overlay canvas so it can land exactly on a DOM element.
const fxCanvas = document.getElementById('fx');
const fx = fxCanvas.getContext('2d');
function sizeFx() {
  const dpr = Math.min(devicePixelRatio, 2);
  fxCanvas.width = innerWidth * dpr;
  fxCanvas.height = innerHeight * dpr;
  fx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
sizeFx();
addEventListener('resize', sizeFx);
// An empty full-window canvas still costs a compositing pass every frame the
// scene draws, so it's only in the page while a star is in flight.
fxCanvas.style.display = 'none';

const activeStars = [];
let fxRunning = false;

function sessionButtonCenter(sid) {
  const btn = sessionListEl.querySelector(`[data-sid="${CSS.escape(sid)}"]`);
  if (!btn) return { x: 150, y: 220 };   // rail area fallback
  const r = btn.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function bezier2(p0, p1, p2, t) {
  const o = 1 - t;
  return {
    x: o * o * p0.x + 2 * o * t * p1.x + t * t * p2.x,
    y: o * o * p0.y + 2 * o * t * p1.y + t * t * p2.y
  };
}

function shootingStar(sid) {
  if (activeStars.some(s => s.sid === sid)) return;   // one per session at a time
  const target = sessionButtonCenter(sid);
  const start = { x: innerWidth + 80, y: innerHeight * (0.1 + Math.random() * 0.3) };
  const ctrl = {   // arc gently above the straight line for a comet-like path
    x: start.x * 0.45 + target.x * 0.55,
    y: Math.min(start.y, target.y) - innerHeight * (0.06 + Math.random() * 0.12)
  };
  activeStars.push({
    sid, start, ctrl, target,
    t: 0, travel: REDUCED ? 0.4 : 1.0,   // seconds edge-to-button
    boom: 0, boomLife: 0.65, sparks: null,
    done: false, last: performance.now()
  });
  if (!fxRunning) {
    fxRunning = true;
    fxCanvas.style.display = '';
    requestAnimationFrame(fxFrame);
  }
}

function drawStarHead(x, y, r) {
  const g = fx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  g.addColorStop(0.3, 'rgba(255, 214, 140, 0.7)');
  g.addColorStop(1, 'rgba(255, 180, 84, 0)');
  fx.fillStyle = g;
  fx.beginPath();
  fx.arc(x, y, r, 0, Math.PI * 2);
  fx.fill();
}

function fxFrame(now) {
  fx.clearRect(0, 0, innerWidth, innerHeight);
  fx.globalCompositeOperation = 'lighter';
  let alive = false;

  for (const s of activeStars) {
    const dt = Math.min((now - s.last) / 1000, 0.05);
    s.last = now;

    if (s.t < 1) {                                    // ---- travel phase ----
      alive = true;
      s.t = Math.min(1, s.t + dt / s.travel);
      const ease = s.t * (2 - s.t);                   // fast in, gentle arrival
      const head = bezier2(s.start, s.ctrl, s.target, ease);
      // tapering trail sampled backwards along the curve
      for (let i = 1; i <= 16; i++) {
        const tt = Math.max(0, ease - i * 0.014);
        const p = bezier2(s.start, s.ctrl, s.target, tt);
        const k = 1 - i / 16;
        fx.fillStyle = `rgba(255, ${200 - i * 5}, ${120 - i * 4}, ${0.35 * k})`;
        fx.beginPath();
        fx.arc(p.x, p.y, 1 + 5 * k, 0, Math.PI * 2);
        fx.fill();
      }
      drawStarHead(head.x, head.y, 14);

      if (s.t >= 1) {                                 // arrival: detonate + select
        s.sparks = Array.from({ length: 26 }, () => {
          const a = Math.random() * Math.PI * 2;
          const sp = 40 + Math.random() * 130;
          return { x: s.target.x, y: s.target.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp };
        });
        selectSession(s.sid);
      }
    } else if (s.boom < s.boomLife) {                 // ---- explosion phase ----
      alive = true;
      s.boom += dt;
      const ph = s.boom / s.boomLife;
      // the frame that carries boom past boomLife would otherwise hand
      // drawStarHead a negative radius, which throws and kills the fx loop
      const fade = Math.max(0, 1 - ph);
      // expanding flash ring
      fx.strokeStyle = `rgba(255, 220, 150, ${0.6 * fade})`;
      fx.lineWidth = 2 * fade;
      fx.beginPath();
      fx.arc(s.target.x, s.target.y, 6 + ph * 34, 0, Math.PI * 2);
      fx.stroke();
      drawStarHead(s.target.x, s.target.y, 18 * fade);
      for (const sp of s.sparks) {
        sp.x += sp.vx * dt; sp.y += sp.vy * dt;
        sp.vx *= 0.96; sp.vy = sp.vy * 0.96 + 26 * dt;   // drag + slight gravity
        fx.fillStyle = `rgba(255, ${180 + Math.random() * 60}, 120, ${0.8 * fade})`;
        fx.fillRect(sp.x - 1, sp.y - 1, 2, 2);
      }
    } else {
      s.done = true;
    }
  }

  fx.globalCompositeOperation = 'source-over';
  for (let i = activeStars.length - 1; i >= 0; i--) {
    if (activeStars[i].done) activeStars.splice(i, 1);
  }
  if (alive) requestAnimationFrame(fxFrame);
  else {
    fxRunning = false;
    fx.clearRect(0, 0, innerWidth, innerHeight);
    fxCanvas.style.display = 'none';
  }
}

// ------------------------------------------------------------- planets ----
const PLANET_TYPES = ['terran', 'gas', 'rocky', 'ice'];
const ringTex = ringTexture();
let textureSeed = 7;

// A subagent's body: a planet around the sun, or a moon around its parent.
// planetIdx is the orbit slot within its session's system.
function makePlanetBody(name, parentPlanet, planetIdx, task) {
  const isMoon = !!parentPlanet;
  const idx = isMoon ? parentPlanet.moons++ : planetIdx;
  const seed = textureSeed++;
  const type = PLANET_TYPES[(seed * 13 + idx) % PLANET_TYPES.length];

  const orbitR = isMoon
    ? parentPlanet.bodyR + 0.85 + idx * 0.5
    : 4.6 + idx * 2.1 + (idx % 2) * 0.4;
  const bodyR = isMoon ? 0.16 + Math.random() * 0.05 : 0.42 + (idx % 3) * 0.11;
  // Kepler-ish: outer bodies crawl, inner ones hustle
  const speed = (isMoon ? 0.55 : 0.13) / Math.pow(orbitR / (isMoon ? 1.2 : 4.6), 1.5);

  const inclGroup = new THREE.Group();
  inclGroup.rotation.x = (Math.random() - 0.5) * (isMoon ? 0.5 : 0.16);
  inclGroup.rotation.z = (Math.random() - 0.5) * (isMoon ? 0.5 : 0.1);
  const spinGroup = new THREE.Group();
  spinGroup.rotation.y = Math.random() * Math.PI * 2;
  const anchor = new THREE.Group();
  anchor.position.x = orbitR;
  spinGroup.add(anchor);
  inclGroup.add(spinGroup);

  const tex = planetTexture(type, seed);
  const mat = new THREE.MeshStandardMaterial({
    map: tex, bumpMap: tex, bumpScale: type === 'gas' ? 0 : 0.02,
    roughness: 0.92, metalness: 0.02
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(bodyR, 40, 28), mat);
  mesh.rotation.z = (Math.random() - 0.5) * 0.4;   // axial tilt
  anchor.add(mesh);

  // atmosphere shell (fresnel-ish rim)
  const atmoColor = { terran: 0x6fb0ff, gas: 0xffc890, rocky: 0xc8b49a, ice: 0xb0e0ff }[type];
  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(bodyR * 1.07, 32, 22),
    new THREE.MeshBasicMaterial({
      color: atmoColor, transparent: true, opacity: 0.14,
      side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false
    })
  );
  anchor.add(atmo);

  let clouds = null;
  if (type === 'terran') {
    clouds = new THREE.Mesh(
      new THREE.SphereGeometry(bodyR * 1.025, 40, 28),
      new THREE.MeshStandardMaterial({
        map: cloudTexture(seed), transparent: true, opacity: 0.85,
        roughness: 1, depthWrite: false
      })
    );
    anchor.add(clouds);
  }

  let rings = null;
  if (type === 'gas' && !isMoon && seed % 3 === 0) {
    const inner = bodyR * 1.5, outer = bodyR * 2.6;
    const geo = new THREE.RingGeometry(inner, outer, 96);
    // remap UVs radially so the stripe texture reads as rings
    const p = geo.attributes.position, uv = geo.attributes.uv;
    const v3 = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v3.fromBufferAttribute(p, i);
      uv.setXY(i, (v3.length() - inner) / (outer - inner), 0.5);
    }
    rings = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: ringTex, transparent: true, side: THREE.DoubleSide, depthWrite: false
    }));
    rings.rotation.x = Math.PI / 2 + mesh.rotation.z;
    anchor.add(rings);
  }

  const label = labelSprite(name, '#9fb8d8', task);
  label.position.y = bodyR + 0.55;
  anchor.add(label);

  // faint orbit trail
  const trailPts = [];
  for (let i = 0; i <= 128; i++) {
    const a = (i / 128) * Math.PI * 2;
    trailPts.push(new THREE.Vector3(Math.cos(a) * orbitR, 0, Math.sin(a) * orbitR));
  }
  const trail = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(trailPts),
    new THREE.LineBasicMaterial({
      color: 0x8899bb, transparent: true, opacity: isMoon ? 0.05 : 0.08, depthWrite: false
    })
  );
  inclGroup.add(trail);

  (isMoon ? parentPlanet.anchor : scene).add(inclGroup);
  anchor.scale.setScalar(0.01);   // grows in

  return {
    inclGroup, spinGroup, anchor, mesh, mat, atmo, clouds, rings, label, trail,
    orbitR, bodyR, speed, type, isMoon, moons: 0,
    spinRate: 0.25 + Math.random() * 0.3
  };
}

// ------------------------------------------------------- plasma streams ----
// Solar wind carrying dialogue: sun → planet, or planet → moon.
const STREAM_PARTICLES = 26;
function makeStream() {
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(64 * 3), 3));
  const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({
    color: C.plasma, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending
  }));
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(STREAM_PARTICLES * 3), 3));
  const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({
    color: C.plasma, size: 0.1, transparent: true, opacity: 0.5,
    depthWrite: false, blending: THREE.AdditiveBlending
  }));
  scene.add(line, particles);
  const offsets = Array.from({ length: STREAM_PARTICLES }, (_, i) => i / STREAM_PARTICLES);
  return { line, particles, offsets, speed: 0.06, burst: 0 };
}

// One curve and one point, shared by every stream: this runs per subagent per
// frame, so it allocates nothing.
const _curve = new THREE.QuadraticBezierCurve3(
  new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());
const _pt = new THREE.Vector3();

function updateStream(s, from, to, dt) {
  const curve = _curve;
  curve.v0.copy(from);
  curve.v2.copy(to);
  curve.v1.copy(from).add(to).multiplyScalar(0.5);
  curve.v1.y += 0.25 + from.distanceTo(to) * 0.02;

  const lp = s.line.geometry.attributes.position;
  for (let i = 0; i < 64; i++) {
    const p = curve.getPoint(i / 63, _pt);
    lp.setXYZ(i, p.x, p.y, p.z);
  }
  lp.needsUpdate = true;

  s.burst = Math.max(0, s.burst - dt * 1.4);
  const speed = s.speed + s.burst * 0.5;
  const pp = s.particles.geometry.attributes.position;
  for (let i = 0; i < STREAM_PARTICLES; i++) {
    s.offsets[i] = (s.offsets[i] + speed * dt) % 1;
    const p = curve.getPoint(s.offsets[i], _pt);
    pp.setXYZ(i, p.x, p.y, p.z);
  }
  pp.needsUpdate = true;

  s.particles.material.opacity = 0.22 + s.burst * 0.6;
  s.line.material.opacity = 0.06 + s.burst * 0.28;
  s.particles.material.size = 0.09 + s.burst * 0.12;
}

// ------------------------------------------------------------- sessions ----
// One solar system per Claude Code session; the rail picks which one is shown.
const sessions = new Map(); // sid -> { id, cwd, pulse, planetCount }
let selectedSession = null;
const sessionListEl = document.getElementById('session-list');
const DEMO_SID = 'demo';

function sessionLabel(s) {
  if (s.id === DEMO_SID) return 'demo flight';
  const base = s.cwd ? s.cwd.split('/').filter(Boolean).pop() : 'session';
  return `${base} · ${String(s.id).slice(-4)}`;
}

function ensureSession(sid, cwd) {
  let s = sessions.get(sid);
  if (!s) {
    s = { id: sid, cwd: cwd || '', pulse: 0, planetCount: 0, tel: null, activity: [] };
    sessions.set(sid, s);
    if (!selectedSession) selectSession(sid);
    else renderSessions();
  }
  if (cwd && !s.cwd) { s.cwd = cwd; renderSessions(); }
  return s;
}

// Activity trace behind a sparkline. Kept by sessions and by each agent, so
// both scopes of the console can draw their own two minutes of history.
function bumpActivity(holder) {
  const now = Date.now();
  holder.activity.push(now);
  if (holder.activity.length > 500) {
    holder.activity = holder.activity.filter(ts => now - ts < 130000);
  }
}

function selectSession(sid) {
  // Only a genuine change of system resets the agent scope. Re-selecting the
  // session you're already on — which is what a shooting star does when a turn
  // ends — must not yank the console (and the visitor) off the subagent you
  // were watching.
  if (sid !== selectedSession) selectedAgent = 'all';
  selectedSession = sid;
  applySessionVisibility();
  wakeScene();
  const s = sessions.get(sid);
  document.getElementById('session-meta').textContent = s && s.cwd ? s.cwd : '';
  renderSessions();
  renderChips();
  renderFeed();
  renderConsole();
}

function applySessionVisibility() {
  for (const a of agents.values()) {
    const vis = a.sessionId === selectedSession;
    a.planet.inclGroup.visible = vis;
    a.stream.line.visible = vis;
    a.stream.particles.visible = vis;
  }
  fitZoomToSystem();
}

// A crowded system's outer orbits can lie past the default zoom-out, so the
// camera may back off far enough to frame the outermost world. The far plane
// follows, so the deep sky stays drawn from there.
const BASE_MAX_DISTANCE = controls.maxDistance;
const SKY_DEPTH = camera.far - BASE_MAX_DISTANCE;
function fitZoomToSystem() {
  let outer = 0;
  for (const a of agents.values()) {
    if (a.sessionId === selectedSession && !a.planet.isMoon) outer = Math.max(outer, a.planet.orbitR);
  }
  const reach = Math.max(BASE_MAX_DISTANCE, outer * 2.2);
  if (reach === controls.maxDistance) return;
  controls.maxDistance = reach;
  camera.far = reach + SKY_DEPTH;
  camera.updateProjectionMatrix();
}

function renderSessions() {
  sessionListEl.innerHTML = '';
  if (!sessions.size) {
    const d = document.createElement('div');
    d.className = 'sessions-empty';
    d.textContent = 'no sessions yet — start a Claude Code session or run the demo';
    sessionListEl.appendChild(d);
    return;
  }
  for (const s of sessions.values()) {
    const b = document.createElement('button');
    b.className = 'session-btn'
      + (s.id === selectedSession ? ' selected' : '');
    b.dataset.sid = s.id;   // shooting-star target lookup
    b.textContent = sessionLabel(s);
    b.title = s.cwd || s.id;
    b.onclick = () => selectSession(s.id);
    sessionListEl.appendChild(b);
  }
}

// -------------------------------------------------------- agent registry ----
const agents = new Map(); // "sid:agentId" -> { planet, stream, parentId, sessionId, ... }
const feedEl = document.getElementById('feed');
const feedEmpty = document.getElementById('feed-empty');
const chipsEl = document.getElementById('agent-chips');
let selectedAgent = 'all';   // 'all' | 'coordinator' | agent key
let messageLog = []; // { sid, agentId, html }

const agentKey = (sid, id) => `${sid}:${id}`;

function shortName(id, type) {
  if (type) return type;
  return 'agent ' + String(id).slice(-4);
}

// Meta (type/title) can arrive after the planet exists — the .meta.json
// sidecar lands a beat behind the transcript. Redraw what's stale.
function setAgentMeta(sid, id, type, label) {
  const a = agents.get(agentKey(sid, id));
  if (!a) return;
  const labelChanged = label && label !== a.label;
  if (label) a.label = label;
  const name = shortName(id, type || null);
  const nameChanged = type && name !== a.name;
  if (nameChanged) a.name = name;
  if (nameChanged || labelChanged) {
    const old = a.planet.label;
    const sp = labelSprite(a.name, '#9fb8d8', a.label);
    sp.position.copy(old.position);
    old.parent.add(sp);
    old.parent.remove(old);
    old.material.map.dispose();
    old.material.dispose();
    a.planet.label = sp;
  }
  renderChips();
}

function spawnAgent(sid, id, type, parentId, label) {
  const key = agentKey(sid, id);
  if (agents.has(key)) {
    setAgentMeta(sid, id, type, label);   // snapshot/hook may bring fresher meta
    return agents.get(key);
  }
  const sess = ensureSession(sid);
  const name = shortName(id, type);
  const parent = parentId && parentId !== 'coordinator' ? agents.get(agentKey(sid, parentId)) : null;

  const planet = makePlanetBody(name, parent ? parent.planet : null,
    parent ? 0 : sess.planetCount++, label || null);
  const stream = makeStream();

  const agent = {
    id: key, name, label: label || null, sessionId: sid, planet, stream,
    parentId: parent ? agentKey(sid, parentId) : 'coordinator',
    active: true, pulse: 0, fade: 1,
    // its own instruments, mirroring a session's: telemetry from the server
    // and a locally-kept activity trace for the sparkline
    tel: null, activity: [], spawnedAt: Date.now()
  };
  agents.set(key, agent);
  const vis = sid === selectedSession;
  planet.inclGroup.visible = vis;
  stream.line.visible = vis;
  stream.particles.visible = vis;
  if (vis) fitZoomToSystem();
  renderChips();
  return agent;
}

function retireAgent(sid, id) {
  const a = agents.get(agentKey(sid, id));
  if (!a) return;
  a.active = false; // the world goes cold and grey; it keeps orbiting
  renderChips();
}

// Pull an agent's world and plasma stream out of the scene and free the GPU
// resources they own. The ring texture is shared across planets — leave it.
function destroyAgentVisuals(a) {
  const p = a.planet;
  if (p.inclGroup.parent) p.inclGroup.parent.remove(p.inclGroup);
  p.mesh.geometry.dispose();
  if (p.mat.map) p.mat.map.dispose();   // bumpMap is the same texture
  p.mat.dispose();
  p.atmo.geometry.dispose(); p.atmo.material.dispose();
  if (p.clouds) {
    p.clouds.geometry.dispose();
    p.clouds.material.map.dispose();
    p.clouds.material.dispose();
  }
  if (p.rings) { p.rings.geometry.dispose(); p.rings.material.dispose(); }
  p.label.material.map.dispose(); p.label.material.dispose();
  p.trail.geometry.dispose(); p.trail.material.dispose();
  scene.remove(a.stream.line, a.stream.particles);
  a.stream.line.geometry.dispose(); a.stream.line.material.dispose();
  a.stream.particles.geometry.dispose(); a.stream.particles.material.dispose();
}

// A session is over: its whole solar system, rail button, and feed history go.
function removeSession(sid) {
  if (!sessions.delete(sid)) return;
  for (const [key, a] of agents) {
    if (a.sessionId === sid) {
      destroyAgentVisuals(a);
      agents.delete(key);
    }
  }
  messageLog = messageLog.filter(m => m.sid !== sid);
  // a star mid-flight toward this session's button has nowhere left to land
  for (let i = activeStars.length - 1; i >= 0; i--) {
    if (activeStars[i].sid === sid) activeStars.splice(i, 1);
  }
  if (selectedSession === sid) {
    const remaining = [...sessions.keys()];
    if (remaining.length) {
      selectSession(remaining[remaining.length - 1]);   // newest remaining
    } else {
      selectedSession = null;
      selectedAgent = 'all';
      document.getElementById('session-meta').textContent = '';
      renderSessions(); renderChips(); renderFeed(); renderConsole();
    }
  } else {
    renderSessions(); renderChips();
  }
}

function excite(a, strength = 1) {
  a.pulse = Math.max(a.pulse, strength);
  a.stream.burst = Math.max(a.stream.burst, strength);
  bumpActivity(a);
}

// The one way selection changes: 'all' | 'coordinator' | agent key. The feed
// filters to it, the console scopes its instruments to it, and the render loop
// picks up the glow + the visitor's escort from selectedAgentBody().
function selectAgent(id) {
  selectedAgent = id;
  wakeScene();
  renderChips();
  renderFeed();
  renderConsole();
}

// The selected subagent, or null when the scope is the session/coordinator (or
// the agent has since been destroyed). Frame-driven, so nothing goes stale.
function selectedAgentBody() {
  const a = agents.get(selectedAgent);
  return a && a.sessionId === selectedSession ? a : null;
}

// ------------------------------------------------------- ship console ----
// Telemetry instrument panels for the selected session, upper-left rail.
const consoleEl = document.getElementById('console');

function fmtTok(n) {
  if (n == null) return '—';
  if (n < 1000) return String(n);
  if (n < 1e6) return (n / 1e3).toFixed(n < 1e4 ? 1 : 0) + 'k';
  return (n / 1e6).toFixed(2) + 'M';
}

function fmtDur(ms) {
  if (ms == null) return '';
  if (ms < 1000) return ms + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
  return Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's';
}

function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  // clock form stops being readable (and stops fitting) past a few days
  if (h >= 48) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    : `${m}:${String(ss).padStart(2, '0')}`;
}

function shortModel(m) {
  return m ? m.replace(/^claude-/, '').replace(/-\d{8}$/, '') : '—';
}

// --- shared instruments, drawn the same whichever scope owns them ---

// activity sparkline: 24 buckets × 5s = last two minutes
function sparkline(activity) {
  const now = Date.now();
  const buckets = new Array(24).fill(0);
  for (const ts of activity) {
    const age = now - ts;
    if (age >= 0 && age < 120000) buckets[23 - Math.floor(age / 5000)]++;
  }
  const maxB = Math.max(1, ...buckets);
  return buckets.map(b =>
    `<span class="${b ? 'on' : ''}" style="height:${Math.max(8, (b / maxB) * 100)}%"></span>`).join('');
}

// Context-window pressure as a fuel gauge, plus the token counters under it.
// The gauge tracks the latest reading; the peak is called out beside it, since
// that high-water mark is what a subagent's real window demand was.
//
// Pressure is what's in the window NOW, so the warning colour reads the current
// level. The lifetime peak can't set it: one compaction discards the context it
// measured, and a gauge that stays red afterwards is reporting a window that no
// longer exists. The peak MARK on the bar is the peak since the last compaction
// — how close this generation of the context actually came to the ceiling.
function ctxPanel(title, tel) {
  const ctx = tel ? tel.context : 0;
  const peak = tel ? Math.max(tel.contextPeak || 0, ctx) : 0;
  const peakSince = tel ? Math.max(tel.contextPeakSince || 0, ctx) : 0;
  // The server resolves the window from config and from readings too wide for a
  // standard one; the 210k fallback is for a tel that predates that (demo mode,
  // an older snapshot) — below it, the window is genuinely unknowable from here.
  const win = (tel && tel.window) || (peak > 210000 ? 1000000 : 200000);
  const assumed = !tel || !tel.windowSource || tel.windowSource === 'default';
  const pct = Math.min(100, (ctx / win) * 100);
  const peakPct = Math.min(100, (peakSince / win) * 100);
  const zone = pct > 80 ? 'red' : pct > 55 ? 'amber' : '';
  const peakNote = peak > ctx ? ` <span class="dim">· peak ${fmtTok(peak)}</span>` : '';
  // A compacted session's peak belongs to context that has already been thrown
  // away, so say so — and the dropped total is the more honest measure of how
  // much this session has churned through.
  const compactNote = tel && tel.compactions
    ? `<div class="tel-sub">COMPACTED ×${tel.compactions} · ${fmtTok(tel.droppedTokens)} dropped</div>`
    : '';
  return `
  <div class="panel">
    <div class="panel-title">${esc(title)}</div>
    <div class="gauge-bar ${zone}">
      <div class="gauge-fill" style="width:${pct}%"></div>
      <div class="gauge-peak" style="left:${peakPct}%"></div>
    </div>
    <div class="gauge-read">${fmtTok(ctx)} <span class="dim">/ ${fmtTok(win)}${assumed
      ? '<span class="assumed" title="window size not configured — assumed">?</span>' : ''
      } · ${pct.toFixed(0)}%</span>${peakNote}</div>
    ${compactNote}
    <div class="tel-grid">
      <span class="k">IN</span><span class="v">${tel ? fmtTok(tel.input) : '—'}</span>
      <span class="k">OUT</span><span class="v amber">${tel ? fmtTok(tel.output) : '—'}</span>
      <span class="k">CACHE→</span><span class="v">${tel ? fmtTok(tel.cacheRead) : '—'}</span>
      <span class="k">CACHE+</span><span class="v">${tel ? fmtTok(tel.cacheWrite) : '—'}</span>
    </div>
  </div>`;
}

// Context over time. The shape is the point: a curve that ramps hard and
// plateaus near the window says that agent's slice of work was too wide, while
// a low flat line says the boundary could have held more.
// `series` is [{ points: [[unixSeconds, tokens], …], faint }], first one leads.
function historyPanel(title, series) {
  const real = series.filter(s => s.points && s.points.length > 1);
  if (!real.length) {
    return `
  <div class="panel">
    <div class="panel-title">${esc(title)}</div>
    <div class="tel-sub">no samples yet</div>
  </div>`;
  }
  let t0 = Infinity, t1 = -Infinity, yMax = 0;
  for (const s of real) {
    for (const [t, c] of s.points) {
      if (t < t0) t0 = t;
      if (t > t1) t1 = t;
      if (c > yMax) yMax = c;
    }
  }
  const span = Math.max(1, t1 - t0);
  const X = t => (((t - t0) / span) * 100).toFixed(2);
  const Y = c => (98 - (c / (yMax || 1)) * 94).toFixed(2);
  const d = pts => pts.map(([t, c], i) => `${i ? 'L' : 'M'}${X(t)},${Y(c)}`).join(' ');

  const paths = real.map(s =>
    `<path d="${d(s.points)}" class="ctx-line${s.faint ? ' faint' : ''}"
       vector-effect="non-scaling-stroke" />`).join('');
  // Only the scope's own curve gets filled. If it has no samples yet (a session
  // whose coordinator hasn't spoken since we found it), the comparison curves
  // are drawn but nothing is dressed up as the one you're reading.
  const lead = real.find(s => !s.faint);
  const area = lead
    ? `<path d="${d(lead.points)} L${X(lead.points[lead.points.length - 1][0])},98 L${X(lead.points[0][0])},98 Z"
        class="ctx-area" />`
    : '';

  return `
  <div class="panel">
    <div class="panel-title">${esc(title)}</div>
    <svg class="ctx-graph" viewBox="0 0 100 100" preserveAspectRatio="none"
         role="img" aria-label="context over time">
      ${area}${paths}
    </svg>
    <div class="graph-axis">
      <span class="k">${fmtTok(yMax)} max</span>
      <span class="k">${fmtUptime(span * 1000)} span</span>
    </div>
  </div>`;
}

function topToolsLine(tel) {
  const top = tel
    ? Object.entries(tel.toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([k, v]) => `${k}×${v}`).join(' · ')
    : '';
  return top ? `<div class="tel-sub">${esc(top)}</div>` : '';
}

function lastToolLine(tel) {
  if (!tel || !tel.lastTool) return '';
  const dur = tel.lastToolMs != null ? ' · ' + fmtDur(tel.lastToolMs) : '';
  return `<div class="tel-sub">LAST ${esc(tel.lastTool)}${dur}</div>`;
}

function renderConsole() {
  const s = sessions.get(selectedSession);
  if (!s) { consoleEl.innerHTML = ''; return; }
  const agent = selectedAgentBody();
  consoleEl.innerHTML = agent ? agentPanels(agent, s) : sessionPanels(s);
}

// Scope: the whole session (the 'all' and 'coordinator' chips, i.e. the sun).
function sessionPanels(s) {
  const tel = s.tel;
  const fleet = [...agents.values()].filter(a => a.sessionId === selectedSession);
  const live = fleet.filter(a => a.active).length;

  // the coordinator's curve leads; every subagent's rides behind it faintly, so
  // one glance compares how much window each slice of work demanded
  const curves = [{ points: tel && tel.history }]
    .concat(fleet.map(a => ({ points: a.tel && a.tel.history, faint: true })));

  return ctxPanel('CTX RESERVE', tel)
    + historyPanel('CTX HISTORY · SESSION', curves) + `
  <div class="panel">
    <div class="panel-title">SYSTEMS</div>
    <div class="tel-rows">
      <div><span class="k">MODEL</span><span class="v">${esc(shortModel(tel && tel.model))}</span></div>
      <div><span class="k">EFFORT</span><span class="v">${esc((tel && tel.effort) || '—')}</span></div>
      <div><span class="k">PERMS</span><span class="v">${esc((tel && tel.permissionMode) || '—')}</span></div>
      <div><span class="k">BRANCH</span><span class="v">${esc((tel && tel.gitBranch) || '—')}</span></div>
      <div><span class="k">CC VER</span><span class="v">${esc((tel && tel.version) || '—')}</span></div>
    </div>
  </div>
  <div class="panel">
    <div class="panel-title">OPS</div>
    <div class="tel-grid">
      <span class="k">TURNS</span><span class="v">${tel ? tel.turns : '—'}</span>
      <span class="k">MSGS</span><span class="v">${tel ? tel.msgs : '—'}</span>
      <span class="k">THINK</span><span class="v violet">${tel ? tel.thinking : '—'}</span>
      <span class="k">TOOLS</span><span class="v">${tel ? tel.toolCalls : '—'}</span>
      <span class="k">FLEET</span><span class="v">${live}/${fleet.length}</span>
      <span class="k">UP</span><span class="v">${tel ? fmtUptime(Date.now() - tel.startedAt) : '—'}</span>
    </div>
    ${topToolsLine(tel)}
    ${lastToolLine(tel)}
    <div class="spark" title="activity · last 2 min">${sparkline(s.activity)}</div>
  </div>`;
}

// Scope: one subagent. Its own context, tokens, and ops — with the handful of
// facts that are session-wide (perms, branch, CC version) left to the session
// panel, since a subagent doesn't have its own.
function agentPanels(a, s) {
  const tel = a.tel;
  const moons = [...agents.values()].filter(x => x.parentId === a.id);
  const parent = a.parentId === 'coordinator' ? 'coordinator' : agentLabel(a.parentId);
  // A live agent's clock runs; a returned one's stopped when its last message
  // landed, so read the end off its final context sample instead of now.
  const startedAt = tel ? tel.startedAt : a.spawnedAt;
  const hist = tel && tel.history;
  const lastAt = hist && hist.length ? hist[hist.length - 1][0] * 1000 : null;
  const life = a.active || !lastAt
    ? Date.now() - startedAt
    : Math.max(0, lastAt - startedAt);

  return ctxPanel('CTX RESERVE · SUBAGENT', tel)
    + historyPanel('CTX HISTORY · SUBAGENT', [{ points: tel && tel.history }]) + `
  <div class="panel selected-scope">
    <div class="panel-title">SUBAGENT</div>
    <div class="tel-rows">
      <div><span class="k">TYPE</span><span class="v">${esc(a.name)}</span></div>
      <div><span class="k">TASK</span><span class="v" title="${esc(a.label || '')}">${esc(a.label || '—')}</span></div>
      <div><span class="k">STATUS</span><span class="v ${a.active ? '' : 'cold'}">${a.active ? 'live' : 'returned'}</span></div>
      <div><span class="k">PARENT</span><span class="v">${esc(parent)}</span></div>
      <div><span class="k">MODEL</span><span class="v">${esc(shortModel(tel && tel.model))}</span></div>
      <div><span class="k">WORLD</span><span class="v">${esc(a.planet.type)}${a.planet.isMoon ? ' · moon' : ''}</span></div>
    </div>
  </div>
  <div class="panel">
    <div class="panel-title">OPS · SUBAGENT</div>
    <div class="tel-grid">
      <span class="k">MSGS</span><span class="v">${tel ? tel.msgs : '—'}</span>
      <span class="k">THINK</span><span class="v violet">${tel ? tel.thinking : '—'}</span>
      <span class="k">TOOLS</span><span class="v">${tel ? tel.toolCalls : '—'}</span>
      <span class="k">MOONS</span><span class="v">${moons.length}</span>
      <span class="k">${a.active ? 'LIFE' : 'RAN'}</span><span class="v">${fmtUptime(life)}</span>
      <span class="k">OF SESS</span><span class="v">${sessionShare(tel, s.tel)}</span>
    </div>
    ${topToolsLine(tel)}
    ${lastToolLine(tel)}
    <div class="spark" title="this subagent's activity · last 2 min">${sparkline(a.activity)}</div>
  </div>`;
}

// How much of the session's total token spend this one subagent accounts for —
// the number that says whether a planet is pulling its weight.
function sessionShare(tel, sessTel) {
  if (!tel || !sessTel) return '—';
  const spend = t => t.input + t.output + t.cacheRead + t.cacheWrite;
  const total = spend(sessTel);
  if (!total) return '—';
  return Math.round((spend(tel) / total) * 100) + '%';
}
// keep uptime + sparkline ticking, while there's a window to see them in
setInterval(() => { if (!document.hidden) renderConsole(); }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderConsole(); });

// ------------------------------------------------------ account usage ----
// Primary source: the account's real rate-limit meters, fetched by the server
// from the same OAuth endpoint Claude Code's /usage command uses (msg.official).
// Fallback when that's unavailable: machine-wide token totals from local
// transcripts, measured against the rough budgets below — estimates only.
const usageEl = document.getElementById('usage');
let globalUsage = null;
let officialUsage = null;

const USAGE_BUDGETS = { session: 200e6, daily: 600e6, weekly: 3e9 };

function gaugeRow(label, pct, detail, zoneOverride) {
  const zone = zoneOverride != null ? zoneOverride : (pct > 80 ? 'red' : pct > 55 ? 'amber' : '');
  return `
    <div class="usage-row">
      <div class="usage-head">
        <span class="k">${label}</span>
        <span class="v">${detail}</span>
      </div>
      <div class="gauge-bar ${zone}"><div class="gauge-fill" style="width:${Math.min(100, pct)}%"></div></div>
    </div>`;
}

function fmtReset(iso) {
  const t = Date.parse(iso);
  if (isNaN(t)) return '';
  const d = new Date(t);
  if (t - Date.now() < 864e5) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { weekday: 'short', hour: 'numeric' });
}

function officialLimitLabel(l) {
  if (l.kind === 'session') return '5 HR';
  const model = l.scope && l.scope.model && l.scope.model.display_name;
  if (l.kind === 'weekly_scoped' && model) return `7 DAY · ${esc(String(model).toUpperCase())}`;
  return '7 DAY';
}

// The panel's HTML, or '' when there is nothing to show yet.
function usagePanel(official, local) {
  if (official && official.limits && official.limits.length) {
    const rows = official.limits.map(l => {
      const pct = Math.round(Number(l.percent) || 0);
      const zone = l.severity && l.severity !== 'normal' ? 'red' : null;
      const reset = fmtReset(l.resets_at);
      const detail = `${pct}%${reset ? ` <span class="dim">· resets ${reset}</span>` : ''}`;
      return gaugeRow(officialLimitLabel(l), pct, detail, zone);
    }).join('');
    return `
  <div class="panel">
    <div class="panel-title">USAGE · CLAUDE ACCOUNT</div>
    ${rows}
  </div>`;
  }
  if (!local) return '';
  const est = (label, t, budget) => {
    const total = t.in + t.cache + t.out;
    const pct = Math.min(100, (total / budget) * 100);
    return gaugeRow(label, pct,
      `${fmtTok(total)} <span class="dim">/ ${fmtTok(budget)} · ${pct.toFixed(0)}%</span>`);
  };
  return `
  <div class="panel">
    <div class="panel-title">USAGE · ESTIMATED (LOCAL)</div>
    ${est('5 HR', local.session, USAGE_BUDGETS.session)}
    ${est('24 HR', local.daily, USAGE_BUDGETS.daily)}
    ${est('7 DAY', local.weekly, USAGE_BUDGETS.weekly)}
  </div>`;
}

function renderUsage() {
  if (usageEl) usageEl.innerHTML = usagePanel(officialUsage, globalUsage);
}

// ----------------------------------------------------------------- HUD ----
function renderChips() {
  chipsEl.innerHTML = '';
  const mk = (id, label, cls, title) => {
    const b = document.createElement('button');
    b.className = 'chip ' + cls + (selectedAgent === id ? ' selected' : '');
    b.textContent = label;
    if (title) b.title = title;
    b.onclick = () => selectAgent(id);
    chipsEl.appendChild(b);
  };
  mk('all', 'all', 'coordinator' /* neutral gold-ish accent for "all" */);
  mk('coordinator', 'coordinator', 'coordinator');
  for (const a of agents.values()) {
    if (a.sessionId !== selectedSession) continue;
    // Chips carry the task title Claude gave the subagent when it spawned it;
    // the planet keeps the short agent type as its label.
    const text = a.label ? (a.label.length > 28 ? a.label.slice(0, 27) + '…' : a.label) : a.name;
    mk(a.id, text, a.active ? '' : 'done', a.label && a.label.length > 28 ? a.label : null);
  }
}

function pushFeed(sid, agentId, html) {
  messageLog.push({ sid, agentId, html });
  if (messageLog.length > 1200) messageLog.shift();
  if (sid === selectedSession && (selectedAgent === 'all' || selectedAgent === agentId)) {
    appendFeedNode(html);
  }
}

function appendFeedNode(html) {
  feedEmpty.style.display = 'none';
  const div = document.createElement('div');
  div.innerHTML = html;
  const node = div.firstElementChild;
  feedEl.appendChild(node);
  while (feedEl.children.length > 220) feedEl.removeChild(feedEl.children[1]);
  feedEl.scrollTop = feedEl.scrollHeight;
}

function renderFeed() {
  feedEl.innerHTML = '';
  feedEl.appendChild(feedEmpty);
  const rows = messageLog.filter(m =>
    m.sid === selectedSession && (selectedAgent === 'all' || m.agentId === selectedAgent));
  feedEmpty.style.display = rows.length ? 'none' : '';
  for (const m of rows.slice(-220)) {
    const div = document.createElement('div');
    div.innerHTML = m.html;
    feedEl.appendChild(div.firstElementChild);
  }
  feedEl.scrollTop = feedEl.scrollHeight;
}

// Everything rendered from the wire goes through here, whatever its type.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function agentClass(id) { return id === 'coordinator' ? 'coordinator' : 'subagent'; }
function agentLabel(id) {
  if (id === 'coordinator') return 'coordinator';
  const a = agents.get(id);
  return a ? a.name : 'agent ' + String(id).slice(-4);
}

// --------------------------------------------------------- event intake ----
function onHook(evt) {
  const { event, agentId, agentType, tool } = evt;
  const sid = evt.sessionId || 'live';
  const sess = ensureSession(sid, evt.cwd);
  bumpActivity(sess);
  if (sid === selectedSession) wakeScene();
  const isSub = agentId && agentId !== 'coordinator';
  const key = isSub ? agentKey(sid, agentId) : 'coordinator';

  switch (event) {
    case 'SessionStart':
      pushFeed(sid, 'coordinator', `<div class="msg event">— session started —</div>`);
      if (sid === selectedSession) {
        document.getElementById('session-meta').textContent = evt.cwd || '';
      }
      break;
    case 'UserPromptSubmit':
      sess.pulse = 1;
      if (evt.prompt) {
        pushFeed(sid, 'coordinator',
          `<div class="msg coordinator"><span class="who">you · prompt</span>${esc(evt.prompt)}</div>`);
      } else {
        pushFeed(sid, 'coordinator', `<div class="msg event">— prompt submitted —</div>`);
      }
      break;
    case 'SubagentStart': {
      const a = spawnAgent(sid, agentId, agentType, evt.parentId, evt.description);
      a.pulse = 1;
      const title = a.label ? `${a.name} · ${a.label}` : a.name;
      pushFeed(sid, key, `<div class="msg event">— ${esc(title)} deployed —</div>`);
      break;
    }
    case 'AgentMeta':
      // late-arriving type/title from the transcript sidecar
      setAgentMeta(sid, agentId, agentType, evt.description);
      break;
    case 'AgentSeen':
      // the server met this subagent through its dialogue or a tool call, not
      // a start event: form its world quietly, before its lines arrive
      if (isSub) spawnAgent(sid, agentId, agentType, evt.parentId, evt.description);
      break;
    case 'SubagentStop':
      retireAgent(sid, agentId);
      pushFeed(sid, key, `<div class="msg event">— ${esc(agentLabel(key))} returned —</div>`);
      break;
    case 'PreToolUse':
    case 'PostToolUse': {
      const target = isSub ? agents.get(key) : null;
      if (target) excite(target);
      else sess.pulse = Math.min(1, sess.pulse + 0.5);
      if (event === 'PreToolUse' && tool) {
        const detail = evt.toolInput ? `<span class="detail">${esc(evt.toolInput)}</span>` : '';
        pushFeed(sid, target ? key : 'coordinator',
          `<div class="msg tool">⟡ ${esc(agentLabel(target ? key : 'coordinator'))} → ${esc(tool)}${detail}</div>`);
      }
      break;
    }
    case 'Notification':
      // Claude is blocked on the user: permission prompt or idle question
      shootingStar(sid);
      pushFeed(sid, 'coordinator', `<div class="msg event">— ✶ needs your input —</div>`);
      break;
    case 'Stop':
      // turn finished — Claude is waiting for the next prompt
      shootingStar(sid);
      pushFeed(sid, 'coordinator', `<div class="msg event">— coordinator idle —</div>`);
      break;
    case 'SessionEnd':
      // the session is gone — showing it any longer would just be clutter
      removeSession(sid);
      break;
  }
}

function onMessage(m) {
  const sid = m.sessionId || 'live';
  const sess = ensureSession(sid);
  bumpActivity(sess);
  if (sid === selectedSession) wakeScene();
  const key = m.agentId ? agentKey(sid, m.agentId) : null;
  const id = key && agents.has(key) ? key : 'coordinator';

  if (m.textKind === 'tool') {
    const detail = m.detail ? `<span class="detail">${esc(m.detail)}</span>` : '';
    pushFeed(sid, id, `<div class="msg tool">⟡ ${esc(agentLabel(id))} → ${esc(m.text)}${detail}</div>`);
  } else if (m.textKind === 'thinking') {
    pushFeed(sid, id, `<div class="msg thinking"><span class="who">${esc(agentLabel(id))} · thinking</span>${esc(m.text)}</div>`);
  } else {
    pushFeed(sid, id, `<div class="msg ${agentClass(id)}"><span class="who">${esc(agentLabel(id))} · ${esc(m.role)}</span>${esc(m.text)}</div>`);
  }
  const strength = m.textKind === 'thinking' ? 0.6 : 1;
  const a = agents.get(id);
  if (a) excite(a, strength);
  else sess.pulse = Math.max(sess.pulse, strength);
}

// ------------------------------------------------------------ websocket ----
const dot = document.getElementById('conn-dot');
const connLabel = document.getElementById('conn-label');

// In the Electron app the page is loaded via file:// and main.js passes the
// server port as ?port=. In browser mode we're served BY the server, so its
// own host:port is the right target.
const PARAMS = new URLSearchParams(location.search);
const SERVER_PORT = location.protocol === 'file:'
  ? (PARAMS.get('port') || '4477')
  : (location.port || '80');
// The server only talks to pages that prove they're ours: the desktop window
// carries its access token; a page the server itself served (browser mode)
// needs none.
const ACCESS_TOKEN = PARAMS.get('token');

// Escape hatch for any stuck state: full reload re-fetches the page and the
// session snapshot from whichever server owns the port.
document.getElementById('refresh-btn').onclick = () => location.reload();

function connect() {
  const url = (location.protocol === 'file:'
    ? `ws://127.0.0.1:${SERVER_PORT}/`
    : `ws://${location.host}/`)
    + (ACCESS_TOKEN ? `?token=${encodeURIComponent(ACCESS_TOKEN)}` : '');
  const ws = new WebSocket(url);
  // watchdog: a handshake that neither opens nor errors within 5s is hung —
  // force-close it so onclose fires and the retry loop takes over
  const guard = setTimeout(() => {
    if (ws.readyState === WebSocket.CONNECTING) {
      connLabel.textContent = 'connection stalled — retrying…';
      ws.close();
    }
  }, 5000);
  ws.onopen = () => {
    clearTimeout(guard);
    dot.className = 'dot live';
    connLabel.textContent = `listening on :${SERVER_PORT}`;
  };
  ws.onerror = () => ws.close();   // guarantee onclose runs
  ws.onclose = () => {
    clearTimeout(guard);
    dot.className = 'dot lost'; connLabel.textContent = 'reconnecting…';
    setTimeout(connect, 1500);
  };
  ws.onmessage = e => {
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.kind === 'hook') onHook(msg);
    else if (msg.kind === 'message') onMessage(msg);
    else if (msg.kind === 'sessions') onSessionsSnapshot(msg.sessions || []);
    else if (msg.kind === 'telemetry') {
      const s = ensureSession(msg.sessionId);
      s.tel = msg.tel;
      for (const [id, tel] of Object.entries(msg.agents || {})) {
        const a = agents.get(agentKey(msg.sessionId, id));
        if (a) a.tel = tel;
      }
      if (msg.sessionId === selectedSession) renderConsole();
    }
    else if (msg.kind === 'usage') {
      globalUsage = msg.usage;
      officialUsage = msg.official || null;
      renderUsage();
    }
  };
}
connect();

// Rebuild state for sessions that were already running when this page loaded.
// The server only tracks live sessions, so the snapshot is also the authority
// on what should NOT be here — anything local it doesn't mention has ended
// (e.g. while we were disconnected). The demo is page-local; leave it alone.
function onSessionsSnapshot(list) {
  const liveIds = new Set(list.map(s => s.id));
  for (const sid of [...sessions.keys()]) {
    if (sid !== DEMO_SID && !liveIds.has(sid)) removeSession(sid);
  }
  for (const s of list) {
    const sess = ensureSession(s.id, s.cwd);
    if (s.tel) sess.tel = s.tel;
    for (const ag of s.agents || []) {
      const a = spawnAgent(s.id, ag.id, ag.type, ag.parentId, ag.label);
      if (ag.tel) a.tel = ag.tel;
      if (!ag.active) retireAgent(s.id, ag.id);
    }
  }
  // prefer the most recently active session
  const pick = list[list.length - 1];
  if (pick && (!selectedSession || !sessions.get(selectedSession))) {
    selectSession(pick.id);
  }
  renderSessions();
  wakeScene();   // worlds may have formed or gone cold in the shown session
}

// ------------------------------------------------------------ raycaster ----
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

// Orbiting the camera ends in a click event too, so a press that travelled is
// a drag, not a selection — otherwise every look around would clear the scope.
const DRAG_SLOP = 5;   // px of travel still counted as "stayed put"
let pressedAt = null;
canvas.addEventListener('pointerdown', e => {
  pressedAt = { x: e.clientX, y: e.clientY };
});

canvas.addEventListener('click', e => {
  const travel = pressedAt
    ? Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) : 0;
  pressedAt = null;
  if (travel > DRAG_SLOP) return;

  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const targets = [{ id: 'coordinator', obj: sun.core }];
  for (const a of agents.values()) {
    if (a.sessionId !== selectedSession) continue;
    targets.push({ id: a.id, obj: a.planet.mesh });
  }
  const hits = raycaster.intersectObjects(targets.map(t => t.obj));
  const hit = hits.length ? targets.find(t => t.obj === hits[0].object) : null;
  // Anything that isn't a body — empty space, the belts, the deep sky — drops
  // back to the whole session, which sends the halo and the visitor home.
  selectAgent(hit ? hit.id : 'all');
});

// ---------------------------------------------------------------- drawer ----
const drawer = document.getElementById('drawer');
const drawerToggle = document.getElementById('drawer-toggle');
drawerToggle.onclick = e => {
  drawer.classList.toggle('hidden-feed');
  e.target.textContent = drawer.classList.contains('hidden-feed') ? 'Show feed' : 'Hide feed';
};
// While hidden, the whole visible sliver acts as the un-hide control.
drawer.addEventListener('click', e => {
  if (e.target === drawerToggle) return;   // the button already handled it
  if (!drawer.classList.contains('hidden-feed')) return;
  drawer.classList.remove('hidden-feed');
  drawerToggle.textContent = 'Hide feed';
});

// ------------------------------------------------------------ demo mode ----
document.getElementById('demo-btn').onclick = runDemo;
let demoRunning = false;
async function runDemo() {
  if (demoRunning) return;
  demoRunning = true;
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // synthetic telemetry so the console shows a living ship during the demo
  const demoTel = () => ({
    model: 'claude-fable-5', version: null, gitBranch: null,
    permissionMode: null, effort: null,
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, contextPeak: 0,
    msgs: 0, thinking: 0, toolCalls: 0, turns: 0,
    lastTool: null, lastToolMs: null, toolCounts: {}, startedAt: Date.now(),
    contextPeakSince: 0, compactions: 0, droppedTokens: 0, lastCompactAt: null,
    // the demo runs a stated window, so its gauge reads as a known quantity
    window: 200000, windowSource: 'settings',
    history: []
  });
  // a body's curve has to start somewhere: seed the history at the context it
  // is already carrying, so the graph has a baseline to climb from
  const seeded = (tel, ctx) => Object.assign(tel, {
    context: ctx, contextPeak: ctx, contextPeakSince: ctx,
    history: [[Math.round(Date.now() / 1000) - 60, ctx]]
  });
  const ds = ensureSession(DEMO_SID, '~/projects/starforge');
  ds.tel = ds.tel || seeded(Object.assign(demoTel(), {
    version: '2.1.0', gitBranch: 'main', permissionMode: 'acceptEdits', effort: 'high',
    input: 18400, output: 5200, cacheRead: 912000, cacheWrite: 40200
  }), 84200);

  // Every accumulator a line of demo dialogue should land in: the session's,
  // plus the subagent's own — the same split the server does for live sessions,
  // so selecting a demo planet shows that planet's numbers.
  const telsFor = agentId => {
    const a = agents.get(agentKey(DEMO_SID, agentId));
    if (!a) return [ds.tel];
    if (!a.tel) {
      a.tel = seeded(Object.assign(demoTel(), {
        input: 2400, cacheRead: 61000, cacheWrite: 8800
      }), 21500);
    }
    return [ds.tel, a.tel];
  };

  const hook = evt => onHook({ sessionId: DEMO_SID, ...evt });
  const say = (agentId, role, text, textKind = 'text') => {
    const tokens = Math.ceil(text.length / 4);
    for (const tel of telsFor(agentId)) {
      if (textKind === 'thinking') tel.thinking++; else tel.msgs++;
      tel.output += tokens;
      // demo context climbs like a real one does: prompt + the whole exchange
      tel.context += tokens * 40;
      tel.contextPeak = Math.max(tel.contextPeak, tel.context);
      tel.contextPeakSince = Math.max(tel.contextPeakSince, tel.context);
      tel.history.push([Math.round(Date.now() / 1000), tel.context]);
    }
    onMessage({ sessionId: DEMO_SID, agentId, role, textKind, text });
  };
  const think = (agentId, text) => say(agentId, 'assistant', text, 'thinking');
  const tool = (agentId, name) => {
    const ms = 300 + Math.floor(Math.random() * 2200);
    for (const tel of telsFor(agentId)) {
      tel.toolCalls++;
      tel.toolCounts[name] = (tel.toolCounts[name] || 0) + 1;
      tel.lastTool = name;
      tel.lastToolMs = ms;
    }
    hook({ event: 'PreToolUse', agentId, tool: name });
  };

  hook({ event: 'SessionStart', agentId: 'coordinator', cwd: '~/projects/starforge' });
  selectSession(DEMO_SID);
  await wait(600);
  ds.tel.turns++;
  say('coordinator', 'user', 'Refactor the auth module and add integration tests.');
  await wait(700);
  think('coordinator', 'The auth module is large — I should map it before touching anything. Three parallel tracks: survey, refactor, tests.');
  await wait(700);
  tool('coordinator', 'Read');
  await wait(700);
  tool('coordinator', 'TodoWrite');
  await wait(600);
  say('coordinator', 'assistant', 'Fanning out: one scout to map the auth module, one engineer for the refactor, one for tests.');
  await wait(800);

  hook({ event: 'SubagentStart', agentId: 'demo-scout', agentType: 'explorer', description: 'Survey the auth module' });
  await wait(700);
  hook({ event: 'SubagentStart', agentId: 'demo-eng', agentType: 'refactorer', description: 'Untangle token refresh coupling' });
  await wait(700);
  hook({ event: 'SubagentStart', agentId: 'demo-test', agentType: 'test-writer', description: 'Write session regression tests' });
  await wait(900);

  think('demo-scout', 'Fourteen files but only session.ts imports the token helpers directly — that coupling is the story here.');
  tool('demo-scout', 'Grep');
  say('demo-scout', 'assistant', 'auth/ has 14 files. Session handling is tangled with token refresh in session.ts — flagging for the refactor.');
  await wait(1200);
  tool('demo-eng', 'Read');
  await wait(600);
  think('demo-eng', 'If I extract TokenRefresher first, SessionManager shrinks to pure orchestration and the circular import disappears.');
  tool('demo-eng', 'Edit');
  say('demo-eng', 'assistant', 'Extracted TokenRefresher from SessionManager. Interfaces are clean; no circular imports remain.');
  await wait(900);

  // The engineer captures its own helper — a moon settling into orbit.
  hook({ event: 'SubagentStart', agentId: 'demo-lint', agentType: 'linter', parentId: 'demo-eng', description: 'Lint the refactored files' });
  await wait(900);
  tool('demo-lint', 'Bash');
  say('demo-lint', 'assistant', 'Swept the refactored files — two unused imports dropped, types are clean.');
  await wait(1100);
  hook({ event: 'SubagentStop', agentId: 'demo-lint' });
  await wait(600);

  think('demo-test', 'Login, refresh, expiry — the expiry path is where regressions hide. I will start there.');
  tool('demo-test', 'Write');
  say('demo-test', 'assistant', 'Wrote 9 integration tests covering login, refresh, and expiry paths. All green locally.');
  await wait(1000);

  hook({ event: 'SubagentStop', agentId: 'demo-scout' });
  await wait(500);
  hook({ event: 'SubagentStop', agentId: 'demo-eng' });
  await wait(500);
  hook({ event: 'SubagentStop', agentId: 'demo-test' });
  await wait(700);
  tool('coordinator', 'Bash');
  await wait(800);
  tool('coordinator', 'Edit');
  await wait(800);
  say('coordinator', 'assistant', 'All three back aboard. Auth refactor complete, tests passing — ready for review.');
  hook({ event: 'Stop', agentId: 'coordinator' });
  demoRunning = false;
}

// -------------------------------------------------- selection indicators ----
// Ride the selected world's anchor so the halo inherits its orbit for free,
// and fade rather than snap when the selection moves or clears.
function updateSelectionHalo(a, dt, t) {
  const h = selectionHalo;
  if (a && a.planet.anchor !== h.host) {
    if (h.group.parent) h.group.parent.remove(h.group);
    a.planet.anchor.add(h.group);
    h.host = a.planet.anchor;
  }
  if (a) h.r = a.planet.bodyR;
  h.level += ((a ? 1 : 0) - h.level) * Math.min(1, dt * 4);
  h.group.visible = h.level > 0.01;
  if (!h.group.visible) {
    // fully faded and nothing selected: park it back on the scene so a
    // destroyed planet doesn't take the halo down with it
    if (h.host) {
      h.group.parent.remove(h.group);
      scene.add(h.group);
      h.host = null;
    }
    return;
  }
  const breathe = 1 + Math.sin(t * 1.6) * 0.05;
  h.shell.scale.setScalar(h.r * 1.34 * breathe);
  h.shell.material.opacity = 0.3 * h.level;
  h.bloom.scale.setScalar(h.r * 6.2 * breathe);
  h.bloom.material.opacity = 0.34 * h.level;
}

// The visitor keeps to itself out past the belts — until you select a subagent,
// when it drops in and circles that world until you look elsewhere.
function updateVisitor(a, dt, t, motion) {
  if (t > ufo.nextZip) {         // occasionally it remembers an appointment
    ufo.zip = 1;
    ufo.nextZip = t + 35 + Math.random() * 35;
  }
  ufo.zip = Math.max(0, ufo.zip - dt * 0.5);
  ufo.angle += dt * (0.006 + ufo.zip * 0.12) * motion;
  ufo.drift.set(
    Math.cos(ufo.angle) * 78,
    15 + Math.sin(ufo.angle * 3.2) * 4,
    Math.sin(ufo.angle) * 78
  );

  ufo.escort += ((a ? 1 : 0) - ufo.escort) * Math.min(1, dt * 1.5);
  let desired = ufo.drift;
  let spin = -ufo.angle;
  let bank = Math.sin(t * 0.9) * 0.06 + ufo.zip * 0.3;
  let size = 0.9;

  if (a) {
    const p = a.planet;
    ufo.orbitAngle += dt * 1.1 * motion;
    p.anchor.getWorldPosition(_to);
    // wide enough to circle clear of the world (and of a moon's parent) rather
    // than cutting across its face
    const r = p.bodyR * 3.2 + 0.75;
    ufo.post.set(
      Math.cos(ufo.orbitAngle) * r,
      p.bodyR * 0.9 + Math.sin(t * 1.3) * 0.1,
      Math.sin(ufo.orbitAngle) * r
    ).add(_to);
    desired = ufo.post;
    spin = -ufo.orbitAngle;
    bank = 0.32;                                        // tipped into the turn
    size = THREE.MathUtils.clamp(p.bodyR * 0.5, 0.14, 0.32);
  }

  // Ease toward the post (or back out to the drift lane) so the arrival and
  // the departure both read as deliberate flight rather than a teleport.
  ufo.group.position.lerp(desired, 1 - Math.exp(-dt * (a ? 2.4 : 1.1) * motion));
  ufo.group.scale.setScalar(
    THREE.MathUtils.lerp(ufo.group.scale.x, size, Math.min(1, dt * 2)));
  ufo.group.rotation.y = spin;
  ufo.group.rotation.z += (bank - ufo.group.rotation.z) * Math.min(1, dt * 2.5);
  ufo.lights.forEach((b, i) => {   // it blinks harder while on escort duty
    b.material.emissiveIntensity =
      Math.sin(t * (6 + ufo.escort * 7) + i * 0.9) > 0.55 ? 2.2 : 0.25;
  });
}

// ---------------------------------------------------------- render loop ----
// Like the shooting star's, this loop only runs while there's something to
// show. Once the shown session, the camera and the selection have all been
// quiet for IDLE_AFTER seconds, ambient motion eases to rest and the loop
// stops; wakeScene() starts it again. Left running, it redrew the whole scene
// at the display's refresh rate (120 Hz on ProMotion) for sub-pixel drift.
const IDLE_AFTER = 15;   // seconds
const clock = new THREE.Clock();
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _dir = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);
let sceneRunning = false;
let quietFor = 0;
let liveliness = 1;      // scales ambient motion; 0 = at rest
let sceneTime = 0;       // ambient clock, which slows and stops with the scene

function wakeScene() {
  quietFor = 0;
  if (sceneRunning) return;
  sceneRunning = true;
  clock.getDelta();      // don't replay the time spent at rest
  requestAnimationFrame(animate);
}
controls.addEventListener('start', wakeScene);
controls.addEventListener('change', wakeScene);   // includes damping glide

// A 120 Hz display would otherwise draw every scene twice as often as a 60 Hz
// one, for orbital motion nobody could tell apart. The slack absorbs jitter in
// when frames arrive, so a 60 Hz display still draws every one.
const FRAME_MS = 1000 / 60;
let lastFrameAt = -Infinity;

function animate(now) {
  if (now - lastFrameAt < FRAME_MS - 2) {
    requestAnimationFrame(animate);
    return;
  }
  lastFrameAt = now;
  const dt = Math.min(clock.getDelta(), 0.1);
  quietFor += dt;
  const settling = quietFor > IDLE_AFTER;
  liveliness += ((settling ? 0 : 1) - liveliness) * Math.min(1, dt * 2);
  if (settling && liveliness < 0.002) {
    liveliness = 0;
    sceneRunning = false;
    return;
  }
  requestAnimationFrame(animate);
  sceneTime += dt * liveliness;
  const t = sceneTime;
  const motion = (REDUCED ? 0.25 : 1) * liveliness;

  // Sun: boiling surface, breathing corona; flares with the SELECTED
  // session's coordinator activity.
  for (const s of sessions.values()) s.pulse = Math.max(0, s.pulse - dt * 1.2);
  const sel = sessions.get(selectedSession);
  sunUniforms.uTime.value += dt * motion;
  sunUniforms.uActivity.value += ((sel ? sel.pulse : 0) - sunUniforms.uActivity.value) * dt * 3;
  const act = sunUniforms.uActivity.value;
  sun.core.rotation.y += dt * 0.02 * motion;
  sun.coronas.forEach((sp, i) => {
    const breathe = 1 + Math.sin(t * (0.5 + i * 0.2)) * 0.02 * motion + act * 0.16;
    sp.scale.setScalar([6.2, 10.5, 17][i] * breathe);
    sp.material.opacity = [0.6, 0.34, 0.18][i] * (1 + act * 0.5);
  });
  sun.light.intensity = 260 * (1 + act * 0.25);

  // Planets and moons: orbit, spin, glow with activity; retired worlds go cold.
  for (const a of agents.values()) {
    const p = a.planet;
    p.spinGroup.rotation.y += p.speed * dt * motion;
    p.mesh.rotation.y += p.spinRate * dt * motion;
    if (p.clouds) p.clouds.rotation.y += p.spinRate * 1.35 * dt * motion;
    p.anchor.scale.lerp(ONE, dt * 2.5);

    a.pulse = Math.max(0, a.pulse - dt * 1.1);
    const targetFade = a.active ? 1 : 0.35;
    a.fade += (targetFade - a.fade) * dt * 2;
    if (!a.active) a.stream.speed = 0.02;
    // Another session's system is hidden: its worlds keep their orbits (cheap)
    // but skip the materials and the stream, which is most of this loop's work.
    if (a.sessionId !== selectedSession) continue;

    const f = a.fade;
    p.mat.color.setScalar(0.35 + 0.65 * f);           // cold grey when retired
    p.atmo.material.opacity = (0.12 + a.pulse * 0.3) * f;
    p.label.material.opacity = f;
    if (p.rings) p.rings.material.opacity = f;
    p.trail.material.opacity = (p.isMoon ? 0.05 : 0.08) * f;

    // plasma stream from the sun (or parent planet, for moons)
    const parent = a.parentId !== 'coordinator' ? agents.get(a.parentId) : null;
    if (parent) parent.planet.anchor.getWorldPosition(_from);
    else _from.set(0, 0, 0);
    p.anchor.getWorldPosition(_to);
    if (!parent) _from.addScaledVector(_dir.copy(_to).normalize(), SUN_R * 1.05);
    updateStream(a.stream, _from, _to, dt * motion);
    a.stream.line.material.opacity *= f;
    a.stream.particles.material.opacity *= f;
  }

  // Deep sky: belts grind, galaxies wheel imperceptibly.
  innerBelt.rotation.y += dt * 0.008 * motion;
  outerBelt.rotation.y -= dt * 0.0045 * motion;
  skyGroup.rotation.y += dt * 0.0012 * motion;

  // Whatever subagent is selected gets the halo and the visitor's attention.
  const chosen = selectedAgentBody();
  updateSelectionHalo(chosen, dt, t);
  updateVisitor(chosen, dt, t, motion);

  controls.update();
  renderer.render(scene, camera);
}
wakeScene();
