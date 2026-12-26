import { THREE, MapControls } from './world-vendor.js';
import { cityMeasures, cityPulse, districtLots, skyAt } from './world-placement.js';
import { canvasTexture, drawFacade, FACADE_SIZES, FACADE_UNITS, gableRoof, hashUnit, muted, paintVertices, roundedPlate, valueNoise } from './world-scenery.js';
import {
  WORK_STATES, cityPulseChips, workSign, workSigns, worldAgentAvatar, worldAgentStateText, WORLD_AGENT_LOOKS,
} from './world-work-rail.js';
import { PLAZA_RADIUS, isWaiting, rowLabel } from './world-model.js';
import { makeWorkspaceElement as el } from '../../workspace-kit.js';

export const STATE_LABELS = Object.freeze({ delegated: '任せている', verifying: '確かめ中', returned: '戻している' });
const STATE_COLORS = Object.freeze({ delegated: 0x087d62, verifying: 0xc99a3a, returned: 0xd92335 });

function makeLabel(doc, text, className) {
  const label = el(doc, 'div', { className: `bb-world-label ${className ?? ''}`.trim(), text });
  label.setAttribute('aria-hidden', 'true');
  return label;
}

/**
 * 'ok' when WebGL runs on a GPU, 'slow' when the browser would only draw it in software (building the
 * scene then freezes the page for tens of seconds), 'none' when there is no WebGL at all.
 */
export function webglSupport(doc) {
  try {
    const strict = { failIfMajorPerformanceCaveat: true };
    const canvas = doc.createElement('canvas');
    if (canvas.getContext('webgl2', strict) || canvas.getContext('webgl', strict)) return 'ok';
    const fallback = doc.createElement('canvas');
    return fallback.getContext('webgl2') || fallback.getContext('webgl') ? 'slow' : 'none';
  } catch {
    return 'none';
  }
}

// ---------------------------------------------------------------------------
// Scene (M2). Everything drawn here is a projection of the loaded facts; the
// shapes only encode kind and state, never invented quantities.
// ---------------------------------------------------------------------------

const RECENT_MS = 24 * 60 * 60 * 1000;
const AGENT_NAME_ZOOM = 1.35;
const LABEL_PRIORITY = Object.freeze({ selected: 0, plaza: 1, city: 2, sector: 3, judgment: 4, engagement: 5, site: 6 });
const WORK_COLORS = Object.freeze(Object.fromEntries(WORK_STATES.map((state) => [state.key, state.color])));
export const GAP_SHORT_TEXT = Object.freeze({
  assignee_unlinked_mentioned: '担当欄に未接続（本文に人物）',
  assignee_unrecorded: '担当の記録なし',
  outcome_unlinked: '成果物の記録が未接続',
  source_unlinked: '出典リンクなし',
  review_overdue: '見直し超過',
});

export function createScene({
  doc, stage, labelsLayer, reducedMotion, onPick, onClear, onEscape, onSign,
  kindEntry, hasKind, statusPhase, statusText, isFinished,
}) {
  const kindColor = (key) => Number.parseInt(kindEntry(key).color.slice(1), 16);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio ?? 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.domElement.className = 'bb-world-canvas';
  renderer.domElement.tabIndex = 0;
  stage.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  // Scenery (sky, sea, land, mountains, trees, lamps) represents no data: it only sets the place.
  let skyMode = 'auto';
  let sky = skyAt(new Date().getHours(), skyMode);
  function skyTexture(current) {
    return canvasTexture(doc, 256, 256, (ctx, w, h) => {
      const gradient = ctx.createLinearGradient(0, 0, 0, h);
      gradient.addColorStop(0, current.top);
      gradient.addColorStop(0.55, current.middle);
      gradient.addColorStop(1, current.bottom);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, w, h);
      if (current.stars) {
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        for (let i = 0; i < 90; i += 1) {
          const sx = hashUnit(`star${i}x`) * w;
          const sy = hashUnit(`star${i}y`) * h * 0.55;
          ctx.fillRect(sx, sy, hashUnit(`star${i}s`) > 0.85 ? 1.6 : 0.9, hashUnit(`star${i}s`) > 0.85 ? 1.6 : 0.9);
        }
      }
    });
  }
  scene.background = skyTexture(sky);
  scene.fog = new THREE.Fog(sky.fog, 170, 340);

  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
  const home = { position: new THREE.Vector3(90, 95, 90), target: new THREE.Vector3(0, 0, 0), zoom: 1 };
  camera.position.copy(home.position);
  camera.lookAt(home.target);

  const controls = new MapControls(camera, renderer.domElement);
  controls.enableDamping = !reducedMotion;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minZoom = 0.5;
  controls.maxZoom = 7;
  controls.maxPolarAngle = Math.PI / 2.5;
  controls.minPolarAngle = Math.PI / 6;
  controls.target.copy(home.target);

  const hemisphere = new THREE.HemisphereLight(0xf4f8ff, 0xd8ccb2, sky.hemi);
  scene.add(hemisphere);
  const sun = new THREE.DirectionalLight(sky.sun, sky.sunIntensity);
  sun.position.set(70, 110, 40);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -150, right: 150, top: 150, bottom: -150, near: 1, far: 420 });
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xdfe9ff, 0.6);
  fill.position.set(-80, 60, -60);
  scene.add(fill);

  // Lit windows and street lamps follow the sky (brightest at night); their meaning does not change.
  const litMaterials = new Set();
  const lampMaterials = [];
  const animated = { water: null, jets: [], sparkles: [], clouds: [], foam: null };
  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy?.() ?? 1;

  const pickables = [];
  const labels = [];
  const beacons = [];
  const glows = [];
  const highlightable = new Map();

  function addLabel(text, position, className, { minZoom = 0, priority = LABEL_PRIORITY.city, owner = null, node = makeLabel(doc, text, className) } = {}) {
    labelsLayer.append(node);
    const label = { node, position: position.clone(), minZoom, priority, owner, size: null };
    labels.push(label);
    return label;
  }

  function mesh(geometry, material, { x = 0, y = 0, z = 0, shadow = true } = {}) {
    const object = new THREE.Mesh(geometry, material);
    object.position.set(x, y, z);
    object.castShadow = shadow;
    object.receiveShadow = true;
    return object;
  }

  function standard(color, options = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.03, ...options });
  }

  const facadeCache = new Map();
  function facadeTiles(style, wall, lit) {
    const key = `${style}|${new THREE.Color(wall).getHexString()}|${lit}`;
    if (!facadeCache.has(key)) {
      const make = (glowOnly) => {
        const size = FACADE_SIZES[style] ?? 128;
        const texture = canvasTexture(doc, size, size, (ctx, w, h) => drawFacade(ctx, w, h, style, wall, lit, glowOnly));
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.anisotropy = maxAnisotropy;
        return texture;
      };
      facadeCache.set(key, { map: make(false), glow: lit ? make(true) : null });
    }
    return facadeCache.get(key);
  }

  /** A wall material for a face `span` wide and `h` tall: windows on the wall, glowing if the building is lit. */
  function facadeMaterial(style, wall, lit, span, h, options = {}) {
    const tiles = facadeTiles(style, wall, lit);
    const [unitW, unitH] = FACADE_UNITS[style] ?? [1, 1];
    const repeat = unitW === 0 ? [1, Math.max(1, Math.round(h / 1.1))] : [Math.max(1, Math.round(span / unitW)), Math.max(1, Math.round(h / unitH))];
    const map = tiles.map.clone();
    map.needsUpdate = true;
    map.repeat.set(...repeat);
    const glass = style === 'glass';
    const material = standard(0xffffff, { map, roughness: glass ? 0.32 : 0.85, metalness: glass ? 0.18 : 0.02, ...options });
    if (tiles.glow) {
      const glow = tiles.glow.clone();
      glow.needsUpdate = true;
      glow.repeat.copy(map.repeat);
      material.emissive = new THREE.Color(0xffc867);
      material.emissiveMap = glow;
      material.emissiveIntensity = sky.glow;
      litMaterials.add(material);
    }
    return material;
  }

  /** A block with facades on its four walls and a plain roof; stands on y = 0 of its parent. */
  function block(w, h, d, { style = 'office', wall = 0xe9e4da, lit = false, roof = 0xc9c5bb, ...options } = {}) {
    const alongX = facadeMaterial(style, wall, lit, d, h, options);
    const alongZ = facadeMaterial(style, wall, lit, w, h, options);
    const top = standard(roof, { roughness: 0.95, ...options });
    return mesh(new THREE.BoxGeometry(w, h, d), [alongX, alongX, top, top, alongZ, alongZ], { y: h / 2 });
  }

  function register(group, data) {
    group.userData = data;
    pickables.push(group);
    const materials = new Set();
    group.traverse((child) => {
      if (!child.isMesh) return;
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
        if (material?.emissive) materials.add(material);
      }
    });
    highlightable.set(group, [...materials].map((material) => ({ material, base: material.emissive.clone(), intensity: material.emissiveIntensity })));
  }

  const roadMaterials = {
    asphalt: standard(0x8e938f, { roughness: 0.95 }),
    walk: standard(0xe4dfd2, { roughness: 1 }),
  };
  const dashTexture = canvasTexture(doc, 8, 64, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(1, 0, w - 2, h * 0.55);
  });
  dashTexture.wrapT = THREE.RepeatWrapping;
  dashTexture.anisotropy = maxAnisotropy;
  function road(from, to, width = 1.9) {
    const length = from.distanceTo(to);
    const angle = -Math.atan2(to.z - from.z, to.x - from.x) + Math.PI / 2;
    const at = { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 };
    const strip = (stripWidth, material, y, offset = 0) => {
      const surface = mesh(new THREE.PlaneGeometry(stripWidth, length), material, { x: at.x, y, z: at.z, shadow: false });
      surface.rotation.set(-Math.PI / 2, 0, angle);
      if (offset !== 0) surface.translateX(offset);
      scene.add(surface);
    };
    // Sidewalks on both sides, asphalt between, a dashed centre line.
    strip(width + 0.7, roadMaterials.walk, 0.025);
    strip(width, roadMaterials.asphalt, 0.04);
    const dashes = dashTexture.clone();
    dashes.needsUpdate = true;
    dashes.repeat.set(1, Math.max(1, Math.round(length / 1.6)));
    strip(0.1, new THREE.MeshBasicMaterial({ map: dashes, transparent: true, opacity: 0.85, color: 0xf6f3e6 }), 0.055);
  }

  // Trees are many; they are drawn as instanced meshes (trunks, conifers, broadleaves) once the world is built.
  const treePlacements = [];
  function tree(x, z, scale = 1, y = 0) {
    treePlacements.push([x, z, scale, y]);
  }
  function plantTrees() {
    if (treePlacements.length === 0) return;
    const conifers = [];
    const broadleaves = [];
    for (const placement of treePlacements) (hashUnit(`${placement[0]},${placement[1]}k`) < 0.42 ? conifers : broadleaves).push(placement);
    const foliage = (color) => standard(color, { roughness: 0.9, flatShading: true });
    const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.15, 0.8, 6), standard(0x7d6249, { roughness: 1 }), treePlacements.length);
    const lower = new THREE.InstancedMesh(new THREE.ConeGeometry(0.78, 1.3, 7), foliage(0xffffff), Math.max(conifers.length, 1));
    const upper = new THREE.InstancedMesh(new THREE.ConeGeometry(0.55, 1.05, 7), foliage(0xffffff), Math.max(conifers.length, 1));
    const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.72, 0), foliage(0xffffff), Math.max(broadleaves.length, 1));
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const tint = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    const place = (instanced, index, x, y, z, sx, sy, sz, spin) => {
      rotation.setFromAxisAngle(up, spin);
      matrix.compose(new THREE.Vector3(x, y, z), rotation, new THREE.Vector3(sx, sy, sz));
      instanced.setMatrixAt(index, matrix);
    };
    treePlacements.forEach(([x, z, scale, y], index) => place(trunks, index, x, y + 0.4 * scale, z, scale, scale, scale, 0));
    conifers.forEach(([x, z, scale, y], index) => {
      const spin = hashUnit(`${x}${z}s`) * Math.PI;
      const tall = 0.9 + hashUnit(`${z}${x}t`) * 0.35;
      place(lower, index, x, y + 1.15 * scale * tall, z, scale, scale * tall, scale, spin);
      place(upper, index, x, y + 1.85 * scale * tall, z, scale, scale * tall, scale, spin);
      const shade = tint.setHSL(0.37 + (hashUnit(`${x},${z}`) - 0.5) * 0.04, 0.34, 0.3 + hashUnit(`${z},${x}`) * 0.08);
      lower.setColorAt(index, shade);
      upper.setColorAt(index, shade.offsetHSL(0, 0, 0.04));
    });
    broadleaves.forEach(([x, z, scale, y], index) => {
      const squash = 0.85 + hashUnit(`${x}${z}q`) * 0.25;
      place(crowns, index, x, y + 1.25 * scale, z, scale * squash, scale, scale * (1.9 - squash), hashUnit(`${x}${z}s`) * Math.PI);
      crowns.setColorAt(index, tint.setHSL(0.24 + hashUnit(`${x},${z}h`) * 0.08, 0.38, 0.4 + hashUnit(`${z},${x}l`) * 0.12));
    });
    lower.count = conifers.length;
    upper.count = conifers.length;
    crowns.count = broadleaves.length;
    for (const instanced of [trunks, lower, upper, crowns]) {
      instanced.castShadow = true;
      instanced.receiveShadow = true;
      scene.add(instanced);
    }
    plantedTrees.push({ trunks: [trunks, treePlacements.slice()], foliage: [[lower, conifers], [upper, conifers], [crowns, broadleaves]] });
    treePlacements.length = 0;
  }
  /** The trees planted so far, kept so a place built later (the agents' headquarters) can clear its ground. */
  const plantedTrees = [];
  /** Hides the planted trees within `radius` of (x, z); scenery only. */
  function clearTrees(x, z, radius) {
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const { trunks, foliage } of plantedTrees) {
      for (const [instanced, placements] of [trunks, ...foliage]) {
        let changed = false;
        placements.forEach(([px, pz], index) => {
          if (index >= instanced.count || Math.hypot(px - x, pz - z) > radius) return;
          instanced.setMatrixAt(index, hidden);
          changed = true;
        });
        if (changed) instanced.instanceMatrix.needsUpdate = true;
      }
    }
  }

  // --- scenery (no data) -----------------------------------------------------
  function pavingTexture() {
    const texture = canvasTexture(doc, 256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#f1ece1';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(176,164,140,0.5)';
      ctx.lineWidth = 1.5;
      for (let r = 16; r < w / 2; r += 18) {
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      for (let i = 0; i < 24; i += 1) {
        const a = (i / 24) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(w / 2 + Math.cos(a) * 16, h / 2 + Math.sin(a) * 16);
        ctx.lineTo(w / 2 + Math.cos(a) * w / 2, h / 2 + Math.sin(a) * h / 2);
        ctx.stroke();
      }
    });
    texture.anisotropy = maxAnisotropy;
    return texture;
  }

  const grass = { low: new THREE.Color(0x9fbf8c), high: new THREE.Color(0xd3e4bd), warm: new THREE.Color(0xd9d6a6), sand: new THREE.Color(0xeadfc2) };
  /** Land, beach, sea and a far shore of mountains around the cities; scenery only. */
  function buildTerrain(extent) {
    const landRadius = extent + 22;
    // Land: gentle, non-repeating colour variation (a repeating texture shimmered into stripes).
    const land = mesh(paintVertices(new THREE.RingGeometry(0.01, landRadius, 160, 48), (color, x, y) => {
      const broad = valueNoise(x / 16, y / 16, 'land');
      const fine = valueNoise(x / 4.5, y / 4.5, 'tuft');
      color.copy(grass.low).lerp(grass.high, broad * 0.7 + fine * 0.3);
      if (valueNoise(x / 22, y / 22, 'dry') > 0.68) color.lerp(grass.warm, 0.35);
      const shore = Math.max(0, (Math.hypot(x, y) - (landRadius - 3)) / 3);
      color.lerp(grass.sand, shore * 0.8);
    }), standard(0xffffff, { vertexColors: true, roughness: 1 }), { shadow: false });
    land.rotation.x = -Math.PI / 2;
    land.receiveShadow = true;
    scene.add(land);
    // Beach sloping into the water.
    const beachGeometry = new THREE.RingGeometry(landRadius, landRadius + 5, 160, 3);
    const beachPositions = beachGeometry.attributes.position;
    for (let i = 0; i < beachPositions.count; i += 1) {
      const t = (Math.hypot(beachPositions.getX(i), beachPositions.getY(i)) - landRadius) / 5;
      beachPositions.setZ(i, -t * 0.42);
    }
    beachGeometry.computeVertexNormals();
    const beach = mesh(paintVertices(beachGeometry, (color, x, y) => color.set(0xeadfc2).lerp(new THREE.Color(0xd7c8a3), (Math.hypot(x, y) - landRadius) / 5)), standard(0xffffff, { vertexColors: true, roughness: 1 }), { shadow: false });
    beach.rotation.x = -Math.PI / 2;
    scene.add(beach);
    // Sea: shallow turquoise near the shore, deeper blue further out; a soft line of foam on the beach.
    const sea = mesh(paintVertices(new THREE.RingGeometry(landRadius + 2.5, 760, 160, 24), (color, x, y) => {
      const t = Math.min(1, Math.max(0, (Math.hypot(x, y) - landRadius - 2.5) / 140));
      color.set(0x9ad3d3).lerp(new THREE.Color(0x3f7fa6), Math.sqrt(t));
      color.lerp(new THREE.Color(0xb7dfe3), (valueNoise(x / 9, y / 9, 'swell') - 0.5) * 0.18);
    }), standard(0xffffff, { vertexColors: true, roughness: 0.3, metalness: 0.08 }), { y: -0.36, shadow: false });
    sea.rotation.x = -Math.PI / 2;
    sea.receiveShadow = false;
    scene.add(sea);
    const foam = mesh(new THREE.RingGeometry(landRadius + 4.0, landRadius + 4.7, 160, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }), { y: -0.35, shadow: false });
    foam.rotation.x = -Math.PI / 2;
    scene.add(foam);
    animated.foam = foam;
    // A far shore: low, faceted mountains across the water, faded by the fog.
    const rock = new THREE.Color(0xa7a497);
    const snow = new THREE.Color(0xf3f5f5);
    for (let i = 0; i < 22; i += 1) {
      const angle = Math.PI * 0.85 + (i / 21) * Math.PI * 0.95 + (hashUnit(`m${i}a`) - 0.5) * 0.08;
      const distance = landRadius + 115 + hashUnit(`m${i}d`) * 55;
      const peak = 10 + hashUnit(`m${i}h`) * 18;
      const radius = 11 + hashUnit(`m${i}r`) * 10;
      const geometry = new THREE.IcosahedronGeometry(1, 2);
      const positions = geometry.attributes.position;
      for (let v = 0; v < positions.count; v += 1) {
        const px = positions.getX(v);
        const py = positions.getY(v);
        const pz = positions.getZ(v);
        const bump = 0.82 + valueNoise(px * 2.2 + i, pz * 2.2, 'ridge') * 0.36;
        positions.setXYZ(v, px * radius * bump, Math.max(0, py) * peak * bump, pz * radius * bump);
      }
      geometry.computeVertexNormals();
      paintVertices(geometry, (color, _x, y) => {
        const t = y / peak;
        color.set(0x86a383).lerp(rock, Math.min(1, t * 1.6));
        if (peak > 20 && t > 0.72) color.lerp(snow, Math.min(1, (t - 0.72) * 5));
      });
      const mountain = mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), { x: Math.cos(angle) * distance, y: -0.5, z: Math.sin(angle) * distance, shadow: false });
      mountain.rotation.y = hashUnit(`m${i}y`) * Math.PI;
      mountain.receiveShadow = false;
      scene.add(mountain);
    }
    // Clouds drifting over the far water, behind the island, so they never cover a city.
    const cloudMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, flatShading: true });
    animated.cloudMaterial = cloudMaterial;
    for (let i = 0; i < 7; i += 1) {
      const cloud = new THREE.Group();
      const puffs = 3 + Math.floor(hashUnit(`c${i}n`) * 3);
      for (let p = 0; p < puffs; p += 1) {
        const r = 2.6 + hashUnit(`c${i}p${p}`) * 2.4;
        const puff = mesh(new THREE.IcosahedronGeometry(r, 1), cloudMaterial, { x: (p - puffs / 2) * 2.8, y: hashUnit(`c${i}y${p}`) * 1.2, z: (hashUnit(`c${i}z${p}`) - 0.5) * 2.5, shadow: false });
        puff.scale.y = 0.62;
        puff.receiveShadow = false;
        cloud.add(puff);
      }
      cloud.userData = { angle: Math.PI * (0.95 + (i / 6) * 0.6) + (hashUnit(`c${i}a`) - 0.5) * 0.1, distance: landRadius + 34 + hashUnit(`c${i}d`) * 60, height: 24 + hashUnit(`c${i}h`) * 10, speed: 0.00002 + hashUnit(`c${i}s`) * 0.00002, phase: hashUnit(`c${i}f`) * Math.PI * 2 };
      scene.add(cloud);
      animated.clouds.push(cloud);
    }
    placeClouds(0);
    // Keep the sun's shadow map on the land so shadows stay crisp.
    const reach = landRadius + 6;
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    sun.shadow.camera.updateProjectionMatrix();
    return landRadius;
  }

  function placeClouds(time) {
    for (const cloud of animated.clouds) {
      const { angle, distance, height, speed, phase } = cloud.userData;
      const a = angle + Math.sin(time * speed + phase) * 0.08;
      cloud.position.set(Math.cos(a) * distance, height, Math.sin(a) * distance);
      cloud.rotation.y = -a;
    }
  }

  const lampPlacements = [];
  function streetLamp(x, z, y = 0) {
    lampPlacements.push([x, z, y]);
  }
  function placeLamps() {
    if (lampPlacements.length === 0) return;
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.07, 1.6, 6), standard(0x3f4844, { roughness: 0.6, metalness: 0.4 }), lampPlacements.length);
    const arms = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 0.05, 0.06), standard(0x3f4844, { roughness: 0.6, metalness: 0.4 }), lampPlacements.length);
    const bulbMaterial = standard(0xfff3d6, { emissive: new THREE.Color(0xffd27a), emissiveIntensity: sky.lamps ? 1.8 : 0 });
    lampMaterials.push(bulbMaterial);
    const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.14, 10, 8), bulbMaterial, lampPlacements.length);
    // A warm pool of light on the ground under each lamp, shown only when the lamps are on.
    const falloff = canvasTexture(doc, 64, 64, (ctx, w, h) => {
      const gradient = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gradient.addColorStop(0, '#ffffff');
      gradient.addColorStop(0.45, '#6b6b6b');
      gradient.addColorStop(1, '#000000');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, w, h);
    });
    const poolMaterial = new THREE.MeshBasicMaterial({ color: 0xffc46a, map: falloff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    animated.poolMaterial = poolMaterial;
    const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(3.4, 3.4).rotateX(-Math.PI / 2), poolMaterial, lampPlacements.length);
    const matrix = new THREE.Matrix4();
    lampPlacements.forEach(([x, z, y], index) => {
      poles.setMatrixAt(index, matrix.makeTranslation(x, y + 0.8, z));
      arms.setMatrixAt(index, matrix.makeTranslation(x + 0.18, y + 1.58, z));
      bulbs.setMatrixAt(index, matrix.makeTranslation(x + 0.36, y + 1.5, z));
      pools.setMatrixAt(index, matrix.makeTranslation(x + 0.36, y + 0.07, z));
    });
    poles.castShadow = true;
    pools.renderOrder = 1;
    scene.add(poles, arms, bulbs, pools);
    applyLampPools();
    lampPlacements.length = 0;
  }
  function applyLampPools() {
    if (animated.poolMaterial) animated.poolMaterial.opacity = sky.lamps ? Math.min(0.55, 0.15 + sky.glow * 0.16) : 0;
  }

  /** Trees and lamps along a road, kept off the plaza and the city plates. */
  function avenue(from, to, keepOut) {
    const length = from.distanceTo(to);
    const dir = to.clone().sub(from).normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    for (let d = 3; d < length - 2; d += 4.2) {
      const point = from.clone().addScaledVector(dir, d);
      if (keepOut(point)) continue;
      const index = Math.round(d / 4.2);
      for (const sign of [-1, 1]) {
        const at = point.clone().addScaledVector(side, sign * 1.9);
        if (index % 3 === 0 && sign === 1) streetLamp(at.x, at.z);
        else tree(at.x, at.z, 0.55 + hashUnit(`${from.x}${d}${sign}`) * 0.2);
      }
    }
  }

  /** Groves and fields between the cities; scenery only (no houses, which could read as engagements). */
  function countryside(landRadius, cities, roads) {
    const blocked = (x, z, margin) => {
      if (Math.hypot(x, z) < PLAZA_RADIUS + 8) return true;
      if (Math.hypot(x, z) > landRadius - 4) return true;
      if (cities.some((city) => Math.hypot(x - city.x, z - city.z) < city.size * 0.8 + margin)) return true;
      return roads.some(([a, b]) => {
        const ab = b.clone().sub(a);
        const t = Math.max(0, Math.min(1, new THREE.Vector3(x, 0, z).sub(a).dot(ab) / ab.lengthSq()));
        return a.clone().addScaledVector(ab, t).distanceTo(new THREE.Vector3(x, 0, z)) < margin;
      });
    };
    let groves = 0;
    for (let i = 0; i < 90 && groves < 26; i += 1) {
      const angle = hashUnit(`grove${i}a`) * Math.PI * 2;
      const radius = PLAZA_RADIUS + 10 + hashUnit(`grove${i}r`) * (landRadius - PLAZA_RADIUS - 14);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (blocked(x, z, 4)) continue;
      groves += 1;
      if (hashUnit(`grove${i}k`) > 0.7) {
        // A field: a flat patch in a crop colour.
        const field = mesh(new THREE.PlaneGeometry(6 + hashUnit(`f${i}w`) * 5, 4 + hashUnit(`f${i}h`) * 4), new THREE.MeshLambertMaterial({ color: hashUnit(`f${i}c`) > 0.5 ? 0xe7dca0 : 0xbfd69b }), { x, y: 0.02, z, shadow: false });
        field.rotation.set(-Math.PI / 2, 0, hashUnit(`f${i}r`) * Math.PI);
        scene.add(field);
        continue;
      }
      const count = 4 + Math.floor(hashUnit(`grove${i}n`) * 6);
      for (let t = 0; t < count; t += 1) {
        const a = hashUnit(`grove${i}t${t}a`) * Math.PI * 2;
        const r = hashUnit(`grove${i}t${t}r`) * 3.2;
        tree(x + Math.cos(a) * r, z + Math.sin(a) * r, 0.6 + hashUnit(`grove${i}t${t}s`) * 0.5);
      }
    }
  }

  function applySky() {
    sky = skyAt(new Date().getHours(), skyMode);
    scene.background?.dispose?.();
    scene.background = skyTexture(sky);
    scene.fog.color.setHex(sky.fog);
    sun.color.setHex(sky.sun);
    sun.intensity = sky.sunIntensity;
    hemisphere.intensity = sky.hemi;
    renderer.toneMappingExposure = sky.exposure;
    for (const material of litMaterials) if (!highlightedMaterials.has(material)) material.emissiveIntensity = sky.glow;
    for (const material of lampMaterials) material.emissiveIntensity = sky.lamps ? 1.8 : 0;
    applyLampPools();
    animated.cloudMaterial?.color.set(sky.phase === 'night' ? 0x5a6782 : sky.phase === 'dusk' ? 0xf4d6c6 : 0xffffff);
  }
  const highlightedMaterials = new Set();

  // --- plaza ---------------------------------------------------------------
  function buildPlaza(rows, rowItems, waitingOf, now, { state = null } = {}) {
    const plaza = new THREE.Group();
    plaza.add(mesh(new THREE.CylinderGeometry(PLAZA_RADIUS + 2.2, PLAZA_RADIUS + 2.6, 0.3, 64), standard(0x9fbf9d, { roughness: 1 }), { y: 0.15 }));
    plaza.add(mesh(new THREE.CylinderGeometry(PLAZA_RADIUS, PLAZA_RADIUS + 0.4, 0.7, 64), standard(0xf3efe6, { roughness: 0.9 }), { y: 0.35 }));
    plaza.add(mesh(new THREE.TorusGeometry(PLAZA_RADIUS - 0.3, 0.08, 6, 64), standard(0xd8cfbd), { y: 0.72 }));
    plaza.children[2].rotation.x = Math.PI / 2;
    const paving = mesh(new THREE.CircleGeometry(PLAZA_RADIUS - 0.05, 64), standard(0xffffff, { map: pavingTexture(), roughness: 0.95 }), { y: 0.705, shadow: false });
    paving.rotation.x = -Math.PI / 2;
    plaza.add(paving);
    if (rows.length !== 1) {
      // A fountain in the middle of the plaza (scenery; the kinds of judgment stand around it).
      plaza.add(mesh(new THREE.CylinderGeometry(1.5, 1.7, 0.45, 32), standard(0xd9d1c1), { y: 0.92 }));
      const pool = mesh(new THREE.CircleGeometry(1.3, 32), standard(0x9fd0de, { roughness: 0.2, metalness: 0.1 }), { y: 1.15, shadow: false });
      pool.rotation.x = -Math.PI / 2;
      plaza.add(pool);
      plaza.add(mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.9, 12), standard(0xd9d1c1), { y: 1.5 }));
      const jet = mesh(new THREE.CylinderGeometry(0.05, 0.16, 1.2, 10), new THREE.MeshBasicMaterial({ color: 0xe8f6fb, transparent: true, opacity: 0.7 }), { y: 2.5, shadow: false });
      plaza.add(jet);
      animated.jets.push(jet);
    }
    scene.add(plaza);
    register(plaza, { kind: 'plaza' });
    // The name says when the judgments are not there to stand (未接続), so an empty plaza is not read as zero.
    const plazaLabel = addLabel(state ? `広場（判断：${state}）` : '広場（判断）', new THREE.Vector3(0, 0.8, PLAZA_RADIUS + 2.8), 'is-plaza', { priority: LABEL_PRIORITY.plaza, owner: plaza });
    // The name is a way in too, as a city's name is: pressing it opens what the plaza is.
    plazaLabel.node.classList.add('is-enterable');
    plazaLabel.node.title = '広場が何かを見る';
    plazaLabel.node.setAttribute('data-enter', '広場を見る');
    plazaLabel.node.addEventListener('click', () => {
      select(plaza);
      onPick(plaza.userData, new THREE.Vector3(0, 0, 0));
    });
    for (let i = 0; i < 10; i += 1) {
      const angle = (i / 10) * Math.PI * 2 + 0.3;
      tree(Math.cos(angle) * (PLAZA_RADIUS + 1.3), Math.sin(angle) * (PLAZA_RADIUS + 1.3), 0.7);
    }
    rows.forEach((row, index) => {
      const angle = (index / Math.max(rows.length, 1)) * Math.PI * 2 - Math.PI / 2;
      const r = rows.length === 1 ? 0 : PLAZA_RADIUS * 0.56;
      const total = row.counts.continued + row.counts.returned;
      const height = 1.6 + Math.log2(1 + total) * 1.7;
      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;
      const recent = Number.isFinite(Date.parse(row.latest_recorded_at)) && now - Date.parse(row.latest_recorded_at) < RECENT_MS;
      const group = new THREE.Group();
      group.position.set(x, 0.7, z);
      const color = STATE_COLORS[row.state] ?? 0x929b95;
      group.add(mesh(new THREE.BoxGeometry(2.7, 0.25, 2.7), standard(0xe6ded0), { y: 0.12 }));
      const wall = new THREE.Color(color);
      const body = block(2.1, height, 2.1, { style: 'civic', wall, lit: recent, roof: 0xd9d3c6 });
      body.position.y += 0.25;
      group.add(body);
      group.add(mesh(new THREE.BoxGeometry(2.3, 0.14, 2.3), standard(0xf3efe6), { y: 0.25 + height + 0.07 }));
      const cap = block(1.4, 0.56, 1.4, { style: 'civic', wall, lit: recent, roof: 0xd9d3c6 });
      cap.position.y += 0.25 + height + 0.14;
      group.add(cap);
      scene.add(group);
      register(group, { kind: 'judgment', row, items: rowItems.get(row.key) ?? [] });
      const top = 0.7 + 0.25 + height + 0.7;
      markers.plaza.set(row.key, new THREE.Vector3(x, top, z));
      const waiting = waitingOf(row);
      if (waiting > 0) {
        const beam = mesh(new THREE.CylinderGeometry(0.22, 0.22, 16, 12), new THREE.MeshBasicMaterial({ color: 0xd92335, transparent: true, opacity: 0.55 }), { x, y: top + 8, z, shadow: false });
        scene.add(beam);
        beacons.push(beam);
      }
      if (row.counts.corrected_or_reverted > 0) {
        scene.add(mesh(new THREE.BoxGeometry(0.08, 1.4, 0.08), standard(0x1e2822), { x, y: top + 0.7, z }));
        scene.add(mesh(new THREE.BoxGeometry(0.9, 0.55, 0.06), standard(0xd92335, { emissive: new THREE.Color(0x5a0b13) }), { x: x + 0.48, y: top + 1.1, z }));
      }
      if (recent) {
        const ring = mesh(new THREE.RingGeometry(1.7, 1.95, 40), new THREE.MeshBasicMaterial({ color: 0xffc867, transparent: true, opacity: 0.6, side: THREE.DoubleSide }), { x, y: 0.74, z, shadow: false });
        ring.rotation.x = -Math.PI / 2;
        scene.add(ring);
        glows.push(ring);
      }
      const stateText = row.state === 'returned' && waiting === 0 ? '戻した・会話で先に進んだ' : STATE_LABELS[row.state] ?? row.state;
      addLabel(`${rowLabel(row)}・${stateText}`, new THREE.Vector3(x, top + 0.2, z), `is-judgment is-${row.state}${waiting > 0 ? ' is-waiting' : ''}`, { minZoom: 1.6, priority: waiting > 0 ? LABEL_PRIORITY.plaza : LABEL_PRIORITY.judgment, owner: group });
    });
  }

  // --- cities ----------------------------------------------------------------
  // The form says the business's kind; the height and the lit windows say its last 30 days.  Everything
  // else on a building (podium, cornice, roof plant, portico) is detail and means nothing on its own.
  function rooftopPlant(group, y, span, options) {
    const metal = standard(0xb7bcbc, { roughness: 0.6, metalness: 0.3, ...options });
    group.add(mesh(new THREE.BoxGeometry(span * 0.32, 0.32, span * 0.22), metal, { x: -span * 0.18, y: y + 0.16, z: span * 0.12 }));
    group.add(mesh(new THREE.BoxGeometry(span * 0.18, 0.24, span * 0.18), metal, { x: span * 0.22, y: y + 0.12, z: -span * 0.2 }));
    group.add(mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.5, 12), standard(0xd8d4ca, options), { x: span * 0.24, y: y + 0.25, z: span * 0.2 }));
  }

  function landmark(form, color, height, status, active = true) {
    const group = new THREE.Group();
    const phase = statusPhase(status);
    const concept = phase === 'concept';
    // Windows are lit only when something happened in the last 30 days.
    const lit = !concept && active;
    const tone = phase === 'maintenance' ? muted(color, 0.55) : new THREE.Color(color);
    const options = concept ? { transparent: true, opacity: 0.38 } : {};
    const stone = phase === 'maintenance' ? muted(0xe7e2d6, 0.3) : new THREE.Color(0xe7e2d6);
    const at = (object, y) => {
      object.position.y += y;
      group.add(object);
      return object;
    };
    if (form === 'tower') {
      // A glass tower on a stone podium, set back once, with a crown and a mast (total height × 1.45).
      const podium = Math.min(1.1, height * 0.2);
      at(block(3.8, podium, 3.8, { style: 'office', wall: stone, lit, roof: 0xcfcac0, ...options }), 0);
      at(block(3, height - podium, 3, { style: 'glass', wall: tone, lit, roof: 0xd5d8d6, roughness: 0.3, ...options }), podium);
      at(block(2.2, height * 0.45, 2.2, { style: 'glass', wall: tone, lit, roof: 0xd5d8d6, roughness: 0.3, ...options }), height);
      group.add(mesh(new THREE.BoxGeometry(2.45, 0.16, 2.45), standard(0xf1f1ee, options), { y: height * 1.45 + 0.08 }));
      group.add(mesh(new THREE.BoxGeometry(3.15, 0.12, 3.15), standard(0xf1f1ee, options), { y: height + 0.06 }));
      rooftopPlant(group, height + 0.12, 3, options);
      group.add(mesh(new THREE.CylinderGeometry(0.04, 0.07, 1.6, 6), standard(0x5a6460, { metalness: 0.5, roughness: 0.4 }), { y: height * 1.45 + 0.96 }));
      group.add(mesh(new THREE.SphereGeometry(0.09, 8, 6), standard(0xffffff, { emissive: new THREE.Color(0xffffff), emissiveIntensity: 0.4 }), { y: height * 1.45 + 1.8 }));
    } else if (form === 'hall') {
      // A brick hall with a pitched roof in the kind's colour and a columned entrance.
      const bodyHeight = height * 0.55;
      const wall = new THREE.Color(0xf0e6d6).lerp(tone, 0.28);
      at(block(4.4, bodyHeight, 3, { style: 'brick', wall, lit, roof: 0x9b8f80, ...options }), 0);
      group.add(mesh(new THREE.BoxGeometry(4.6, 0.14, 3.2), standard(0xf5f1e8, options), { y: bodyHeight + 0.07 }));
      const roof = mesh(gableRoof(3.2, 4.6, 1.45), standard(tone.clone().multiplyScalar(0.82), { roughness: 0.75, ...options }), { y: bodyHeight + 0.14 });
      roof.rotation.y = Math.PI / 2;
      group.add(roof);
      group.add(mesh(new THREE.BoxGeometry(0.42, 0.9, 0.42), standard(0x9c7a62, options), { x: 1.2, y: bodyHeight + 0.9, z: -0.6 }));
      // Portico on the side that faces the default camera.
      const columnHeight = Math.max(0.9, bodyHeight * 0.72);
      group.add(mesh(new THREE.BoxGeometry(3, 0.16, 1.1), standard(0xebe5d9, options), { y: 0.08, z: 2.05 }));
      for (let c = 0; c < 4; c += 1) group.add(mesh(new THREE.CylinderGeometry(0.11, 0.13, columnHeight, 10), standard(0xf7f4ee, options), { x: -1.2 + c * 0.8, y: 0.16 + columnHeight / 2, z: 2.25 }));
      const pediment = mesh(gableRoof(3.1, 1.1, 0.55), standard(0xf7f4ee, options), { y: 0.16 + columnHeight, z: 2.05 });
      group.add(pediment);
      group.add(mesh(new THREE.BoxGeometry(0.7, Math.min(1.1, columnHeight * 0.8), 0.06), standard(0x6e5442, options), { y: 0.16 + Math.min(1.1, columnHeight * 0.8) / 2, z: 1.52 }));
    } else if (form === 'dome') {
      // A research hall: a windowed drum under a faceted dome with a lantern, and a low wing.
      const drumHeight = height * 0.5;
      const drum = mesh(new THREE.CylinderGeometry(1.9, 2.05, drumHeight, 32, 1, true), facadeMaterial('research', tone, lit, 2 * Math.PI * 1.9, drumHeight, options), { y: drumHeight / 2 });
      group.add(drum);
      group.add(mesh(new THREE.TorusGeometry(2.0, 0.12, 6, 40).rotateX(Math.PI / 2), standard(0xf3f1ea, options), { y: drumHeight }));
      group.add(mesh(new THREE.SphereGeometry(1.95, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2), standard(0xeef2f4, { roughness: 0.28, metalness: 0.25, flatShading: true, ...options }), { y: drumHeight }));
      group.add(mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.5, 12), standard(0xf3f1ea, options), { y: drumHeight + 1.95 + 0.2 }));
      group.add(mesh(new THREE.ConeGeometry(0.42, 0.45, 12), standard(tone.clone().multiplyScalar(0.85), options), { y: drumHeight + 1.95 + 0.67 }));
      const wing = at(block(2.4, Math.max(0.9, drumHeight * 0.45), 1.5, { style: 'office', wall: stone, lit, roof: 0xcfcac0, ...options }), 0);
      wing.position.set(-1.9, wing.position.y, 1.2);
    } else {
      // An office: a main block and a lower wing, with a parapet and roof plant.
      const mainHeight = height * 0.75;
      const wall = new THREE.Color(0xeeeae2).lerp(tone, 0.35);
      at(block(3.6, mainHeight, 2.8, { style: 'office', wall, lit, roof: 0xc4c0b6, ...options }), 0);
      group.add(mesh(new THREE.BoxGeometry(3.72, 0.16, 2.92), standard(0xf3f1ec, options), { y: mainHeight + 0.08 }));
      rooftopPlant(group, mainHeight + 0.16, 2.8, options);
      const wing = at(block(1.9, Math.max(0.8, mainHeight * 0.5), 2.1, { style: 'office', wall: stone, lit, roof: 0xc4c0b6, ...options }), 0);
      wing.position.set(1.95, wing.position.y, 1.0);
    }
    if (concept) {
      // Scaffold outline: a business that is still a concept.
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(3.2, height * 1.2, 3.2)), new THREE.LineBasicMaterial({ color: 0x46524a }));
      outline.position.y = height * 0.6;
      group.add(outline);
    }
    return group;
  }

  const HOUSE_WALLS = [0xf4efe4, 0xefe6d6, 0xf2ece6, 0xe9e4d6];
  function house(engagement, color) {
    const group = new THREE.Group();
    const status = engagement.status;
    const phase = statusPhase(status);
    if (phase === 'finished') {
      // A finished engagement becomes a small memorial park: a lawn edged by hedges, a stone, a bench.
      group.add(mesh(new THREE.BoxGeometry(1.9, 0.14, 1.9), standard(0xa6c796, { roughness: 1 }), { y: 0.07 }));
      const hedge = standard(0x6f9a68, { roughness: 1 });
      for (const [hx, hz, hw, hd] of [[0, -0.88, 1.9, 0.16], [-0.88, 0, 0.16, 1.9], [0.88, 0.35, 0.16, 1.2]]) group.add(mesh(new THREE.BoxGeometry(hw, 0.26, hd), hedge, { x: hx, y: 0.24, z: hz }));
      group.add(mesh(new THREE.BoxGeometry(0.5, 0.12, 0.5), standard(0xcfc8b8), { y: 0.2 }));
      group.add(mesh(new THREE.BoxGeometry(0.24, 0.85, 0.24), standard(0xdcd5c6), { y: 0.68 }));
      group.add(mesh(new THREE.ConeGeometry(0.18, 0.24, 4).rotateY(Math.PI / 4), standard(0xdcd5c6), { y: 1.22 }));
      group.add(mesh(new THREE.BoxGeometry(0.7, 0.08, 0.24), standard(0x9a7b5c), { x: 0.2, y: 0.32, z: 0.62 }));
      group.add(mesh(new THREE.IcosahedronGeometry(0.26, 0), standard(0x7fa877, { roughness: 1, flatShading: true }), { x: -0.5, y: 0.34, z: 0.45 }));
      group.userData.finished = true;
      return group;
    }
    // One house per engagement; the roof takes the kind's colour, lit windows mean the engagement is active.
    const h = 0.9 + hashUnit(engagement.id) * 1.1;
    const wall = phase === 'maintenance' ? muted(color, 0.6) : new THREE.Color(HOUSE_WALLS[Math.floor(hashUnit(`${engagement.id}w`) * HOUSE_WALLS.length)]);
    const turned = hashUnit(`${engagement.id}r`) > 0.5;
    group.add(block(1.6, h, 1.4, { style: 'house', wall, lit: phase === 'active', roof: 0xb9b2a5 }));
    const roofColor = phase === 'maintenance' ? muted(color, 0.6) : new THREE.Color(color).multiplyScalar(0.9);
    const roof = mesh(gableRoof(turned ? 1.4 : 1.6, turned ? 1.6 : 1.4, 0.8).scale(1.08, 1, 1.08), standard(roofColor, { roughness: 0.7 }), { y: h });
    roof.rotation.y = turned ? Math.PI / 2 : 0;
    group.add(roof);
    group.add(mesh(new THREE.BoxGeometry(0.22, 0.55, 0.22), standard(0x9c7a62), { x: 0.42, y: h + 0.45, z: -0.25 }));
    group.add(mesh(new THREE.BoxGeometry(0.34, 0.58, 0.05), standard(0x7a5a43), { y: 0.29, z: 0.72 }));
    group.add(mesh(new THREE.BoxGeometry(0.52, 0.05, 0.22), standard(0xe2ddd2), { y: 0.62, z: 0.8 }));
    return group;
  }

  function judgmentHall(judgments) {
    const group = new THREE.Group();
    const waiting = judgments.some((entry) => isWaiting(entry.item));
    const returned = judgments.some((entry) => entry.item?.section === 'needs_human');
    const blocked = judgments.some((entry) => entry.item?.section === 'blocked');
    const color = waiting || returned ? 0xd92335 : blocked ? 0xc99a3a : 0x087d62;
    const h = 1 + Math.log2(1 + judgments.length) * 0.9;
    group.add(mesh(new THREE.CylinderGeometry(1, 1.15, 0.3, 20), standard(0xe6ded0), { y: 0.15 }));
    group.add(mesh(new THREE.CylinderGeometry(0.75, 0.8, h, 16), standard(waiting || returned ? muted(color, 0.25) : new THREE.Color(0xf4f1ea)), { y: 0.3 + h / 2 }));
    group.add(mesh(new THREE.ConeGeometry(1.05, 0.9, 16), standard(color), { y: 0.3 + h + 0.45 }));
    group.userData.top = 0.3 + h + 0.9;
    group.userData.waiting = waiting;
    return group;
  }

  const markers = { cities: new Map(), plaza: new Map() };
  /** code → { city (layout), group, label } */
  const cityIndex = new Map();
  function buildCities({ cities, sectors, extent }, judgmentsByBusiness = new Map(), reserve = []) {
    fitExtent(extent);
    const landRadius = buildTerrain(extent);
    const roads = [];
    const keepOut = (point) => Math.hypot(point.x, point.z) < PLAZA_RADIUS + 5
      || cities.some((city) => Math.hypot(point.x - city.x, point.z - city.z) < city.size * 0.62 + 1.2);
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * Math.PI * 2;
      road(new THREE.Vector3(Math.cos(angle) * (PLAZA_RADIUS + 4), 0, Math.sin(angle) * (PLAZA_RADIUS + 4)), new THREE.Vector3(Math.cos(angle + Math.PI / 6) * (PLAZA_RADIUS + 4), 0, Math.sin(angle + Math.PI / 6) * (PLAZA_RADIUS + 4)), 1.5);
    }
    for (const city of cities) {
      const { business, size, x, z, kind } = city;
      const entry = kindEntry(kind);
      const color = kindColor(kind);
      const start = new THREE.Vector3(x, 0, z).setLength(PLAZA_RADIUS + 4);
      road(start, new THREE.Vector3(x, 0, z));
      roads.push([start, new THREE.Vector3(x, 0, z)]);
      avenue(start, new THREE.Vector3(x, 0, z), keepOut);
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      // A city block: a curb step, a paved block in a hint of the kind's colour, lamps on its corners.
      group.add(mesh(roundedPlate(size + 0.9, size + 0.9, 0.18, 2.0), standard(0xcfc9bb, { roughness: 1 })));
      const plateColor = new THREE.Color(0xf3f1ea).lerp(new THREE.Color(color), 0.08);
      group.add(mesh(roundedPlate(size, size, 0.45, 1.6), standard(plateColor, { roughness: 0.95 })));
      for (const [cx, cz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) streetLamp(x + cx * (size / 2 - 0.9), z + cz * (size / 2 - 0.9), 0.45);
      const measures = cityMeasures(business, { isFinished, judgments: judgmentsByBusiness.get(business.code) ?? [] });
      const towerHeight = measures.towerHeight;
      group.add(landmark(entry.form, color, towerHeight, business.status, measures.lit));
      scene.add(group);
      register(group, { kind: 'city', business });
      const top = entry.form === 'tower' ? towerHeight * 1.45 + 1.8 : towerHeight + 1;
      markers.cities.set(business.code, new THREE.Vector3(x, top, z));
      cityIndex.set(business.code, { city, group, label: null });
      const cityLabel = addLabel(statusPhase(business.status) === 'concept' ? `${business.name}（${statusText(business.status)}）` : business.name, new THREE.Vector3(x, top, z), 'is-city', { priority: LABEL_PRIORITY.city, owner: group });
      cityLabel.node.style.borderColor = `${entry.color}80`;
      // The name is a way in too (AC-20): pressing it enters the district, as pressing the city does.
      cityLabel.node.classList.add('is-enterable');
      cityLabel.node.title = `${business.name}の区画に入る`;
      cityLabel.node.addEventListener('click', () => {
        select(group);
        onPick(group.userData, new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3()));
      });
      cityIndex.get(business.code).label = cityLabel;
      cityLabel.business = business;
      const n = business.engagements.length;
      const step = 2.5;
      const { cols, cells } = districtLots(n, step);
      cells.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
      business.engagements.forEach((engagement, index) => {
        const [cx, cz] = cells[index % cells.length];
        const lot = house(engagement, color);
        const finished = lot.userData.finished === true;
        lot.position.set(x + cx * (size / (cols * step + 2)), 0.45, z + cz * (size / (cols * step + 2)));
        scene.add(lot);
        register(lot, { kind: 'engagement', engagement, business, finished });
        const label = addLabel(finished ? `${engagement.name}（${statusText(engagement.status)}）` : engagement.name, new THREE.Vector3(lot.position.x, 2.6, lot.position.z), `is-engagement${finished ? ' is-finished' : ''}`, { minZoom: 3.4, priority: LABEL_PRIORITY.engagement, owner: lot });
        label.business = business;
      });
      const judgments = judgmentsByBusiness.get(business.code) ?? [];
      if (judgments.length > 0) {
        const hall = judgmentHall(judgments);
        hall.position.set(x + size * 0.34, 0.45, z - size * 0.34);
        scene.add(hall);
        register(hall, { kind: 'cityJudgments', business, judgments });
        const top = 0.45 + hall.userData.top;
        if (hall.userData.waiting) {
          const beam = mesh(new THREE.CylinderGeometry(0.22, 0.22, 16, 12), new THREE.MeshBasicMaterial({ color: 0xd92335, transparent: true, opacity: 0.55 }), { x: hall.position.x, y: top + 8, z: hall.position.z, shadow: false });
          scene.add(beam);
          beacons.push(beam);
        }
        const hallLabel = addLabel(`判断 ${judgments.length}件`, new THREE.Vector3(hall.position.x, top + 0.2, hall.position.z), `is-hall${hall.userData.waiting ? ' is-waiting' : ''}`, { minZoom: 1.3, priority: LABEL_PRIORITY.judgment, owner: hall });
        hallLabel.business = business;
      }
      const treeCount = 2 + Math.floor(hashUnit(business.id) * 3);
      for (let t = 0; t < treeCount; t += 1) {
        const a = hashUnit(`${business.id}${t}`) * Math.PI * 2;
        tree(x + Math.cos(a) * size * 0.42, z + Math.sin(a) * size * 0.42, 0.8, 0.45);
      }
    }
    // `reserve`: places another layer stands on (the agents' headquarters), kept clear of groves.
    countryside(landRadius, [...cities, ...reserve], roads);
    plantTrees();
    placeLamps();
    for (const { kind, angle } of sectors) {
      // A kind with no registered name would print its raw key (e.g. 'other') on the ground: leave it unlabelled.
      if (kind != null && !hasKind(kind)) continue;
      addLabel(kindEntry(kind).label, new THREE.Vector3(Math.cos(angle) * 21, 0.2, Math.sin(angle) * 21), 'is-sector', { priority: LABEL_PRIORITY.sector });
    }
  }

  // --- AI agents (story-world-agents-step1-v1) --------------------------------------------------------
  const agentPins = new Map();
  let agentCluster = null;
  function agentLocation() {
    const group = new THREE.Group();
    const points = [];
    for (let i = 0; i <= 48; i += 1) {
      const angle = (i / 48) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(angle) * 0.75, 0.06, Math.sin(angle) * 0.75));
    }
    const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color: 0x6b7280, dashSize: 0.18, gapSize: 0.12 }));
    ring.computeLineDistances();
    group.add(ring);
    return { group, ring };
  }

  function updateAgentPin(label) {
    const { agent, name, mark, ring, node } = label;
    const look = WORLD_AGENT_LOOKS[agent.look];
    if (label.look) node.classList.remove(`is-${label.look}`);
    node.classList.add(`is-${agent.look}`);
    node.classList.toggle('is-caution', agent.caution);
    mark.textContent = look.badge ?? '';
    name.textContent = look.badge ? `${agent.name}・${look.label}` : agent.name;
    node.setAttribute('aria-label', `${agent.name}・${worldAgentStateText(agent)}`);
    ring.visible = agent.look === 'stale' || agent.look === 'unconfirmed' || agent.caution;
    label.look = agent.look;
    label.size = null;
  }

  /** Draws the agents at the places `placeWorldAgents` gave, and the common headquarters they share. */
  function buildAgents({ placed, hq }) {
    if (hq) {
      const zone = new THREE.Group();
      zone.position.set(hq.x, 0, hq.z);
      zone.rotation.y = -hq.angle + Math.PI / 2;
      zone.add(mesh(roundedPlate(hq.width + 0.8, hq.depth + 0.8, 0.16, 1.2), standard(0xc9c4b6, { roughness: 1 })));
      zone.add(mesh(roundedPlate(hq.width, hq.depth, 0.32, 1), standard(0xe6e2d6, { roughness: 0.95 })));
      scene.add(zone);
      register(zone, { kind: 'agentHq' });
      // The exceptions at the headquarters are counted on its name too, so a hidden overlapping name never hides one.
      const here = placed.filter((place) => place.zone === 'hq').map((place) => place.agent);
      const exceptions = [['needs_you', '要決裁'], ['blocked', '停止']].map(([look, word]) => [word, here.filter((agent) => agent.look === look).length]).filter(([, count]) => count > 0);
      const label = addLabel(`共通本部（AI・Orca投影）${exceptions.map(([word, count]) => `・${word} ${count}`).join('')}`, new THREE.Vector3(hq.x, 0.6, hq.z + hq.depth / 2 + 1), `is-agent-hq${exceptions.length ? ' has-exception' : ''}`, { priority: exceptions.length ? LABEL_PRIORITY.plaza : LABEL_PRIORITY.sector, owner: zone });
      label.node.classList.add('is-enterable');
      label.node.title = '共通本部のAIを見る';
      label.node.addEventListener('click', () => onPick({ kind: 'agentHq' }, new THREE.Vector3(hq.x, 0, hq.z)));
    }
    if (placed.length > 0) {
      const actionable = placed.filter(({ agent }) => WORLD_AGENT_LOOKS[agent.look].badge).length;
      agentCluster = el(doc, 'button', {
        className: `bb-world-agent-cluster${actionable ? ' has-exception' : ''}`,
        text: `AI ${placed.length}体・要対応 ${actionable}件`,
        attrs: { type: 'button' },
      });
      agentCluster.addEventListener('click', () => onPick({ kind: 'agentCluster' }));
      labelsLayer.append(agentCluster);
    }
    for (const { agent, x, z, zone } of placed) {
      const { group, ring } = agentLocation();
      group.position.set(x, zone === 'hq' ? 0.32 : 0, z);
      group.userData = { kind: 'agent', agent };
      scene.add(group);
      const node = el(doc, 'button', { className: 'bb-world-label is-agent', attrs: { type: 'button', 'aria-pressed': 'false' } });
      const badge = el(doc, 'span', { className: 'bb-world-agent-badge' });
      const mark = el(doc, 'span', { className: 'bb-world-agent-mark', attrs: { 'aria-hidden': 'true' } });
      const name = el(doc, 'span', { className: 'bb-world-agent-name' });
      badge.append(worldAgentAvatar(doc, agent), mark);
      node.append(badge, name);
      const label = addLabel('', new THREE.Vector3(x, 1.8, z), '', { node, owner: group });
      Object.assign(label, { agent, name, mark, ring });
      agentPins.set(agent.id, label);
      updateAgentPin(label);
      node.addEventListener('click', () => onPick(group.userData));
    }
  }

  /**
   * The agents arriving after the world was drawn (their read is optional and never holds the world back):
   * the headquarters' ground is cleared of trees and the view is fitted to reach it, then they are drawn.
   */
  function addAgents(places) {
    if (places.hq) clearTrees(places.hq.x, places.hq.z, Math.hypot(places.hq.width, places.hq.depth) / 2 + 1);
    if (places.extent > worldExtent) fitExtent(places.extent);
    buildAgents(places);
  }

  // --- selection & hover -------------------------------------------------
  const selectionRing = mesh(new THREE.RingGeometry(1, 1.035, 96), new THREE.MeshBasicMaterial({ color: 0x087d62, transparent: true, opacity: 0.9, side: THREE.DoubleSide }), { y: 0.08, shadow: false });
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.visible = false;
  scene.add(selectionRing);
  let selected = null;
  let hovered = null;

  /** The name label of a city group, to say "enter" next to it while the pointer is on the city. */
  function labelOfCity(group) {
    if (group?.userData?.kind !== 'city') return null;
    return cityIndex.get(group.userData.business.code)?.label ?? null;
  }

  function setHighlight(group, on) {
    for (const entry of highlightable.get(group) ?? []) {
      if (on) {
        highlightedMaterials.add(entry.material);
        entry.material.emissive.set(0x3d8f74);
        entry.material.emissiveIntensity = 0.35;
      } else {
        highlightedMaterials.delete(entry.material);
        entry.material.emissive.copy(entry.base);
        entry.material.emissiveIntensity = litMaterials.has(entry.material) ? sky.glow : entry.intensity;
      }
    }
  }

  function select(group) {
    selected = group;
    if (!group) {
      selectionRing.visible = false;
      return;
    }
    if (group.userData.kind === 'agent') {
      selectionRing.scale.set(0.8, 0.8, 1);
      selectionRing.position.set(group.position.x, group.position.y + 0.08, group.position.z);
      selectionRing.material.opacity = 0.9;
      selectionRing.visible = true;
      return;
    }
    const box3 = new THREE.Box3().setFromObject(group);
    const sizeVector = box3.getSize(new THREE.Vector3());
    const radius = Math.max(sizeVector.x, sizeVector.z) * 0.62 + 0.4;
    selectionRing.scale.set(radius, radius, 1);
    const ringY = group.userData.kind === 'judgment' ? 0.76 : group.userData.kind === 'site' ? 0.1 : 0.6;
    selectionRing.position.set((box3.min.x + box3.max.x) / 2, ringY, (box3.min.z + box3.max.z) / 2);
    selectionRing.visible = true;
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  function pickAt(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    for (const hit of raycaster.intersectObjects(pickables, true)) {
      let object = hit.object;
      while (object && !pickables.includes(object)) object = object.parent;
      if (object) return object;
    }
    return null;
  }

  let downAt = null;
  let pendingHover = null;
  renderer.domElement.addEventListener('pointerdown', (event) => {
    downAt = { x: event.clientX, y: event.clientY };
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    pendingHover = { x: event.clientX, y: event.clientY };
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    pendingHover = null;
    labelOfCity(hovered)?.node.classList.remove('is-hover');
    if (hovered) setHighlight(hovered, false);
    hovered = null;
  });
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (!downAt || Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 5) return;
    const group = pickAt(event.clientX, event.clientY);
    if (group) {
      select(group);
      const center = new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3());
      onPick(group.userData, center);
    } else {
      select(null);
      onClear();
    }
  });
  renderer.domElement.addEventListener('keydown', (event) => {
    // Escape goes one level up; the view decides what that level is.
    if (event.key === 'Escape' && !event.defaultPrevented) onEscape();
  });

  let flight = null;
  function flyTo(target, zoom) {
    const offset = camera.position.clone().sub(controls.target);
    const to = { target: new THREE.Vector3(target.x, 0, target.z), position: new THREE.Vector3(target.x, 0, target.z).add(offset), zoom };
    if (reducedMotion) {
      controls.target.copy(to.target);
      camera.position.copy(to.position);
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
      return;
    }
    controls.enabled = false;
    flight = { from: { target: controls.target.clone(), position: camera.position.clone(), zoom: camera.zoom }, to, t: 0 };
  }

  function resetView() {
    flyTo(home.target, home.zoom);
  }

  // --- the work inside a city (sites, signs, roads between businesses) -------
  const signTextures = new Map();
  function signTexture(kind) {
    if (!signTextures.has(kind)) {
      signTextures.set(kind, canvasTexture(doc, 64, 64, (ctx, w, h) => {
        ctx.fillStyle = kind === 'unreadable' ? '#8a9096' : '#e3a21a';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 44px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(kind === 'unreadable' ? '…' : '?', w / 2, h / 2 + 2);
      }));
    }
    return signTextures.get(kind);
  }
  /** A small sign on a pole: amber '?' (something cannot be seen) or grey '…' (could not be read). */
  function sign(kind, height = 1.2, boardSize = 0.5) {
    const group = new THREE.Group();
    group.add(mesh(new THREE.CylinderGeometry(0.035, 0.045, height, 6), standard(0x4b524e), { y: height / 2 }));
    const face = new THREE.MeshBasicMaterial({ map: signTexture(kind) });
    const edge = standard(0xf3efe6);
    group.add(mesh(new THREE.BoxGeometry(boardSize, boardSize, 0.06), [edge, edge, edge, edge, face, face], { y: height + boardSize / 2 - 0.05 }));
    return group;
  }

  const citySigns = [];
  /** Signs over the cities from the work summary; a city without one has no gap, or its work is not connected. */
  function setWorkSigns(summaries) {
    for (const post of citySigns.splice(0)) scene.remove(post);
    for (const [code, entry] of cityIndex) {
      const summary = summaries?.[code];
      if (entry.label) entry.label.size = null;
      entry.label?.node.querySelectorAll('.bb-world-badge').forEach((badge) => badge.remove());
      entry.label?.node.querySelectorAll('.bb-world-pulse-chips').forEach((chips) => chips.remove());
      // How the business's work stands, in the record's words (story-world-three-scales-v1): the world's scale.
      const chips = entry.label ? cityPulseChips(doc, cityPulse(summary)) : null;
      if (chips?.children.length) entry.label.node.append(chips);
      const signal = workSign(summary);
      if (!signal) continue;
      const unreadable = signal.kind === 'unreadable';
      const { city } = entry;
      const post = sign(unreadable ? 'unreadable' : 'check', 2.2, 0.9);
      post.position.set(city.x - city.size / 2 + 0.6, 0.45, city.z + city.size / 2 - 0.6);
      scene.add(post);
      citySigns.push(post);
      if (!entry.label) continue;
      // Each sign says what it means in a few words; pressing one opens why and what to do next
      // (story-world-sign-meaning-v1). The rail's entrances are the keyboard way to the same blocks.
      for (const item of workSigns(summary)) {
        const badge = el(doc, 'span', { className: `bb-world-badge ${item.kind === 'unreadable' ? 'is-unreadable' : 'is-check'}${onSign ? ' is-pressable' : ''}`, text: item.text });
        if (onSign) {
          badge.title = 'この札の意味と、次にすることを見る';
          badge.addEventListener('click', (event) => {
            event.stopPropagation();
            onSign(entry.label.business ?? null, code);
          });
        }
        entry.label.node.append(badge);
      }
    }
  }

  const workLayer = { group: null, code: null, labels: [] };
  function clearWork() {
    if (workLayer.group) scene.remove(workLayer.group);
    for (const label of workLayer.labels) {
      label.node.remove();
      const index = labels.indexOf(label);
      if (index !== -1) labels.splice(index, 1);
    }
    workLayer.group = null;
    workLayer.code = null;
    workLayer.labels = [];
  }

  /** An arc between two cities: solid for a recorded relation, dashed for an inferred one. */
  function cityLink(from, to, link) {
    const a = new THREE.Vector3(from.x, 1.2, from.z);
    const b = new THREE.Vector3(to.x, 1.2, to.z);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    mid.y = 4 + a.distanceTo(b) * 0.12;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const material = new THREE.MeshBasicMaterial({ color: link === 'recorded' ? 0x1261ad : 0x7a6a9e, transparent: true, opacity: 0.85, fog: false });
    const group = new THREE.Group();
    if (link === 'recorded') {
      group.add(mesh(new THREE.TubeGeometry(curve, 48, 0.12, 6), material, { shadow: false }));
    } else {
      const segments = 28;
      for (let i = 0; i < segments; i += 2) {
        const piece = new THREE.CatmullRomCurve3([curve.getPoint(i / segments), curve.getPoint((i + 0.5) / segments), curve.getPoint((i + 1) / segments)]);
        group.add(mesh(new THREE.TubeGeometry(piece, 4, 0.1, 6), material, { shadow: false }));
      }
    }
    return { group, mid: curve.getPoint(0.5) };
  }

  /** Draws the roads from one city to the businesses its work relates to (its work itself is inside its district). */
  function showWork(code, work) {
    clearWork();
    const entry = cityIndex.get(code);
    if (!entry || work?.status !== 'ok') return;
    const { city } = entry;
    const layer = new THREE.Group();
    // Roads to other businesses: recorded relations solid; decisions found only by their titles dashed.
    const links = new Map();
    for (const relation of work.relations) {
      if (!relation.business_code || relation.link === 'unreadable') continue;
      const key = `${relation.business_code}|${relation.link}`;
      links.set(key, [...(links.get(key) ?? []), relation.label]);
    }
    for (const policy of work.purpose.policies) {
      if (policy.link !== 'inferred' || !policy.scope_code || policy.scope_code === code || !cityIndex.has(policy.scope_code)) continue;
      const key = `${policy.scope_code}|inferred`;
      links.set(key, links.get(key) ?? []);
    }
    for (const [key, texts] of links) {
      const [otherCode, link] = key.split('|');
      const other = cityIndex.get(otherCode);
      if (!other) continue;
      const inferredDecisions = link === 'inferred' ? work.purpose.policies.filter((policy) => policy.link === 'inferred' && policy.scope_code === otherCode).length : 0;
      const words = [...texts, ...(inferredDecisions ? [`${other.city.business.name}の範囲の決定${inferredDecisions}件が題名で${city.business.name}を指す（推定）`] : [])];
      const { group, mid } = cityLink(other.city, city, link);
      layer.add(group);
      const label = addLabel(`${link === 'recorded' ? '━' : '┅'} ${words.join('・')}`, mid, `is-link is-${link}`, { minZoom: 0.8, priority: LABEL_PRIORITY.judgment });
      workLayer.labels.push(label);
    }
    scene.add(layer);
    workLayer.group = layer;
    workLayer.code = code;
  }

  /** Selects a city by its code, as a click would (without the host's callbacks). */
  function selectKey({ code }) {
    const group = cityIndex.get(code)?.group;
    if (!group) return null;
    select(group);
    return { data: group.userData, center: new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3()) };
  }

  // --- frame loop -----------------------------------------------------------
  const projected = new THREE.Vector3();
  let worldExtent = 60;
  let width = 0;
  let height = 0;
  function resize() {
    const rect = stage.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    for (const label of agentPins.values()) label.size = null;
    width = rect.width;
    height = rect.height;
    renderer.setSize(width, height, false);
    const aspect = width / height;
    // A host panel over the left of the stage: the world is fitted to, and centred in, the part left clear.
    const inset = width > 760 ? Math.min(viewInset, width * 0.45) : 0;
    const span = Math.max((worldExtent * 0.9) / Math.min((width - inset) / height, 1.25), 24);
    Object.assign(camera, { left: -span * aspect, right: span * aspect, top: span, bottom: -span });
    if (inset) camera.setViewOffset(width, height, -inset / 2, 0, width, height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }
  let viewInset = 0;
  function setViewInset(left) {
    const next = Number.isFinite(left) && left > 0 ? left : 0;
    if (next === viewInset) return;
    viewInset = next;
    if (width > 0) resize();
  }
  function fitExtent(extent) {
    worldExtent = extent;
    if (width > 0) resize();
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  observer?.observe(stage);

  // The host's own controls over the stage (the toolbar, the notices): a name never sits under them.
  let overlayRects = [];
  let overlayAge = 0;
  function overlays() {
    if (overlayAge-- > 0) return overlayRects;
    overlayAge = 20;
    const origin = stage.getBoundingClientRect();
    overlayRects = [...(stage.ownerDocument?.querySelectorAll?.('.bb-world-canvas-toolbar, .bb-world-canvas-quests, .bb-world-pulse') ?? [])]
      .map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({ x: rect.left - origin.left, y: rect.top - origin.top, w: rect.width, h: rect.height }));
    return overlayRects;
  }

  function placeLabels() {
    const placed = [...overlays()];
    if (agentCluster) {
      const w = agentCluster.offsetWidth;
      const h = agentCluster.offsetHeight;
      const x = Math.round((width - w) / 2);
      let y = Math.max(6, height - h - 12);
      for (const overlay of [...placed].sort((a, b) => b.y - a.y)) {
        if (x < overlay.x + overlay.w && x + w > overlay.x && y < overlay.y + overlay.h && y + h > overlay.y) {
          y = Math.max(6, overlay.y - h - 8);
        }
      }
      const bottom = Math.round(height - y - h);
      agentCluster.style.setProperty('--bb-world-agent-cluster-bottom', `${bottom}px`);
      placed.push({ x, y, w, h });
    }
    const selectedBusiness = selected?.userData?.business ?? null;
    const visibleLabels = [];
    for (const label of labels) {
      projected.copy(label.position).project(camera);
      const onScreen = projected.z < 1 && projected.x > -1.05 && projected.x < 1.05 && projected.y > -1.05 && projected.y < 1.05;
      const selectedAgent = label.agent && label.owner === selected;
      const focused = selectedBusiness && label.business === selectedBusiness;
      const zoomOk = camera.zoom >= label.minZoom || (focused && label.priority === LABEL_PRIORITY.engagement && camera.zoom >= 1.8);
      if (!selectedAgent && (!onScreen || !zoomOk || label.hiddenByFocus)) {
        label.node.hidden = true;
        continue;
      }
      label.screen = { x: ((projected.x + 1) / 2) * width, y: ((1 - projected.y) / 2) * height };
      label.depth = projected.z;
      const actionable = label.agent && WORLD_AGENT_LOOKS[label.agent.look].badge;
      label.rank = label.owner === selected || (focused && label.priority === LABEL_PRIORITY.city) ? LABEL_PRIORITY.selected
        : actionable ? LABEL_PRIORITY.plaza : label.agent ? LABEL_PRIORITY.engagement : label.priority;
      if (label.agent) {
        const showName = Boolean(selectedAgent || actionable || camera.zoom >= AGENT_NAME_ZOOM);
        if (label.name.hidden === showName) label.size = null;
        label.name.hidden = !showName;
        label.node.setAttribute('aria-pressed', selectedAgent ? 'true' : 'false');
      }
      visibleLabels.push(label);
    }
    visibleLabels.sort((a, b) => a.rank - b.rank || a.depth - b.depth);
    const pins = visibleLabels.filter((label) => label.agent);
    const near = Math.min(...pins.map((label) => label.depth));
    const far = Math.max(...pins.map((label) => label.depth));
    for (const label of visibleLabels) {
      label.node.hidden = false;
      if (label.agent) {
        const depth = far > near ? (label.depth - near) / (far - near) : 0;
        const emphasized = label.owner === selected || WORLD_AGENT_LOOKS[label.agent.look].badge;
        label.node.classList.toggle('is-depth-near', !emphasized && depth >= 0.25 && depth < 0.5);
        label.node.classList.toggle('is-depth-mid', !emphasized && depth >= 0.5 && depth < 0.75);
        label.node.classList.toggle('is-depth-far', !emphasized && depth >= 0.75);
      }
      label.size ??= { w: label.node.offsetWidth, h: label.node.offsetHeight };
      // Re-measure wrapped labels after resize so the selected name stays inside the stage.
      const { w, h } = label.size;
      const x = Math.min(Math.max(label.screen.x - w / 2, 6), Math.max(width - w - 6, 6));
      let rect = { x, y: Math.min(Math.max(label.screen.y - h, 6), Math.max(height - h - 6, 6)), w, h };
      const overlaps = (other) => rect.x < other.x + other.w + 2 && rect.x + rect.w + 2 > other.x && rect.y < other.y + other.h + 2 && rect.y + rect.h + 2 > other.y;
      if (placed.some(overlaps)) {
        if (label.rank > LABEL_PRIORITY.selected) {
          label.node.hidden = true;
          continue;
        }
        if (label.agent) {
          // Try a position above or below the HUD before allowing overlap.
          for (const other of placed) {
            if (!overlaps(other)) continue;
            rect.y = other.y - h - 4 >= 6 ? other.y - h - 4 : Math.min(other.y + other.h + 4, Math.max(height - h - 6, 6));
          }
        }
      }
      placed.push(rect);
      label.node.style.transform = `translate(${Math.round(rect.x)}px, ${Math.round(rect.y)}px)`;
      label.node.classList.toggle('is-selected', label.rank === LABEL_PRIORITY.selected);
    }
  }

  /** A short burst of rising lights over what moved since the last visit. */
  function markChanges(changes) {
    const points = [
      ...(changes?.cities ?? []).map((code) => markers.cities.get(code)),
      ...(changes?.plaza ?? []).map((key) => markers.plaza.get(key)),
    ].filter(Boolean);
    for (const point of points) {
      for (let i = 0; i < 10; i += 1) {
        // Around the building and from its middle, so the labels above it never hide the sparks.
        const angle = (i / 10) * Math.PI * 2;
        const spark = mesh(new THREE.SphereGeometry(0.6, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffb21a, transparent: true, opacity: 0.95, fog: false }), { x: point.x + Math.cos(angle) * 2.6, y: point.y * 0.35, z: point.z + Math.sin(angle) * 2.6, shadow: false });
        spark.userData = { base: Math.max(1.2, point.y * 0.35), rise: Math.max(4, point.y * 0.8), delay: i * 220 };
        scene.add(spark);
        animated.sparkles.push(spark);
      }
      // A ring on the ground that pulses with the sparks.
      const ring = mesh(new THREE.RingGeometry(2.8, 3.5, 48), new THREE.MeshBasicMaterial({ color: 0xffb21a, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthTest: false, fog: false }), { x: point.x, y: 0.9, z: point.z, shadow: false });
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 2;
      ring.userData = { ring: true, base: 0.9, delay: 0 };
      scene.add(ring);
      animated.sparkles.push(ring);
    }
    animated.sparkleStart = null;
    return points.length;
  }

  let lastSkyMinute = -1;
  let running = true;
  let paused = false;
  function frame(time) {
    if (!running) return;
    requestAnimationFrame(frame);
    if (paused) return;
    if (!stage.isConnected || stage.offsetParent === null) return;
    if (width === 0) resize();
    if (flight) {
      flight.started ??= time;
      flight.t = Math.min((time - flight.started) / 850, 1);
      const e = 1 - (1 - flight.t) ** 3;
      controls.target.lerpVectors(flight.from.target, flight.to.target, e);
      camera.position.lerpVectors(flight.from.position, flight.to.position, e);
      camera.zoom = flight.from.zoom + (flight.to.zoom - flight.from.zoom) * e;
      camera.updateProjectionMatrix();
      camera.lookAt(controls.target);
      if (flight.t >= 1) {
        flight = null;
        controls.enabled = true;
      }
    }
    if (pendingHover) {
      const group = pickAt(pendingHover.x, pendingHover.y);
      pendingHover = null;
      if (group !== hovered) {
        if (hovered) setHighlight(hovered, false);
        labelOfCity(hovered)?.node.classList.remove('is-hover');
        hovered = group;
        if (hovered) setHighlight(hovered, true);
        labelOfCity(hovered)?.node.classList.add('is-hover');
        renderer.domElement.style.cursor = hovered ? 'pointer' : '';
      }
    }
    const minute = Math.floor(Date.now() / 60000);
    if (skyMode === 'auto' && minute !== lastSkyMinute) {
      if (lastSkyMinute !== -1 && skyAt(new Date().getHours(), 'auto').phase !== sky.phase) applySky();
      lastSkyMinute = minute;
    }
    if (animated.sparkles.length) {
      // Timed by the clock, not the frame timestamp, which can lag behind on a slow renderer.
      const clock = performance.now();
      animated.sparkleStart ??= clock;
      const elapsed = clock - animated.sparkleStart;
      for (const spark of animated.sparkles) {
        const t = Math.max(0, elapsed - spark.userData.delay) / 2600;
        const cycle = t % 1;
        if (spark.userData.ring) {
          spark.scale.setScalar(reducedMotion ? 1 : 1 + cycle * 0.6);
          spark.material.opacity = elapsed > 9000 ? Math.max(0, 0.8 - (elapsed - 9000) / 1500) : reducedMotion ? 0.8 : 0.8 * (1 - cycle);
          continue;
        }
        spark.position.y = spark.userData.base + (reducedMotion ? 0.6 : cycle * spark.userData.rise);
        spark.material.opacity = elapsed > 9000 ? Math.max(0, 1 - (elapsed - 9000) / 1500) : reducedMotion ? 0.9 : 0.95 * (1 - cycle);
      }
      if (elapsed > 10500) {
        for (const spark of animated.sparkles) scene.remove(spark);
        animated.sparkles = [];
      }
    }
    if (!reducedMotion) {
      if (animated.clouds.length) placeClouds(time);
      if (animated.foam) animated.foam.material.opacity = 0.3 + 0.24 * (1 + Math.sin(time / 1400)) / 2;
      for (const jet of animated.jets) jet.scale.y = 0.85 + 0.2 * Math.sin(time / 260);
      const wave = (1 + Math.sin(time / 380)) / 2;
      for (const beam of beacons) beam.material.opacity = 0.35 + 0.3 * wave;
      for (const ring of glows) {
        ring.material.opacity = 0.25 + 0.45 * (1 + Math.sin(time / 900)) / 2;
        ring.scale.setScalar(1 + 0.08 * Math.sin(time / 900));
      }
      if (selectionRing.visible && selected?.userData.kind !== 'agent') selectionRing.material.opacity = 0.6 + 0.35 * wave;
    }
    if (!flight) controls.update();
    renderer.render(scene, camera);
    placeLabels();
  }
  requestAnimationFrame(frame);

  return {
    buildPlaza,
    buildCities,
    buildAgents,
    addAgents,
    selectAgent(id) {
      const label = agentPins.get(id);
      if (label) {
        select(label.owner);
        placeLabels();
      }
    },
    refreshAgent(agent) {
      const label = agentPins.get(agent.id);
      if (label) updateAgentPin(label);
    },
    markChanges,
    /** The sky: 'auto' follows the hour; 'day', 'dusk' or 'night' fix it.  Returns the phase shown. */
    setSky(mode) {
      skyMode = mode;
      applySky();
      return sky.phase;
    },
    flyTo(x, z, zoom) {
      flyTo(new THREE.Vector3(x, 0, z), zoom);
    },
    resetView,
    setViewInset,
    clearSelection() {
      select(null);
    },
    setWorkSigns,
    showWork,
    selectKey,
    /** While a district is open the world is not drawn (its canvas and labels are hidden). */
    setPaused(value) {
      paused = value;
      renderer.domElement.hidden = value;
      labelsLayer.hidden = value;
      if (!value) resize();
    },
    dispose() {
      running = false;
      observer?.disconnect();
      controls.dispose();
      renderer.dispose();
    },
  };
}
