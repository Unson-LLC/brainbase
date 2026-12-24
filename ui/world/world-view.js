/*
 * World view (ledger P17, adopted 2026-10-04): the home's upper layer.
 *
 * A read-only 3D projection of two existing sources:
 *   - projects from the same Graph the other screens read (the organization
 *     Graph under C1, else this Mac's Graph; GET /api/extensions/world/businesses),
 *     top-level projects as cities and their sub-projects as districts, in the
 *     Graph's own kinds and statuses as the host's vocabulary names them;
 *   - the delegation map of the value-proof home (GET /api/value-proofs/home),
 *     drawn as buildings in the plaza, one per judgment kind.
 * Judgments do not record a project yet (W4), so every judgment building stands
 * in the plaza; nothing is assigned to a city by guesswork (P9).  The world
 * never writes. Selecting something opens its facts in the rail and hands off
 * to the existing screens.
 *
 * Inside a city (story-world-work-sites-and-gaps-v1) the host's Canonical Tasks
 * stand as small work sites around the plate, read only when the city is
 * opened.  A site's wall is its recorded state; a sign says something about it
 * cannot be seen from the records (an empty assignee field, no source link, a
 * review date passed); a dashed ring says the text names a person the assignee
 * field does not.  Above the cities, a sign counts the open work with such a
 * gap, and a grey sign says the work could not be read (never zero).
 *
 * A host may also give the tools a business uses (`businessExits`, story-world-business-exits-v1):
 * they are listed in the city details and stand as stations outside the district's gate.  The world
 * only links out to them; it never changes them.
 *
 * The world's sources (the businesses, and the judgments with their places) are read
 * through `ui/surface-cache.js` under `${orgId || 'personal'}:${personId}:${sessionEpoch}`.
 * Before the first complete read the common `workspaceSkeleton` stands in the stage.  A
 * host that keeps the cache (`surface`) gets the world drawn at once from the last
 * complete read on a revisit, read again behind it: a failed re-read says the drawn
 * world is not the latest (INV-2), and a newer answer is kept for the next drawing and
 * said to be there.  `detach()` drops reads in flight (INV-4); `attach()` reads again.
 * Sign-out, 401/403 or an organization switch clears the world (INV-1).
 */

import { THREE, MapControls } from './world-vendor.js';
import { changesSince, cityMeasures, cityPulse, districtChanges, districtLots, districtPulse, districtSnapshot, districtStage, groupJudgmentPlaces, skyAt, UNPLACED_REASON_TEXT, worldPulse } from './world-placement.js';
import { createDistrictView, DISTRICT_LEGEND } from './world-district.js';
import { createWorldCanvasUI, SKY_MODES, skyModeLabel, skyModeIconSvg } from './world-canvas-ui.js';
import { workCanvasNotes } from './world-canvas-notes.js';
import { canvasTexture, drawFacade, FACADE_SIZES, FACADE_UNITS, gableRoof, hashUnit, muted, paintVertices, roundedPlate, valueNoise } from './world-scenery.js';
import { WORK_STATES, cityPulseChips, createPulsePanel, readReasonShort, workCityBlocks, workGrowthBlock, workPickBlock, workSign, workSignBlocks, workSigns, workSiteBlocks, normalizeWorldAgents, expireWorldAgent, placeWorldAgents, worldAgentAvatar, worldAgentCardBlocks, worldAgentCityCode, worldAgentCounts, worldAgentPulseLine, worldAgentStateText, WORLD_AGENT_LOOKS, WORLD_AGENT_SOURCE_TEXT } from './world-work-rail.js';
import { exitHrefKind, exitLegend, exitsRailBlock, normalizeBusinessExits } from './world-exits.js';
import {
  makeWorkspaceElement as el,
  workspacePageHeader,
  workspaceRailHead,
  workspaceRailBlock,
  workspaceDefinition,
  workspaceDetailEmpty,
  workspaceButton,
  workspaceNotice,
} from '../../workspace-kit.js';
import { workspaceSkeleton } from '../../workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache } from '../../surface-cache.js';

export const WORLD_VIEW_CONTRACT_VERSION = 'brainbase.world-view.v0';
/** Optional full-canvas presentation; the standard host contract remains unchanged. */
export const WORLD_CANVAS_PRESENTATION_VERSION = 'brainbase.world-canvas.v1';

let legendPanelSequence = 0;

const STATE_LABELS = Object.freeze({ delegated: '任せている', verifying: '確かめ中', returned: '戻している' });
const STATE_COLORS = Object.freeze({ delegated: 0x087d62, verifying: 0xc99a3a, returned: 0xd92335 });
const REASON_LABELS = Object.freeze({
  routine_in_scope: '範囲内の定型作業',
  irreversible_action: '取り消せない操作',
  owner_value_choice: '本人の価値判断',
  missing_authority: '権限が足りない',
  required_input_unavailable: '必要な情報が無い',
  evidenced_terminal_blocker: '進められない障害',
});
const BUSINESS_STATE_TEXT = Object.freeze({
  not_initialized: 'Graphがまだありません',
  migration_required: 'Graphの形式を移す必要があります',
  unavailable: 'Graphを読めません',
});

/*
 * The words the world draws with come from the host (`vocabulary` in the
 * businesses answer): the Graph's own kinds and statuses, labelled by the
 * owner's vocabulary when one is given.  Nothing here names an organization's
 * kinds.  Until the answer arrives, everything is unclassified and active.
 */
let worldVocabulary = { kinds: [], statuses: [] };
const kindEntry = (key) => worldVocabulary.kinds.find((entry) => entry.key === (key ?? null))
  ?? { key: key ?? null, label: key ?? '分類なし', definition: null, form: 'office', color: '#69746d' };
const kindColor = (key) => Number.parseInt(kindEntry(key).color.slice(1), 16);
const statusEntry = (status) => worldVocabulary.statuses.find((entry) => entry.key === status) ?? null;
const statusPhase = (status) => statusEntry(status)?.phase ?? 'active';
const isFinished = (status) => statusPhase(status) === 'finished';
const SECTION_TEXT = Object.freeze({ needs_human: 'あなたに戻した', blocked: '止まった', continued: '聞かずに進めた', other: 'その他' });
const BASIS_TEXT = Object.freeze({ repository: '作業したリポジトリがこの事業に登録されている', code: '作業したリポジトリ名がこの事業のコードと同じ' });
const statusText = (status) => (status ? statusEntry(status)?.label ?? status : '未記録');

const PLAZA_RADIUS = 7;
const CITY_RING = 30;

async function readJson(fetcher, path) {
  try {
    const response = await fetcher(path);
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, status: response.status };
    return { ok: true, data: await response.json() };
  } catch (error) {
    // An injected fetcher may reject with the HTTP status it got: keep it, so a 401/403 is read as
    // the end of the session like a response answering 401/403 (INV-1).
    const status = rejectionStatus(error);
    const failure = { ok: false, error: error instanceof Error ? error.message : 'request_failed' };
    return status ? { ...failure, error: `HTTP ${status}`, status } : failure;
  }
}

/** The HTTP status a rejected read carries (`error.status` or `error.response.status`), or null. */
function rejectionStatus(error) {
  const status = error?.status ?? error?.response?.status;
  return Number.isInteger(status) && status > 0 ? status : null;
}

const endsSession = (result) => result?.status === 401 || result?.status === 403;
/** A host reader (agents, memory, queues, exits) that rejected with 401/403 ends the session too (INV-1). */
const rejectionEndsSession = (error) => endsSession({ status: rejectionStatus(error) });

function rowLabel(row) {
  if (row.source === 'unrecorded') return '種類の記録なし';
  if (row.source === 'reason_code') return REASON_LABELS[row.label] ?? row.label ?? '理由不明';
  return row.label ?? '名前なし';
}

/** Waiting for the owner now: returned to them, not answered, and the conversation did not move on. */
function isWaiting(item) {
  return Boolean(item && item.section === 'needs_human' && !item.conversation_moved_on_at && !item.answer);
}

function proofIndex(home) {
  const index = new Map();
  const sections = home && typeof home.sections === 'object' ? home.sections : {};
  for (const items of Object.values(sections)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const proof = item?.proof;
      if (proof?.decision_attempt_id) index.set(proof.decision_attempt_id, item);
    }
  }
  return index;
}

/**
 * Lays businesses out around the plaza, grouped by kind.  Every city gets an
 * equal slice of the circle (with a small gap between kinds) and neighbours
 * alternate between an inner and an outer ring so plates do not overlap.
 * Returns the cities, the centre angle of each kind and the world's extent.
 */
export function layoutWorld(businesses) {
  const kinds = worldVocabulary.kinds.map((entry) => entry.key);
  const order = (kind) => {
    const index = kinds.indexOf(kind ?? null);
    return index === -1 ? kinds.length : index;
  };
  const ordered = [...businesses].sort((a, b) => order(a.kind) - order(b.kind));
  const kindCount = new Set(ordered.map((business) => business.kind)).size;
  const gap = 0.35;
  const slot = (Math.PI * 2 - gap * kindCount) / Math.max(ordered.length, 1);
  const cities = [];
  const kindAngles = new Map();
  let angle = -Math.PI / 2 - slot / 2;
  let previousKind = null;
  let extent = PLAZA_RADIUS;
  ordered.forEach((business, index) => {
    if (business.kind !== previousKind) {
      angle += gap;
      previousKind = business.kind;
    }
    angle += slot;
    // The city's size is the engagements still going (finished ones stay as empty lots).
    const n = business.engagements.filter((engagement) => !isFinished(engagement.status)).length;
    const size = 7 + 2.6 * Math.ceil(Math.sqrt(Math.max(n, 1)));
    const ring = CITY_RING + (index % 2) * 16 + size * 0.35;
    const city = { business, kind: business.kind, size, angle, x: Math.cos(angle) * ring, z: Math.sin(angle) * ring };
    cities.push(city);
    if (!kindAngles.has(business.kind ?? null)) kindAngles.set(business.kind ?? null, []);
    kindAngles.get(business.kind ?? null).push(angle);
    extent = Math.max(extent, ring + size * 0.75);
  });
  const sectors = [...kindAngles].map(([kind, angles]) => ({ kind, angle: angles.reduce((sum, value) => sum + value, 0) / angles.length }));
  return { cities, sectors, extent };
}

function makeLabel(doc, text, className) {
  const label = el(doc, 'div', { className: `bb-world-label ${className ?? ''}`.trim(), text });
  label.setAttribute('aria-hidden', 'true');
  return label;
}

/**
 * 'ok' when WebGL runs on a GPU, 'slow' when the browser would only draw it in software (building the
 * scene then freezes the page for tens of seconds), 'none' when there is no WebGL at all.
 */
function webglSupport(doc) {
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
const GAP_SHORT_TEXT = Object.freeze({
  assignee_unlinked_mentioned: '担当欄に未接続（本文に人物）',
  assignee_unrecorded: '担当の記録なし',
  outcome_unlinked: '成果物の記録が未接続',
  source_unlinked: '出典リンクなし',
  review_overdue: '見直し超過',
});

function createScene({ doc, stage, labelsLayer, reducedMotion, onPick, onClear, onEscape, onSign }) {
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
    flyTo,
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

/** `exitSlot(business)` gives the node to show under a business for its tools, when the host gives them. */
function renderFallbackList(doc, root, businesses, rows, exitSlot = null) {
  const list = el(doc, 'div', { className: 'bb-world-fallback' });
  list.append(el(doc, 'h2', { text: '事業' }));
  const ul = el(doc, 'ul');
  for (const business of businesses) {
    const item = el(doc, 'li', { text: `${business.name}（${kindEntry(business.kind).label}・案件${business.engagements.length}件）` });
    if (exitSlot) item.append(exitSlot(business));
    ul.append(item);
  }
  list.append(ul, el(doc, 'h2', { text: '判断の種類' }));
  const ol = el(doc, 'ul');
  for (const row of rows) ol.append(el(doc, 'li', { text: `${rowLabel(row)}：${STATE_LABELS[row.state] ?? row.state}` }));
  list.append(ol);
  root.append(list);
}

/** Why the host has no judgments to give, in the words the screen shows. */
const JUDGMENT_UNAVAILABLE_TEXT = Object.freeze({
  judgment_journal_not_connected: '判断の記録は各メンバーのMacにあり、組織版には送らないため未接続です',
});
/** The same, short enough to stand in the row of the waiting list (story-world-clickable-honesty-v1 AC-03). */
const JUDGMENT_UNAVAILABLE_SHORT = Object.freeze({
  judgment_journal_not_connected: '各メンバーのMacにあり、組織版には送っていません',
});

/**
 * Where the selected city and work site are kept: the page address (`world_business`, `world_site`),
 * so leaving for another screen and coming back opens the same place.  A host may pass its own.
 */
function addressSelection() {
  return {
    read() {
      try {
        const params = new URLSearchParams(globalThis.location?.search ?? '');
        return { business: params.get('world_business'), site: params.get('world_site'), street: params.has('world_street') ? params.get('world_street') : null };
      } catch {
        return { business: null, site: null, street: null };
      }
    },
    write({ business, site, street = null }) {
      try {
        const url = new URL(globalThis.location.href);
        if (business) url.searchParams.set('world_business', business);
        else url.searchParams.delete('world_business');
        if (site) url.searchParams.set('world_site', site);
        else url.searchParams.delete('world_site');
        if (business && street !== null) url.searchParams.set('world_street', street);
        else url.searchParams.delete('world_street');
        globalThis.history?.replaceState(globalThis.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      } catch {
        // Without an address the selection simply is not kept.
      }
    },
  };
}

/**
 * @param {object} options
 * @param {(project: { id: string, code?: string | null }) => string} [options.projectHref] Where a business or
 *   engagement opens in the host's プロジェクトと関係者.  The local web opens `#projects?project=<id>`; an
 *   organization web passes its own route.
 * @param {(site: { task_id: string }) => string | null} [options.taskHref] Where a work site's task opens in the
 *   host's task screen (to check or correct it).  Without one the rail says it cannot be corrected here.
 * @param {(decisionAttemptId: string | null) => string} [options.judgmentHref] Where a judgment (or, with null,
 *   the list) opens in the host's 判断の履歴.  The local web opens `#value-proofs?decision=<id>`; an organization
 *   web passes its own route.
 * @param {'standard' | 'canvas'} [options.presentation] Canvas owns its accessible overlays and ignores the host rail.
 * @param {{ read(): { business: string | null, site: string | null, street?: string | null }, write(selection): void }} [options.selection]
 *   `street` is the gathering of work the viewer came close to (its purpose; '' for the unlabelled), or null.
 * @param {(business: object) => (BusinessExitsAnswer | Promise<BusinessExitsAnswer>)} [options.businessExits] The tools
 *   a business uses (story-world-business-exits-v1).  The answer is
 *   `{ status: 'complete'|'partial'|'failed'|'not_connected', read_at?, reason?, exits: [{ id, label, href,
 *   state: 'available'|'restricted'|'unknown'|'unavailable', note?, action?: { label, href }, attention?: { count?,
 *   label?, as_of? } }] }`.  `href` and `action.href` must be `https:` or a link inside the host (`/…`, `?…`);
 *   others are dropped and counted.  Without it the world is drawn exactly as before.
 * @typedef {{ status: string, read_at?: string, reason?: string, exits: object[] }} BusinessExitsAnswer
 * @param {() => (MemoryStatusAnswer | Promise<MemoryStatusAnswer>)} [options.memoryStatus] How the memory loop stands
 *   (story-world-memory-status-v1, ledger P18): last night's organizing and the memory candidates that wait for the
 *   owner.  The answer is `{ status: 'available'|'partial'|'not_connected', night?: { status:
 *   'completed'|'partial'|'failed'|'missing', finished_at? } | null, candidates?: { count } | null, review_href? }`.
 *   A part that is null was not read and is shown as unknown, never as zero.  Without it the world says 未接続.
 * @typedef {{ status: string, night?: object | null, candidates?: object | null, review_href?: string }} MemoryStatusAnswer
 */
async function readMemoryStatus(memoryStatus, onSessionEnd = null) {
  if (typeof memoryStatus !== 'function') return { status: 'not_connected' };
  try {
    const answer = await memoryStatus();
    return answer && typeof answer === 'object' ? answer : { status: 'failed', reason: 'invalid_answer' };
  } catch (error) {
    if (rejectionEndsSession(error)) onSessionEnd?.();
    return { status: 'failed', reason: error instanceof Error ? error.message : 'request_failed' };
  }
}

const NIGHT_STATES = {
  completed: { text: '済み', tone: 'info' },
  partial: { text: '一部だけ（確かめられていない範囲があります）', tone: 'warning' },
  failed: { text: 'できなかった（整理できなかった夜）', tone: 'attention' },
  missing: { text: '動いていない（整理できなかった夜）', tone: 'attention' },
  // This organization does not run the nightly organizing at all: a plain notice, never a failed night.
  not_applicable: { text: 'この組織では対象外', tone: 'info' },
};

/** The memory loop as world notes (story-world-memory-status-v1).  Unknown is never shown as zero. */
function memoryLines(answer) {
  if (answer.status === 'not_connected') {
    return [{ text: '記憶の整理：未接続。この画面は夜の整理の結果と記憶の候補を受け取れません。候補の件数は0件とは確認できません。', tone: 'info', summary: '記憶の整理：未接続', tier: 'constraint' }];
  }
  if (answer.status !== 'available' && answer.status !== 'partial') {
    return [{ text: `記憶の整理：読めない（${answer.reason ?? '理由不明'}）。候補の件数は0件とは確認できません。`, tone: 'warning', summary: '記憶の整理：読めない' }];
  }
  const lines = [];
  const night = answer.night && NIGHT_STATES[answer.night.status];
  if (night) {
    const label = `昨夜の記憶の整理：${night.text}`;
    lines.push({ text: `${label}。`, tone: night.tone, summary: night.tone === 'attention' ? '整理できなかった夜' : label });
  } else {
    lines.push({ text: '昨夜の記憶の整理：読めない。', tone: 'warning', summary: '昨夜の記憶の整理：読めない' });
  }
  const count = answer.candidates?.count;
  if (Number.isInteger(count) && count >= 0) {
    const href = typeof answer.review_href === 'string' && exitHrefKind(answer.review_href) ? answer.review_href : null;
    const link = href && count > 0 ? { href, label: '候補の確認を開く', className: 'bb-world-memory-link' } : null;
    if (count > 0) lines.push({ text: `あなたが決める記憶の候補 ${count}件。取り込んだものだけが正式な記録になります。`, tone: 'attention', summary: `あなたが決める記憶の候補 ${count}件`, link });
    else lines.push({ text: 'あなたが決める記憶の候補はありません。', tone: 'info', summary: null });
  } else {
    lines.push({ text: '記憶の候補：読めない。件数は0件とは確認できません。', tone: 'warning', summary: '記憶の候補：読めない' });
  }
  return lines;
}

/**
 * @param {() => (WaitingQueuesAnswer | Promise<WaitingQueuesAnswer>)} [options.waitingQueues] Other queues of things
 *   the owner decides, listed next to the waiting judgments (story-world-waiting-queues-v1, ledger P17 / D9).  The
 *   world knows nothing about them beyond `{ status: 'available', queues: [{ id, label, count, href, link_label? }] }`.
 *   A queue with zero is not shown; an unreadable one is never shown as zero.  `href` must be `https:` or a link
 *   inside the host (`/…`, `?…`); others get no link.  Without it the world is drawn exactly as before.
 * @typedef {{ status: string, reason?: string, queues?: object[] }} WaitingQueuesAnswer
 */
async function readWaitingQueues(waitingQueues, onSessionEnd = null) {
  if (typeof waitingQueues !== 'function') return null;
  try {
    const answer = await waitingQueues();
    return answer && typeof answer === 'object' ? answer : { status: 'failed', reason: 'invalid_answer' };
  } catch (error) {
    if (rejectionEndsSession(error)) onSessionEnd?.();
    return { status: 'failed', reason: error instanceof Error ? error.message : 'request_failed' };
  }
}

/** The waiting queues as world notes.  Zero is quiet; unknown is said out loud and never counted as zero. */
function waitingQueueLines(answer) {
  if (!answer) return [];
  if (answer.status !== 'available' || !Array.isArray(answer.queues)) {
    return [{ text: `ほかの待っているもの：読めない（${answer.reason ?? answer.status ?? '理由不明'}）。件数は0件とは確認できません。`, tone: 'warning', summary: 'ほかの待っているもの：読めない', link: null }];
  }
  const lines = [];
  for (const queue of answer.queues) {
    const label = typeof queue?.label === 'string' && queue.label.trim() ? queue.label.trim() : null;
    if (!label) continue;
    const count = queue.count;
    if (!Number.isInteger(count) || count < 0) {
      lines.push({ text: `${label}：読めない（${queue.reason ?? '理由不明'}）。件数は0件とは確認できません。`, tone: 'warning', summary: `${label}：読めない`, link: null });
      continue;
    }
    if (count === 0) continue;
    const href = exitHrefKind(queue.href) ? queue.href : null;
    const linkLabel = typeof queue.link_label === 'string' && queue.link_label.trim() ? queue.link_label.trim() : `${label}を開く`;
    lines.push({ text: `${label} ${count}件。`, tone: 'attention', summary: `${label} ${count}件`, link: href ? { href, label: linkLabel, className: 'bb-world-waiting-queue-link' } : null });
  }
  return lines;
}

/** At most this many waiting judgments are listed in the world; the rest are counted, never hidden. */
const WAITING_LIST_LIMIT = 3;

/**
 * The judgments waiting for the owner now, newest first, each a way down to the same judgment in
 * 判断の履歴 (ledger P17 / U2).  The world stays an overview: only the exceptions become a short list.
 */
function waitingLines(proofs, judgmentHref) {
  const waiting = [...proofs.values()]
    .filter(isWaiting)
    .sort((a, b) => String(b.proof?.recorded_at ?? '').localeCompare(String(a.proof?.recorded_at ?? '')));
  const lines = waiting.slice(0, WAITING_LIST_LIMIT).map((item) => {
    const id = item.proof.decision_attempt_id;
    const question = item.proof.interruption?.question_display_text ?? item.proof.decision?.summary ?? id;
    return { text: question, summary: question, link: { href: judgmentHref(id), label: '「判断の履歴」で開く', className: 'bb-world-waiting-link' } };
  });
  const rest = waiting.length - lines.length;
  if (rest > 0) lines.push({ text: `ほか${rest}件は「判断の履歴」で見られます。`, summary: `ほか${rest}件の待っている判断`, link: null });
  return lines;
}

/**
 * @param {() => (object | null | Promise<object | null>)} [options.worldAgents] The AI agents a host projects onto
 *   the world (story-world-agents-step1-v1): a `world-agents.v1` answer (see `WorldAgentsResponse` in
 *   world-extension).  Without it, or when it answers null (the host's feature flag is off or it has no such
 *   projection, e.g. a 404), the world is drawn exactly as before.  A failed read is said as 稼働未確認, never 0.
 */
async function readWorldAgents(worldAgents, { timeoutMs = WORLD_AGENTS_READ_TIMEOUT_MS, onSessionEnd = null } = {}) {
  if (typeof worldAgents !== 'function') return null;
  let timer = null;
  try {
    // A read that never answers is said as unconfirmed after a while, never left as nothing (P9).
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
    const read = Promise.resolve().then(() => worldAgents());
    // A 401/403 ends the session even when it comes after the timeout (INV-1): the agents' read is not a
    // failure to draw as 稼働未確認 while the world of the ended session stays on the screen and in the cache.
    read.catch((error) => { if (rejectionEndsSession(error)) onSessionEnd?.(); });
    return normalizeWorldAgents(await Promise.race([read, timeout]));
  } catch (error) {
    return normalizeWorldAgents({ status: 'failed', reason: error instanceof Error ? error.message : 'request_failed' });
  } finally {
    clearTimeout(timer);
  }
}

/** How long the optional agents' read may take before it is said as unconfirmed (the world never waits for it). */
export const WORLD_AGENTS_READ_TIMEOUT_MS = 15000;
/** The scope a local single-owner host reads under when it names none. */
export const WORLD_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
const WORLD_STALE_TEXT = '最新の内容を読み込めませんでした。描いているのは前回読み込んだ内容で、最新ではありません。';
const WORLD_NEWER_TEXT = '描いているのは前回読み込んだ内容です。新しい内容を読み込みました。この画面を開き直すと、新しい内容で描きます。';
const WORLD_INVALIDATED_TEXT = Object.freeze({
  'session-invalidated': 'ログインの状態が変わったため、描いていた世界を消しました。もう一度開いてください。',
  'scope-invalidated': '別の画面で表示の範囲が変わったため、描いていた世界を消しました。もう一度開いてください。',
});

/**
 * The read cache of the world's sources for one scope.  A host that wants the world drawn at
 * once on a revisit keeps it and passes it as `surface`, then disposes it when the
 * organization or the session changes.
 */
export function createWorldSurface(scope = WORLD_LOCAL_SCOPE, { window: host } = {}) {
  return createSurfaceCache(scope, { window: host });
}

/** The world's sources as one comparable value (the cache keeps the earlier one when equal). */
function sameWorldSources(left, right) {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/**
 * The path of the world's businesses.  `?include_test=1` on the page (an owner checking the display filter)
 * is forwarded to the API, so the filtered projects are drawn too; without it the path is unchanged.
 */
export function worldBusinessesPath(search = globalThis.location?.search ?? '') {
  let value = null;
  try {
    value = new URLSearchParams(search ?? '').get('include_test');
  } catch {
    value = null;
  }
  const on = value !== null && !['', '0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
  return on ? '/api/extensions/world/businesses?include_test=1' : '/api/extensions/world/businesses';
}

/**
 * A `worldAgents` for a host that serves the projection at `path` (an organization web's
 * `GET /api/extensions/world/agents`): 404 means the host has none (null: the world stays as before);
 * any other failure is thrown, so the world says the agents are unconfirmed.
 */
export function fetchWorldAgents(fetcher, path = '/api/extensions/world/agents') {
  return async () => {
    const response = await fetcher(path);
    if (response.status === 404) return null;
    // The status is kept on the error, so a 401/403 ends the session like the world's other reads (INV-1).
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    return response.json();
  };
}

/** 判断の履歴 in the local web (it was 今日, `#today`, until 2026-10-11; the shell still opens old links). */
function defaultJudgmentHref(decisionAttemptId) {
  return decisionAttemptId ? `#value-proofs?decision=${encodeURIComponent(decisionAttemptId)}` : '#value-proofs';
}

export function createWorldView({ root, rail, page, presentation = 'standard', document: explicitDocument, fetcher, projectHref = (project) => `#projects?project=${encodeURIComponent(project.id)}`, taskHref = null, judgmentHref = defaultJudgmentHref, selection = addressSelection(), businessExits = null, memoryStatus = null, waitingQueues = null, worldAgents = null, scope = WORLD_LOCAL_SCOPE, surface: hostSurface, surfaceWindow }) {
  const exitsEnabled = typeof businessExits === 'function';
  /** The agents' projection once read: null while the host gives none (then nothing about agents is drawn). */
  let agentsProjection = null;
  let agentExpiryTimer = null;
  /** The cities' layout as first drawn (without the agents), so agents arriving later stand in the same world. */
  let worldLayout = null;
  const doc = explicitDocument ?? globalThis.document;
  const reducedMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const canvasMode = presentation === 'canvas';
  const wrap = el(doc, 'div', { className: `bb-world${canvasMode ? ' bb-world--canvas' : ''}` });
  let disposed = false;
  let canvasUI = null;
  const canvasNotes = new Map();
  const renderCanvasNotes = () => {
    if (!canvasUI || disposed) return;
    canvasUI.clearNotes();
    for (const note of canvasNotes.values()) canvasUI.addNote(note);
  };
  const setCanvasNote = (key, note) => {
    if (note) canvasNotes.set(key, note);
    else canvasNotes.delete(key);
    renderCanvasNotes();
  };
  function updateDistrictNotes(work) {
    for (const key of canvasNotes.keys()) if (key.startsWith('district:')) canvasNotes.delete(key);
    if (work) {
      for (const [index, { opens, ...note }] of workCanvasNotes(work).entries()) {
        canvasNotes.set(`district:${index}`, opens === 'city' ? { ...note, action: { label: '詳細を開く', onClick: openCurrentCityRail } } : note);
      }
    }
    renderCanvasNotes();
  }
  /** The details of the city the viewer is in, in the opened rail (a way down from its quests and its hall). */
  function openCurrentCityRail() {
    const business = current.code ? businessOf(current.code) : null;
    if (!business) return;
    // The whole city, not a street or a gap chosen before.
    if (current.focus) {
      current.focus = null;
      district?.focus(null);
    }
    renderCityRail(business, { revealFocus: true });
    canvasUI?.openRail();
  }
  root.append(wrap);
  let scene = null;

  // The sky follows the hour by default; the viewer can fix it to see the lit windows at night.
  // An icon button reusing the canvas sky artwork and labels, so both presentations behave alike (RQ-152).
  let skyIndex = 0;
  const skyButton = workspaceButton(doc, {
    variant: 'quiet',
    onClick: () => {
      skyIndex = (skyIndex + 1) % SKY_MODES.length;
      renderSkyButton();
      scene?.setSky(SKY_MODES[skyIndex].value);
      district?.setSky(SKY_MODES[skyIndex].value);
    },
  });
  skyButton.classList.add('bb-world-sky');
  const skyButtonIcon = el(doc, 'span', { className: 'bb-world-sky-icon', attrs: { 'aria-hidden': 'true' } });
  skyButton.append(skyButtonIcon);
  function renderSkyButton() {
    const mode = SKY_MODES[skyIndex].value;
    skyButtonIcon.innerHTML = skyModeIconSvg(mode);
    const label = skyModeLabel(mode);
    skyButton.setAttribute('aria-label', label);
    skyButton.setAttribute('title', label);
  }
  renderSkyButton();
  const header = workspacePageHeader(doc, {
    crumbs: page?.crumbs ?? ['あなたのBrainbase', '世界'],
    title: '世界',
    lead: '見るための画面で、ここからは何も書き換えません。',
    preserveLead: true,
    source: page?.source ?? null,
    actions: [
      skyButton,
      // Back to the whole world, keeping the city in hand (its ring and its rail stay).
      workspaceButton(doc, { text: '全体に戻る', onClick: () => goToWorld() }),
    ],
  });
  const notices = el(doc, 'div', { className: 'bb-world-hud', attrs: { 'aria-live': 'polite' } });
  const legend = el(doc, 'div', { className: 'bb-world-legend', attrs: { 'aria-label': '凡例' } });
  for (const [state, label] of Object.entries(STATE_LABELS)) {
    const chip = el(doc, 'span', { className: `bb-world-chip is-${state}`, text: label });
    legend.append(chip);
  }
  legend.append(el(doc, 'span', { className: 'bb-world-chip is-flag', text: '赤い旗＝任せたのに訂正・取り消し' }));
  // Shown once a city's work is open.
  const workLegend = el(doc, 'div', { className: 'bb-world-legend is-work', attrs: { 'aria-label': '仕事の凡例' } });
  workLegend.hidden = true;
  for (const state of WORK_STATES.slice(0, 3)) workLegend.append(el(doc, 'span', { className: `bb-world-chip is-work-${state.key}`, text: `${state.label}（記録上）` }));
  workLegend.append(
    el(doc, 'span', { className: 'bb-world-chip is-sign', text: '？の札＝把握できていないことがある' }),
    el(doc, 'span', { className: 'bb-world-chip is-ring', text: '破線の輪＝本文に人物（担当欄は未接続）' }),
    el(doc, 'span', { className: 'bb-world-chip is-road', text: '実線＝記録された関係・破線＝推定' }),
  );
  // The stations' legend, in the owner's words once the vocabulary is read (AC-08).
  const exitLegendList = el(doc, 'ul', { className: 'bb-world-exit-legend', attrs: { 'aria-label': '駅の見方' } });
  const renderExitLegend = () => exitLegendList.replaceChildren(...exitLegend(worldVocabulary).map(([className, text]) => el(doc, 'li', { className, text })));
  if (exitsEnabled) renderExitLegend();
  const stage = el(doc, 'div', { className: 'bb-world-stage' });
  const labelsLayer = el(doc, 'div', { className: 'bb-world-labels' });
  stage.append(labelsLayer);
  if (canvasMode) {
    wrap.append(stage);
    canvasUI = createWorldCanvasUI({
      doc, stage, reducedMotion,
      // Tier A: at most three actionable rows stand at the top; the standing limits gather behind one chip.
      questLimit: 3,
      context: {
        purpose: '事業と案件、関連する仕事を地図で確認します。',
        knownCityAction: '都市を選ぶと、その事業の区画に入ります。',
        unavailableCity: '現在、選べる事業を確認できません。詳しい状況は「世界の見方」で確認できます。',
      },
      onReset: () => { goToWorld(); clearAll(); },
      onCity: (code) => {
        if (!code) { goToWorld(); clearAll(); return; }
        const business = businessOf(code);
        if (business) openCity(business, scene?.selectKey({ code })?.center ?? null);
      },
      onSky: (mode) => {
        skyIndex = Math.max(0, SKY_MODES.findIndex((entry) => entry.value === mode));
        renderSkyButton();
        scene?.setSky(SKY_MODES[skyIndex].value);
        district?.setSky(SKY_MODES[skyIndex].value);
      },
      onDismissTask: () => dismissTask(),
    });
    const help = el(doc, 'div');
    help.append(el(doc, 'p', { text: 'ドラッグで移動、ホイールで寄る・離れる、右ドラッグで回転。都市を選ぶと区画に入ります。右端から詳細と絞り込みを開けます。Escで詳細を閉じ、その後は通り・区画・全体の順に戻ります。ここから記録は書き換えません。' }));
    help.append(el(doc, 'p', { text: '左下の「いまの動き」は、見ている階層で中身が変わります。世界では仕事が進行中の事業、事業の中では仕事の進みと通り（仕事の集まり）ごとの様子、通りに寄ると、どのAIがどの仕事にいてどうしているかを出します。「進行中」「待ち」はタスクの記録の言葉です。AIを「動いている」と出すのは、進行中のタスクと5分以内の稼働の知らせが一致したときだけです。' }));
    help.append(legend, workLegend);
    workLegend.hidden = false;
    const list = el(doc, 'ul');
    for (const [, text] of DISTRICT_LEGEND) list.append(el(doc, 'li', { text }));
    help.append(list);
    if (exitsEnabled) help.append(exitLegendList);
    if (page?.source) help.append(el(doc, 'p', { text: page.source }));
    canvasUI.setHelp([help]);
  } else {
    const panelId = `bb-world-legend-${++legendPanelSequence}`;
    const legendPanel = el(doc, 'section', {
      className: 'bb-world-legend-panel',
      attrs: { id: panelId, 'aria-label': '世界の見方と凡例', tabindex: '-1' },
    });
    legendPanel.hidden = true;
    legendPanel.inert = true;
    workLegend.hidden = false;
    legendPanel.append(el(doc, 'p', { text: '事業を都市、案件を区画、判断の種類を広場の建物として描いています。都市を選ぶとその事業の区画に入り、仕事（タスク）が通りに面した現場として建ち、記録から把握できていないことが街の様子で見えます。' }), legend, workLegend, el(doc, 'p', { className: 'bb-world-legend-pulse', text: '左下の「いまの動き」は、世界・事業・通り（仕事の集まり）の順に、見ている階層の動きを出します。「進行中」「待ち」はタスクの記録の言葉で、AIを「動いている」と出すのは、進行中のタスクと5分以内の稼働の知らせが一致したときだけです。' }));
    const legendToggle = el(doc, 'button', {
      className: 'bb-world-legend-toggle', text: '？',
      attrs: { type: 'button', title: '世界の見方と凡例', 'aria-label': '世界の見方と凡例', 'aria-controls': panelId, 'aria-expanded': 'false' },
    });
    const setLegendOpen = (open) => {
      legendPanel.hidden = !open;
      legendPanel.inert = !open;
      legendToggle.setAttribute('aria-expanded', String(open));
      (open ? legendPanel : legendToggle).focus?.({ preventScroll: true });
    };
    legendToggle.addEventListener('click', () => setLegendOpen(legendPanel.hidden));
    legendPanel.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setLegendOpen(false);
    });
    stage.append(notices, legendToggle, legendPanel);
    wrap.append(header, stage);
  }

  // --- the pulse panel: what moves at the scale the viewer is at (story-world-three-scales-v1) ------
  const pulsePanel = createPulsePanel(doc, {
    onWorld: () => { goToWorld(); clearAll(); },
    onCity: () => leaveStreet(),
    onEnterCity: (code) => {
      const business = businessOf(code);
      if (business) enterFromRail(business);
    },
    onStreet: (key) => {
      const business = businessOf(current.code);
      if (business) showStreet(business, key);
    },
    onSite: (taskId) => {
      const business = businessOf(current.code);
      if (business) openSiteById(business, taskId, { focus: true });
    },
    onFold: () => applyPulseInset(),
  });
  pulsePanel.hide();
  stage.append(pulsePanel.node);
  let pulseReady = false;
  let pulseShown = null;
  const NOT_CONNECTED_PULSE = 'この画面は仕事の記録につながっていないため、動きは出していません（動きが無いとは確認できません）。';
  /** Draws the panel for where the viewer is; a redraw with nothing changed is skipped (focus and scroll stay). */
  function refreshPulse() {
    if (disposed || !pulseReady) return;
    const business = current.level !== 'world' && current.code ? businessOf(current.code) : null;
    let view;
    if (!business) {
      view = { level: 'world', world: worldPulse(knownBusinesses, workSummaries), connected: workConnected, agents: worldAgentPulseLine(agentsProjection) };
    } else {
      const work = workCache.get(business.code);
      if (workConnected === false || work?.status === 'not_connected') view = { level: 'city', state: NOT_CONNECTED_PULSE };
      else if (!work) view = { level: 'city', state: null };
      else if (work.status !== 'ok' || !['complete', 'partial'].includes(work.reads.tasks.state)) view = { level: 'city', state: '仕事の記録を読めないため、動きは出していません（動きが無いとは確認できません）。' };
      else {
        const pulse = districtPulse(work.sites);
        const street = current.street !== null ? pulse.streets.find((entry) => entry.key === current.street) ?? null : null;
        if (current.street !== null && !street) {
          // The street is gone from the records read now: back to the whole district.
          current.street = null;
          current.focus = null;
        }
        const partial = work.reads.tasks.state === 'partial';
        view = street ? { level: 'street', street, sites: work.sites, partial } : { level: 'city', pulse, partial };
      }
    }
    const key = JSON.stringify([business?.code ?? null, view, business ? null : knownBusinesses.length]);
    if (key === pulseShown) return;
    pulseShown = key;
    if (view.level === 'world') pulsePanel.showWorld(view);
    else if (view.level === 'street') pulsePanel.showStreet({ business, ...view });
    else pulsePanel.showCity({ business, ...view });
    applyPulseInset();
  }
  function applyPulseInset() {
    scene?.setViewInset(pulseInset());
  }
  // A heartbeat grows old while the panel is open.
  const pulseTimer = setInterval(() => { if (current.level !== 'world') refreshPulse(); }, 30000);
  pulseTimer.unref?.();
  /** How much of the stage's left the open panel covers, so the district is framed clear of it. */
  const pulseInset = () => {
    const rect = pulsePanel.node.getBoundingClientRect?.();
    return pulsePanel.node.hidden || !rect?.width || rect.height < 80 ? 0 : rect.width + 40;
  };

  const onRootEscape = (event) => {
    if (!canvasMode || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (!canvasUI.dismissOverlay()) goUp();
  };
  wrap.addEventListener('keydown', onRootEscape, true);

  let agentRailActive = false;
  function showRail(nodes, { agentDetail = false } = {}) {
    if (disposed) return;
    agentRailActive = agentDetail;
    if (canvasUI) canvasUI.showRail(nodes, { title: agentDetail ? 'AI の詳細' : undefined });
    else rail?.replaceChildren(...nodes);
  }
  /**
   * With nothing chosen, the rail lists the ways in (AC-19): one button per business, the ones with the
   * most work to check first. The count orders the list; it is not a score.
   */
  let workSummaries = {};
  const showEmptyRail = () => {
    if (!knownBusinesses.length) {
      showRail([workspaceDetailEmpty(doc, { mark: '◇', title: '都市や建物を選ぶと、ここに出ます', text: 'ドラッグで移動、ホイールで寄る・離れる、右ドラッグで回転します。Escで全体に戻ります。' })]);
      return;
    }
    const noteOf = (business) => {
      const summary = workSummaries[business.code];
      if (!summary) return { text: workConnected === false ? '' : '仕事は区画で読みます', count: -1 };
      if (summary.state !== 'complete' && summary.state !== 'partial') return { text: '仕事を読めない（0件とは確認できません）', count: -1, muted: true };
      const needs = summary.needs_check?.length ?? 0;
      const signs = workSigns(summary);
      const parts = [...(needs ? [] : [Number.isInteger(summary.open) ? `未完了 ${summary.open}` : '未完了の件数は未確認']), ...signs.map((sign) => sign.text)];
      return { text: parts.join('・'), count: needs, signs: signs.length > 0 };
    };
    const rows = knownBusinesses
      .map((business) => ({ business, note: noteOf(business) }))
      .sort((a, b) => b.note.count - a.note.count || a.business.name.localeCompare(b.business.name, 'ja'));
    const list = el(doc, 'ul', { className: 'bb-world-entrances' });
    for (const { business, note } of rows) {
      const item = el(doc, 'li', { className: 'bb-world-entrance' });
      const button = workspaceButton(doc, { text: `${business.name}の区画に入る ›`, onClick: () => enterFromRail(business) });
      item.append(button);
      if (note.text) item.append(el(doc, 'span', { className: `bb-world-entrance-note${note.count > 0 ? ' is-check' : ''}${note.muted ? ' is-muted' : ''}`, text: note.text }));
      if (note.signs) item.append(workspaceButton(doc, { text: '札の意味 ›', variant: 'quiet', onClick: () => showSignMeaning(business) }));
      list.append(item);
    }
    showRail([
      workspaceRailHead(doc, { kicker: '区画の入口', title: 'どの区画に入りますか', lead: '下のボタン、または地図の都市（建物や名前）を押すと、その事業の区画に入ります。Escで一つ上に戻ります。' }),
      workspaceRailBlock(doc, { title: '事業', content: list }),
    ]);
  };
  // The businesses are not known yet here (the list is drawn again once the world is built).
  showRail([workspaceDetailEmpty(doc, { mark: '◇', title: '都市や建物を選ぶと、ここに出ます', text: 'ドラッグで移動、ホイールで寄る・離れる、右ドラッグで回転します。Escで全体に戻ります。' })]);

  /**
   * What a city's signs mean (story-world-sign-meaning-v1): pressing 要確認 or 一部だけ読めた over a city
   * opens, without entering it, which gaps the open work shows and how to correct them, and why the
   * work was read only in part.  From there the district opens on one kind of gap.
   */
  function showSignMeaning(business) {
    if (!business) return;
    const summary = workSummaries[business.code];
    const blocks = workSignBlocks(doc, {
      summary,
      onEnter: () => enterFromRail(business),
      onSelectGap: (kind) => {
        enterFromRail(business);
        showFocus(business, { kind });
      },
    });
    if (!blocks.length) return;
    clearAll();
    showRail([
      workspaceRailHead(doc, { kicker: `${business.name}の札`, title: '札の意味と、次にすること', lead: '地図の札は、タスクの記録と、その読み込みの状態から出しています。' }),
      ...blocks,
      workspaceRailBlock(doc, { title: '', content: workspaceButton(doc, { text: '← 区画の入口に戻る', variant: 'quiet', onClick: () => showEntrances() }) }),
    ]);
    canvasUI?.openRail();
  }

  /** The entrances of the districts, the ones with the most work to check first, in the opened rail. */
  function showEntrances() {
    if (current.level !== 'world') goToWorld();
    clearAll();
    canvasUI?.openRail();
  }

  function enterFromRail(business) {
    const picked = scene?.selectKey({ code: business.code });
    openCity(business, picked?.center ?? null);
  }

  let proofs = new Map();
  let placement = { byBusiness: new Map(), unplaced: [] };
  /** Judgments the host kept back because they are not this organization's (organization mode only). */
  let withheld = 0;
  /** Whether the host gave judgments at all (an organization web does not: they stay on each Mac). */
  let judgmentsConnected = false;
  /** Why the judgments could not be read, for the plaza: `{ title, text, short }`, or null when read. */
  let judgmentsUnavailable = null;

  function judgmentText(item, fallback) {
    const textValue = item?.proof?.interruption?.question_display_text ?? item?.proof?.decision?.summary ?? fallback;
    const suffix = item?.conversation_moved_on_at ? '（会話で先に進んだ）' : item?.answer ? '（回答済み）' : isWaiting(item) ? '（あなたを待っています）' : '';
    return `${textValue}${suffix}`;
  }

  /** 判断の履歴 itself, by the host's own route (`#value-proofs` here, `?screen=value-proofs` in an organization web). */
  function historyLink() {
    return el(doc, 'a', { className: 'bb-world-rail-link', text: '「判断の履歴」で開く', attrs: { href: judgmentHref(null) } });
  }

  /** Descends to the same judgment in the host's 判断の履歴. */
  function decisionLink(decisionAttemptId) {
    const link = el(doc, 'a', { className: 'bb-world-rail-link', text: '「判断の履歴」でこの判断を開く', attrs: { href: judgmentHref(decisionAttemptId) } });
    return link;
  }

  /** Descends to the same project in プロジェクトと関係者 (the shell opens `#projects?project=`). */
  function projectLink(project, label) {
    return el(doc, 'a', { className: 'bb-world-rail-link', text: label, attrs: { href: projectHref(project) } });
  }

  /** 詳しく見る: the same project in プロジェクトと関係者. */
  function detailBlock(project, label) {
    const content = [projectLink(project, label)];
    return workspaceRailBlock(doc, { title: '詳しく見る', content });
  }

  function judgmentList(entries, describe) {
    const ul = el(doc, 'ul', { className: 'bb-world-rail-list' });
    const sorted = [...entries].sort((a, b) => String(b.item?.proof?.recorded_at ?? '').localeCompare(String(a.item?.proof?.recorded_at ?? '')));
    for (const entry of sorted.slice(0, 15)) {
      const li = el(doc, 'li');
      li.append(el(doc, 'span', { text: judgmentText(entry.item, entry.decision_attempt_id) }));
      li.append(el(doc, 'small', { className: 'bb-world-rail-note', text: describe(entry) }));
      li.append(decisionLink(entry.decision_attempt_id));
      ul.append(li);
    }
    return ul;
  }

  function cityJudgmentBlock(business) {
    const entries = placement.byBusiness.get(business.code) ?? [];
    if (entries.length === 0) {
      return workspaceRailBlock(doc, { title: 'この事業の判断', content: { text: 'この事業のリポジトリで作業した判断の記録はありません。' } });
    }
    return workspaceRailBlock(doc, {
      title: `この事業の判断（${entries.length}件）`,
      content: [
        judgmentList(entries, (entry) => `${SECTION_TEXT[entry.item?.section] ?? '状態不明'}・作業場所 ${entry.workspace}（${BASIS_TEXT[entry.basis]}）`),
        { text: '作業した場所で置いています。判断の対象とは違うことがあります。', className: 'bb-world-rail-caveat' },
      ],
    });
  }

  // --- which city and work site are open (story-world-work-sites-and-gaps-v1) ---
  let knownBusinesses = [];
  /** Whether the host has a task store: true, false (not connected), or null (not known yet / unreadable). */
  let workConnected = null;
  const workCache = new Map();
  const workRequests = new Map();
  const current = { code: null, siteId: null, level: 'world', focus: null, pendingSite: null, detachedSiteId: null, exitId: null, street: null, pendingStreet: null };

  /** Inside a city the notices fold away (they would cover it); its rail carries the sources and times. */
  function setLevel(level) {
    current.level = level;
    notices.hidden = level !== 'world';
    if (canvasMode && level === 'world') updateDistrictNotes(null);
    refreshPulse();
  }

  function setCurrent(code, siteId) {
    current.code = code;
    current.siteId = siteId;
    if (!siteId) current.detachedSiteId = null;
    canvasUI?.setCity(code);
    // The street is passed only while the viewer is close to one, so a host's own selection sees what it always did.
    selection?.write?.({ business: code, site: siteId, ...(code && current.street !== null ? { street: current.street } : {}) });
  }

  function businessOf(code) {
    return knownBusinesses.find((business) => business.code === code) ?? null;
  }

  // --- the tools a business uses (story-world-business-exits-v1) ----------------------------------
  /** Normalized answers by business code; a read in flight is kept so it is asked only once. */
  const exitsCache = new Map();
  const exitsRequests = new Map();
  /** Under each business in the list shown without 3D (AC-09). */
  const fallbackExitSlots = new Map();
  /** The stations of a business for the district: its read tools, or none until read. */
  const stationsFor = (code) => (exitsEnabled ? exitsCache.get(code)?.exits ?? [] : undefined);

  function fallbackExitSlot(business) {
    const slot = el(doc, 'div', { className: 'bb-world-fallback-exits' });
    fallbackExitSlots.set(business.code, slot);
    slot.append(exitsRailBlock(doc, { result: exitsCache.get(business.code) ?? null, vocabulary: worldVocabulary }).block);
    return slot;
  }

  function loadExits(business) {
    if (!exitsEnabled || disposed) return;
    const { code } = business;
    if (exitsCache.has(code) || exitsRequests.has(code)) return;
    const request = (async () => {
      try {
        return normalizeBusinessExits(await businessExits(business));
      } catch (error) {
        if (rejectionEndsSession(error)) endSession();
        return { ...normalizeBusinessExits({ status: 'failed', exits: [] }), reason: error instanceof Error ? error.message : 'request_failed' };
      }
    })();
    exitsRequests.set(code, request);
    void request.then((result) => {
      if (disposed || exitsRequests.get(code) !== request) return;
      exitsRequests.delete(code);
      exitsCache.set(code, result);
      fallbackExitSlots.get(code)?.replaceChildren(exitsRailBlock(doc, { result, vocabulary: worldVocabulary }).block);
      // AC-10: an answer for a city that is no longer open does not reopen it.
      if (current.code !== code) return;
      if (districtCode === code && district?.isOpen()) district.setExits(result.exits);
      if (canvasMode || current.level !== 'site') renderCityRail(business);
    });
  }

  /** A picked station: the city details open with that tool's row selected; nothing leaves the world. */
  function selectExit(business, exitId) {
    current.exitId = exitId;
    if (current.level === 'site') {
      canvasUI?.closeTask();
      setCurrent(business.code, null);
      setLevel('city');
    }
    renderCityRail(business, { revealExit: true });
    canvasUI?.openRail();
  }

  /** The registration, engagements, link out and judgments of a city (as before the work layer). */
  function cityRegistrationBlocks(business) {
    const blocks = [];
    const measures = cityMeasures(business, { isFinished, judgments: placement.byBusiness.get(business.code) ?? [] });
    const kind = kindEntry(business.kind);
    const kindText = kind.definition ? `${kind.label}（${kind.definition}）` : kind.label;
    const judgmentText = judgmentsConnected ? `・判断${measures.judgments}件` : '（判断は未接続）';
    blocks.push(workspaceRailBlock(doc, { title: '登録', content: workspaceDefinition(doc, [
      ['分類', kindText],
      ['状態', statusText(business.status)],
      ['コード', business.code],
      ['進行中の案件（都市の広さ）', `${measures.open}件${measures.finished ? `（完了・終了${measures.finished}件は記念公園）` : ''}`],
      ['最近30日の動き（高さ・明かり）', `決定${measures.decisions}件${judgmentText}`],
    ]) }));
    const ul = el(doc, 'ul', { className: 'bb-world-rail-list' });
    for (const engagement of business.engagements) {
      const li = el(doc, 'li', { text: `${engagement.name}（${statusText(engagement.status)}）` });
      li.append(projectLink(engagement, '開く'));
      ul.append(li);
    }
    blocks.push(workspaceRailBlock(doc, { title: '案件（区画）', content: business.engagements.length ? ul : { text: '登録された案件はありません' } }));
    blocks.push(detailBlock(business, '「プロジェクトと関係者」でこの事業を開く'));
    blocks.push(cityJudgmentBlock(business));
    return blocks;
  }

  function workBlocksFor(business) {
    if (workConnected === false) {
      return [workspaceRailBlock(doc, { title: '仕事', content: { text: 'この画面はタスクの正本に接続していないため、都市の中の仕事は描いていません。仕事の件数は未確認です。0件とは確認できません。' } })];
    }
    const work = workCache.get(business.code) ?? null;
    return workCityBlocks(doc, {
      business,
      work,
      onSelectGap: (kind) => showFocus(business, { kind }),
      onSelectStatus: (status) => showFocus(business, { status }),
      onReload: () => {
        workCache.delete(business.code);
        renderCityRail(business);
        void loadWork(business);
      },
    });
  }

  /** Brings a rail block the viewer just asked for into view (the rail may be scrolled down, or below the city). */
  function reveal(node) {
    try {
      // Only the rail's own scroller moves: scrollIntoView also scrolled the stage (overflow: hidden) and
      // shifted the whole map up.  Without such a scroller (a host rail in the page) the page scrolls.
      const style = (box) => globalThis.getComputedStyle?.(box)?.overflowY ?? '';
      let box = node?.parentElement ?? null;
      while (box && !/^(auto|scroll)$/u.test(style(box))) box = box.parentElement;
      if (!box) {
        node?.scrollIntoView?.({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
        return;
      }
      const top = node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      box.scrollTo({ top, behavior: reducedMotion ? 'auto' : 'smooth' });
    } catch {
      // Without scrolling the block is still in the rail.
    }
  }

  function renderCityRail(business, { revealFocus = false, revealExit = false } = {}) {
    const blocks = [workspaceRailHead(doc, { kicker: `事業・${kindEntry(business.kind).label}`, title: business.name, lead: business.purpose ?? undefined })];
    let focusBlock = null;
    const work = workCache.get(business.code);
    if (current.focus && work?.status === 'ok') {
      const ids = new Set(focusIdsFor(work, current.focus));
      const sites = work.sites.filter((site) => ids.has(site.task_id));
      const label = 'purpose' in current.focus
        ? current.focus.purpose ? `通り「${current.focus.purpose}」の仕事` : '何のための仕事か未記録の仕事'
        : current.focus.kind
          ? sites[0]?.gaps.find((gap) => gap.kind === current.focus.kind)?.label ?? current.focus.kind
          : `記録上の状態「${WORK_STATES.find((state) => state.key === current.focus.status)?.label ?? current.focus.status}」`;
      blocks.push(focusBlock = workPickBlock(doc, {
        title: `${label} ${sites.length}件`,
        sites,
        note: '該当する仕事を街の中で濃く、ほかを薄く出しています。選ぶと、その仕事の根拠が開きます。',
        onSelectSite: (taskId) => openSiteById(business, taskId, { focus: true }),
      }));
      blocks.push(workspaceRailBlock(doc, { title: '', content: workspaceButton(doc, { text: 'すべての仕事を表示', onClick: () => showFocus(business, null) }) }));
    }
    const growth = growthFor(business.code);
    if (growth) blocks.push(workGrowthBlock(doc, growth));
    blocks.push(...workBlocksFor(business));
    if (canvasMode && work?.status === 'ok' && ['complete', 'partial'].includes(work.reads.tasks.state)) {
      // The canvas objects have an equivalent keyboard/touch entry for every
      // actual record, including completed/cancelled work outside open-work filters.
      const directory = el(doc, 'details', { className: 'bb-world-task-directory' });
      directory.append(el(doc, 'summary', { text: `仕事を選ぶ（${work.reads.tasks.state === 'partial' ? '読めた範囲 ' : ''}${work.sites.length}件）` }));
      directory.append(workPickBlock(doc, { title: '仕事の記録', sites: work.sites, onSelectSite: (taskId) => openSiteById(business, taskId, { focus: true }) }));
      blocks.push(directory);
    }
    blocks.push(...cityRegistrationBlocks(business));
    let exitRow = null;
    if (exitsEnabled) {
      const tools = exitsRailBlock(doc, { result: exitsCache.get(business.code) ?? null, vocabulary: worldVocabulary, selectedId: current.exitId });
      blocks.push(tools.block);
      exitRow = tools.selectedRow;
    }
    showRail(blocks);
    if (revealFocus) reveal(focusBlock ?? blocks[0]);
    if (revealExit && exitRow) reveal(exitRow);
  }

  /** The open tasks a focus picks: a kind of gap, or a recorded state; null for all. */
  function focusIdsFor(work, focus) {
    if (!focus || work?.status !== 'ok') return null;
    // A street's sign (story-world-clickable-honesty-v1 AC-05): the work the sign counts, done or not.
    if ('purpose' in focus) return work.sites.filter((site) => site.work.status !== 'cancelled' && purposeOf(site) === focus.purpose).map((site) => site.task_id);
    return focus.kind
      ? work.summary.gaps?.[focus.kind] ?? []
      : work.sites.filter((site) => site.work.open && site.work.status === focus.status).map((site) => site.task_id);
  }

  /** What a work is for, as the district groups it into streets (null for the unlabelled by the gate). */
  function purposeOf(site) {
    return typeof site.purpose_label === 'string' && site.purpose_label.trim() ? site.purpose_label.trim() : null;
  }

  function showFocus(business, focus) {
    // Another way of picking work (a kind of gap, a state, or all of it) steps back from the street.
    if (current.street !== null) {
      current.street = null;
      district?.leaveStreet();
      setCurrent(current.code, current.siteId);
    }
    current.focus = focus;
    district?.focus(focusIdsFor(workCache.get(business.code), focus));
    renderCityRail(business, { revealFocus: true });
    refreshPulse();
  }

  /** Back from a work's details to its district or street, without leaving either. */
  function closeSite() {
    if (current.level !== 'site') return;
    canvasUI?.closeTask();
    district?.clearSelection();
    setCurrent(current.code, null);
    setLevel('city');
  }

  /**
   * The third scale: comes close to one gathering of work (a street; '' is the unlabelled lots).  Its work
   * stays vivid and the rest fades, and the panel says which agent is on which work and how.
   */
  function showStreet(business, key) {
    const work = workCache.get(business.code);
    if (work?.status !== 'ok' || !work.sites.some((site) => site.work.status !== 'cancelled' && (purposeOf(site) ?? '') === key)) return false;
    closeSite();
    current.street = key;
    current.focus = { purpose: key || null };
    setCurrent(business.code, null);
    district?.focus(focusIdsFor(work, current.focus));
    district?.enterStreet(key);
    renderCityRail(business);
    refreshPulse();
    return true;
  }

  function leaveStreet() {
    const business = current.code ? businessOf(current.code) : null;
    if (!business || current.street === null) return;
    closeSite();
    current.street = null;
    current.focus = null;
    setCurrent(business.code, null);
    district?.focus(null);
    district?.leaveStreet();
    renderCityRail(business);
    refreshPulse();
  }

  // --- the district grows (AC-22〜24): what changed since this viewer was last inside -------------
  // The last state seen is a per-viewer convenience kept in this browser; nothing is lost if it forgets.
  const districtGrowth = new Map();
  const snapshotKey = (code) => `brainbase.world.district.${code}`;
  function readSnapshot(code) {
    try {
      return JSON.parse(globalThis.localStorage?.getItem(snapshotKey(code)) ?? 'null');
    } catch {
      return null;
    }
  }
  function writeSnapshot(code, snapshot) {
    try {
      globalThis.localStorage?.setItem(snapshotKey(code), JSON.stringify(snapshot));
    } catch {
      // Without storage the district shows no changes next time.
    }
  }
  const liveSites = (work) => (work?.status === 'ok' && work.reads.tasks.state === 'complete' ? work.sites : null);
  /** Compares against what this viewer last saw, then remembers what they see now. */
  function noteGrowth(code, work, previous) {
    const sites = liveSites(work);
    if (!sites) {
      districtGrowth.delete(code);
      return null;
    }
    const at = new Date().toISOString();
    const changes = districtChanges(previous, sites, at);
    const growth = { stage: districtStage(sites), changes, seen: districtSnapshot(sites, at) };
    districtGrowth.set(code, growth);
    writeSnapshot(code, growth.seen);
    return growth;
  }
  const growthFor = (code) => districtGrowth.get(code) ?? null;

  // AC-23: coming back from the task screen with the district open, read its work again and answer.
  async function recheckDistrict() {
    const code = current.level !== 'world' ? current.code : null;
    const business = code ? businessOf(code) : null;
    if (!business || (!canvasMode && !district?.isOpen())) return;
    const previous = growthFor(code)?.seen ?? readSnapshot(code);
    const request = Symbol(code);
    workRequests.set(code, request);
    const result = await readWorld(`/api/extensions/world/businesses/${encodeURIComponent(code)}/work`);
    if (disposed || workRequests.get(code) !== request) return;
    const work = result.ok ? result.data : { status: 'unavailable', reason: result.error };
    workCache.set(code, work);
    if (current.code !== code || current.level === 'world') return;
    updateDistrictNotes(work);
    scene?.showWork(code, work);
    refreshPulse();
    if (districtCode === code && district?.isOpen()) {
      district.refresh(business, work, { neighbours: new Map(knownBusinesses.map((entry) => [entry.code, entry.name])), exits: stationsFor(business.code) });
      const growth = noteGrowth(code, work, previous);
      district.celebrate(growth?.changes ?? null);
      district.focus(focusIdsFor(work, current.focus));
    }
    if (current.siteId) {
      const siteId = current.siteId;
      if (openSiteById(business, siteId, { select: false })) return;
      dismissTask();
      setCanvasNote('district:selection', { label: '選択中の仕事', tone: 'warning', summary: '選択中の仕事を現在の読込で確認できません', text: '選択中の仕事を現在の読み込み結果で確認できません。削除されたとは限りません。詳細から読み込み状態を確認してください。' });
    }
    renderCityRail(business);
  }

  const onVisible = () => {
    if (doc.visibilityState !== 'visible') return;
    scheduleAgentExpiry();
    void recheckDistrict();
  };
  // Hosts may hand in a document without events (tests, server rendering); the recheck is then off.
  doc.addEventListener?.('visibilitychange', onVisible);

  // --- inside a district (AC-11): the world rests behind it while it is open ---------------------
  let district = null;
  let districtCode = null;
  function enterDistrict(business, work) {
    if (!scene || !work || work.status === 'not_connected') return false;
    district ??= createDistrictView({
      doc,
      stage,
      reducedMotion,
      onPick: (site) => {
        const owner = businessOf(current.code);
        if (owner) openSite(owner, site);
      },
      onClear: () => {
        const owner = businessOf(current.code);
        if (owner && current.level === 'site') openCity(owner, null);
      },
      onEscape: goUp,
      focusSelection: !canvasMode,
      showChrome: !canvasMode,
      onProjectSelection: (anchor) => {
        if (anchor.taskId === current.siteId && current.detachedSiteId !== current.siteId) canvasUI?.setTaskAnchor(anchor);
        else if (!anchor.visible && !current.siteId) canvasUI?.setTaskAnchor({ visible: false });
      },
      // A street's sign lists its work; the hall and its plaza open what the business is for.
      onPickStreet: ({ key }) => {
        const owner = businessOf(current.code);
        if (owner) showStreet(owner, key);
      },
      onPickHall: () => {
        if (current.level === 'site') goUp();
        openCurrentCityRail();
      },
      ...(exitsEnabled ? {
        exitLegend: exitLegend(worldVocabulary),
        onPickExit: (exitId) => {
          const owner = businessOf(current.code);
          if (owner) selectExit(owner, exitId);
        },
      } : {}),
    });
    district.setSky(SKY_MODES[skyIndex].value);
    scene.setPaused(true);
    if (districtCode !== business.code || !district.isOpen()) {
      district.setViewInset({ left: pulseInset() });
      district.show(business, work, { neighbours: new Map(knownBusinesses.map((entry) => [entry.code, entry.name])), exits: stationsFor(business.code) });
      districtCode = business.code;
      if (current.street !== null) district.enterStreet(current.street);
      const growth = growthFor(business.code) ?? noteGrowth(business.code, work, readSnapshot(business.code));
      district.celebrate(growth?.changes ?? null);
    }
    district.focus(focusIdsFor(work, current.focus));
    return true;
  }

  function leaveDistrict() {
    if (!district?.isOpen()) return;
    district.hide();
    districtCode = null;
    scene?.setPaused(false);
  }

  async function loadWork(business) {
    if (workConnected === false || workCache.has(business.code)) return workCache.get(business.code) ?? null;
    const request = Symbol(business.code);
    workRequests.set(business.code, request);
    const result = await readWorld(`/api/extensions/world/businesses/${encodeURIComponent(business.code)}/work`);
    if (disposed || workRequests.get(business.code) !== request) return null;
    const work = result.ok ? result.data : { status: 'unavailable', reason: result.error };
    if (work?.status === 'not_connected') workConnected = false;
    workCache.set(business.code, work);
    if (current.code !== business.code) return work;
    if (current.level !== 'world') updateDistrictNotes(work);
    scene?.showWork(business.code, work);
    refreshPulse();
    if (current.level !== 'world') {
      if (districtCode === business.code && district?.isOpen()) {
        district.refresh(business, work, { neighbours: new Map(knownBusinesses.map((entry) => [entry.code, entry.name])), exits: stationsFor(business.code) });
        district.focus(focusIdsFor(work, current.focus));
      } else enterDistrict(business, work);
    }
    if (current.pendingStreet !== null && current.level !== 'world') {
      const street = current.pendingStreet;
      current.pendingStreet = null;
      showStreet(business, street);
    }
    if (current.pendingSite && current.level !== 'world') {
      const siteId = current.pendingSite;
      current.pendingSite = null;
      if (openSiteById(business, siteId)) return work;
      setCanvasNote('district:selection', { label: '選択中の仕事', tone: 'warning', summary: '保存された仕事を現在の読込で確認できません', text: '保存された仕事を現在の読み込みで確認できません。削除とは断定せず、区画の読み込み状態を確認してください。' });
    }
    if (current.level !== 'site') renderCityRail(business);
    return work;
  }

  /** Opens a city: its rail, and its district once its work is read (the district is where its work is). */
  function openCity(business, center, { zoom = 2.8 } = {}) {
    canvasUI?.closeTask();
    current.pendingSite = null;
    current.pendingStreet = null;
    if (current.code !== business.code) {
      current.focus = null;
      current.street = null;
      current.exitId = null;
      leaveDistrict();
    }
    setCurrent(business.code, null);
    setLevel('city');
    const work = workCache.get(business.code);
    updateDistrictNotes(work ?? null);
    if (districtCode === business.code && district?.isOpen()) {
      // Close to a street the view stays there; otherwise the standard presentation steps back to the gate.
      if (current.street !== null || canvasMode) district.clearSelection();
      else district.home();
      if (current.street !== null && !canvasMode) district.enterStreet(current.street);
      district.focus(focusIdsFor(work, current.focus));
    } else {
      if (center) scene?.flyTo(new THREE.Vector3(center.x, 0, center.z), zoom);
      if (work) {
        scene?.showWork(business.code, work);
        enterDistrict(business, work);
      }
    }
    renderCityRail(business);
    loadExits(business);
    if (!work) void loadWork(business);
  }

  function openSite(business, site, { select = true, focus = false } = {}) {
    setCurrent(business.code, site.task_id);
    setLevel('site');
    const drawable = Boolean(scene && districtCode === business.code && site.work.status !== 'cancelled');
    const detached = !drawable || focus || (!select && current.detachedSiteId === site.task_id);
    current.detachedSiteId = detached ? site.task_id : null;
    if (select && drawable) district?.select(site.task_id);
    const work = workCache.get(business.code);
    const back = workspaceButton(doc, { text: `← ${business.name}の区画に戻る`, onClick: () => goUp() });
    const head = workspaceRailHead(doc, { kicker: `${business.name} の仕事（タスク）`, title: site.title, sub: `記録上：${site.work.label}${site.gaps.length ? `・把握できていないこと${site.gaps.length}種` : ''}` });
    const nodes = [head, ...(canvasMode && detached ? [el(doc, 'p', { text: drawable ? '一覧から選んだ仕事の記録を、地図の位置とは独立して表示しています。' : 'この仕事は地図上に描いていません。記録の詳細を表示しています。' })] : []), ...workSiteBlocks(doc, { business, site, readAt: work?.reads?.tasks?.read_at ?? null, taskHref })];
    if (canvasUI) {
      renderCityRail(business);
      // WebGL fallback keeps the complete task inspectable in the same nonmodal surface.
      if (detached) {
        const rect = stage.getBoundingClientRect();
        canvasUI.setTaskAnchor({ x: rect.width / 2, y: rect.height / 2, visible: true, unanchored: true });
      }
      canvasUI.showTask(nodes, { focus });
    } else {
      showRail([head, workspaceRailBlock(doc, { title: '', content: back }), ...nodes.slice(1)]);
      reveal(head);
    }
  }

  function openSiteById(business, taskId, options) {
    const work = workCache.get(business.code);
    const site = work?.status === 'ok' ? work.sites.find((entry) => entry.task_id === taskId) : null;
    if (!site) return false;
    openSite(business, site, options);
    return true;
  }

  function dismissTask() {
    canvasUI?.closeTask();
    district?.clearSelection();
    if (current.level !== 'site') return;
    const business = businessOf(current.code);
    setCurrent(current.code, null);
    setLevel('city');
    if (business) renderCityRail(business);
  }

  /** The whole world again, with the open city kept in hand (ring and rail stay). */
  function goToWorld() {
    canvasUI?.closeTask();
    current.pendingSite = null;
    current.pendingStreet = null;
    if (current.street !== null) {
      current.street = null;
      current.focus = null;
    }
    leaveDistrict();
    setLevel('world');
    if (current.code) {
      const business = businessOf(current.code);
      scene?.selectKey({ code: current.code });
      if (business) renderCityRail(business);
      setCurrent(current.code, null);
    } else {
      scene?.clearSelection();
      showEmptyRail();
    }
    scene?.resetView();
  }

  function clearAll() {
    scene?.clearSelection();
    canvasUI?.closeTask();
    current.pendingSite = null;
    current.pendingStreet = null;
    current.street = null;
    setCurrent(null, null);
    setLevel('world');
    current.focus = null;
    current.exitId = null;
    showEmptyRail();
  }

  /** One level up: a work site → its street or district, a street → its district, a district → the whole world (city kept), the world → nothing selected. */
  function goUp() {
    const business = current.code ? businessOf(current.code) : null;
    if (business && current.level === 'site') {
      if (canvasMode) { dismissTask(); return; }
      district?.clearSelection();
      openCity(business, null);
      return;
    }
    if (business && current.level === 'city' && current.street !== null) {
      leaveStreet();
      return;
    }
    if (business && current.level === 'city') {
      goToWorld();
      return;
    }
    scene?.clearSelection();
    clearAll();
    scene?.resetView();
  }

  function restoreSelection() {
    const saved = selection?.read?.() ?? {};
    const business = saved.business ? businessOf(saved.business) : null;
    if (!business) return;
    const picked = scene?.selectKey({ code: business.code });
    openCity(business, picked?.center ?? null);
    current.pendingStreet = typeof saved.street === 'string' ? saved.street : null;
    if (current.pendingStreet !== null && showStreet(business, current.pendingStreet)) current.pendingStreet = null;
    current.pendingSite = saved.site ?? null;
    if (current.pendingSite && openSiteById(business, current.pendingSite)) current.pendingSite = null;
  }

  async function loadWorkSummary(note) {
    const result = await readWorld('/api/extensions/world/work-summary');
    if (disposed) return;
    if (!result.ok) {
      note('仕事', `仕事の要約を読めません（${result.error}）。都市を選ぶと、その事業の仕事を読みにいきます。0件とは確認できません。`, 'warning', '仕事の要約：読込失敗', null, { incident: true });
      return;
    }
    if (result.data?.status === 'not_connected') {
      workConnected = false;
      refreshPulse();
      note('仕事', 'この画面はタスクの正本に接続していないため、都市の中の仕事は描いていません（0件とは確認できません）。', 'warning', '仕事：未接続（0件とは確認できません）', null, { tier: 'constraint' });
      return;
    }
    if (result.data?.status !== 'ok') {
      note('仕事', `仕事の要約を読めません（${result.data?.reason ?? result.data?.status ?? '理由不明'}）。0件とは確認できません。`, 'warning', '仕事の要約：読めない', null, { incident: true });
      return;
    }
    workConnected = true;
    const summaries = { ...(result.data.businesses ?? {}) };
    // An omitted business is missing data, not an unremarkable city with zero work.
    for (const business of knownBusinesses) {
      if (!summaries[business.code]) summaries[business.code] = { state: 'unavailable', reason: 'summary_missing', open: null, needs_check: null };
    }
    workSummaries = summaries;
    refreshPulse();
    if (current.level === 'world' && !current.code && !agentRailActive) showEmptyRail();
    scene?.setWorkSigns(summaries);
    const entries = Object.values(summaries);
    const readable = entries.filter((entry) => entry.state === 'complete' || entry.state === 'partial');
    const unreadable = entries.length - readable.length;
    const openKnown = readable.every((entry) => Number.isInteger(entry.open) && entry.open >= 0);
    const open = openKnown ? readable.reduce((sum, entry) => sum + entry.open, 0) : null;
    const needsKnown = readable.every((entry) => Array.isArray(entry.needs_check));
    const needs = readable.reduce((sum, entry) => sum + (entry.needs_check?.length ?? 0), 0);
    const cities = readable.filter((entry) => entry.needs_check?.length).length;
    const partial = readable.filter((entry) => entry.state === 'partial').length;
    // Which kinds of gap, across the businesses read: what is not visible, not how bad it is.
    const kinds = new Map();
    for (const entry of readable) for (const [kind, ids] of Object.entries(entry.gaps ?? {})) kinds.set(kind, (kinds.get(kind) ?? 0) + ids.length);
    const kindText = [...kinds].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${GAP_SHORT_TEXT[kind] ?? kind}${count}`).join('・');
    const parts = readable.length
      ? [needsKnown
        ? `未完了の仕事${open === null ? '（件数未確認）' : `${open}件`}のうち${needs}件（${cities}事業）に、記録から把握できていないことがあります（？の札${kindText ? `。内訳：${kindText}` : ''}）`
        : '仕事の要約に記録の要確認件数がなく、件数は未確認です']
      : [];
    if (unreadable) parts.push(`${readable.length ? '' : 'どの事業の仕事も読めませんでした。'}仕事を読めなかった事業${unreadable}件（灰色の札。0件とは確認できません）`);
    if (partial) parts.push(`一部だけ読めた事業${partial}件`);
    note('仕事', `${parts.join('。')}。「止まっている」という意味ではありません（${shortTimeText(result.data.as_of)}時点）。`);
    if (canvasMode) {
      if (!needsKnown) note('記録の確認件数', '仕事の要約に記録の要確認件数がありません。確認事項が0件とは確認できません。', 'warning', '記録の要確認件数：未確認');
      if (!openKnown) note('仕事の件数', '読めた仕事の要約に未完了件数の記録がありません。0件とは確認できません。', 'warning', '未完了の件数：未確認');
      if (unreadable) note('仕事の読込', `仕事を読めなかった事業${unreadable}件。0件とは確認できません。`, 'warning', `仕事が読めない事業 ${unreadable}件`);
      if (partial) {
        const reasons = [...new Set(readable.filter((entry) => entry.state === 'partial').map((entry) => readReasonShort(entry.reason) ?? '理由の記録なし'))].join('・');
        note('仕事の範囲', `一部だけ読めた事業${partial}件（${reasons}）。件数は読めた範囲です。区画の入口で、事業ごとの理由と次にすることを見られます。`, 'warning', `仕事が一部だけ読めた事業 ${partial}件（${reasons}）`, null, { action: { label: '理由を見る', onClick: showEntrances }, tier: 'constraint' });
      }
      if (needs) note('仕事の記録', `読めた未完了の仕事${needs}件（${cities}事業）に、記録から把握できていないことがあります。仕事の失敗や停止を意味しません。`, 'attention', `記録の要確認 ${needs}件・${cities}事業`, null, { action: { label: '区画を選ぶ', onClick: showEntrances } });
    }
  }

  function shortTimeText(value) {
    const at = Date.parse(value ?? '');
    if (!Number.isFinite(at)) return '時点不明';
    const date = new Date(at);
    const pad = (number) => String(number).padStart(2, '0');
    return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function onPick(data, position) {
    if (data.kind === 'agent') {
      showAgent(data.agent);
      return;
    }
    if (data.kind === 'agentHq' || data.kind === 'agentCluster') {
      showAgentsRail(data.kind === 'agentHq' ? 'hq' : 'all');
      return;
    }
    if (data.kind === 'site') {
      openSite(data.business, data.site);
      return;
    }
    if (data.kind === 'city') {
      openCity(data.business, position);
      return;
    }
    if (data.kind === 'engagement') {
      const business = data.business;
      setCurrent(business.code, null);
      setLevel('city');
      scene?.flyTo(new THREE.Vector3(position.x, 0, position.z), 3.6);
      if (!workCache.has(business.code)) void loadWork(business);
      showRail([
        workspaceRailHead(doc, { kicker: `${business.name} の案件`, title: data.engagement.name, lead: data.engagement.summary ?? undefined }),
        workspaceRailBlock(doc, { title: '登録', content: workspaceDefinition(doc, [['状態', statusText(data.engagement.status)], ['Graph ID', data.engagement.id]]) }),
        detailBlock(data.engagement, '「プロジェクトと関係者」でこの案件を開く'),
        workspaceRailBlock(doc, { title: '', content: workspaceButton(doc, { text: `${business.name}の区画に入る`, variant: 'primary', onClick: () => openCity(business, position) }) }),
        cityJudgmentBlock(business),
      ]);
      canvasUI?.openRail();
      return;
    }
    if (data.kind === 'cityJudgments') {
      const business = data.business;
      setCurrent(business.code, null);
      scene?.flyTo(new THREE.Vector3(position.x, 0, position.z), 3.2);
      showRail([
        workspaceRailHead(doc, { kicker: `${business.name} の判断所`, title: `判断 ${data.judgments.length}件`, lead: business.purpose ?? undefined }),
        cityJudgmentBlock(business),
        workspaceRailBlock(doc, { title: '詳しく見る', content: historyLink() }),
      ]);
      canvasUI?.openRail();
      return;
    }
    if (data.kind === 'judgment') {
      const { row, items } = data;
      setCurrent(null, null);
      scene?.flyTo(new THREE.Vector3(0, 0, 0), 2.2);
      const blocks = [workspaceRailHead(doc, {
        kicker: `判断の種類・${STATE_LABELS[row.state] ?? row.state}`,
        title: rowLabel(row),
        sub: `最新 ${row.latest_recorded_at?.slice(0, 16).replace('T', ' ') ?? '不明'}`,
      })];
      blocks.push(workspaceRailBlock(doc, {
        title: '件数',
        content: workspaceDefinition(doc, [
          ['聞かずに進めた', `${row.counts.continued}件`],
          ['あなたに戻した', `${row.counts.returned}件`],
          ['評価済み', `${row.counts.rated}件`],
          ['訂正・取り消し', `${row.counts.corrected_or_reverted}件`],
        ]),
      }));
      const ul = el(doc, 'ul', { className: 'bb-world-rail-list' });
      for (const ref of items.slice(0, 12)) {
        const li = el(doc, 'li', { text: judgmentText(proofs.get(ref.decision_attempt_id), ref.decision_attempt_id) });
        li.append(decisionLink(ref.decision_attempt_id));
        ul.append(li);
      }
      blocks.push(workspaceRailBlock(doc, { title: '判断（新しい順）', content: items.length ? ul : { text: '判断はありません' } }));
      blocks.push(workspaceRailBlock(doc, {
        title: '詳しく見る',
        content: historyLink(),
      }));
      showRail(blocks);
      canvasUI?.openRail();
      return;
    }
    if (data.kind === 'plaza') {
      setCurrent(null, null);
      scene?.flyTo(new THREE.Vector3(0, 0, 0), 2.2);
      const blocks = [workspaceRailHead(doc, {
        kicker: '広場',
        title: '判断の種類（全体）',
        lead: '広場には、判断の種類1つにつき建物が1つ建ちます。全事業の判断をまとめたもので、高さは件数、色は任せ方の状態です。事業ごとの判断は、各都市の判断所にあります。',
      })];
      if (judgmentsUnavailable) {
        // Not connected or unreadable: an empty plaza here is not zero judgments (P9).
        blocks.push(workspaceRailBlock(doc, {
          title: judgmentsUnavailable.title,
          content: { text: `${judgmentsUnavailable.text}広場に建物が無いのは、判断が0件だからではありません。` },
        }));
        showRail(blocks);
        canvasUI?.openRail();
        return;
      }
      blocks.push(workspaceRailBlock(doc, {
        title: `どの事業にも置けない判断（${placement.unplaced.length}件）`,
        content: placement.unplaced.length
          ? judgmentList(placement.unplaced, (entry) => `${UNPLACED_REASON_TEXT[entry.reason] ?? entry.reason}${entry.workspace ? `（作業場所 ${entry.workspace}）` : ''}`)
          : { text: 'ありません' },
      }));
      if (withheld) {
        blocks.push(workspaceRailBlock(doc, {
          title: `この世界に出していない判断（${withheld}件）`,
          content: { text: 'この組織の事業で作業したと確かめられない判断です。ほかの会社の仕事が混ざるため、内容も作業場所も出しません。「判断の履歴」では見られます。' },
        }));
      }
      blocks.push(workspaceRailBlock(doc, { title: '詳しく見る', content: historyLink() }));
      showRail(blocks);
      canvasUI?.openRail();
    }
  }

  // --- AI agents (story-world-agents-step1-v1): drawn only when the host gives the projection ------------
  /** One actionable row for the exceptions, or one for a failed read; the normal state stays in help only. */
  function agentNotes(note) {
    const pulse = worldAgentPulseLine(agentsProjection);
    if (agentsProjection.read === 'unavailable') {
      note('AI', `稼働中のAIを読めません（${agentsProjection.reason ?? '理由不明'}）。稼働未確認です。0件とは確認できません。${WORLD_AGENT_SOURCE_TEXT}。`, 'warning', 'AIの稼働：未確認（0件とは確認できません）', null, { incident: true });
      return;
    }
    const counts = worldAgentCounts(agentsProjection);
    const exceptions = [counts.needs_you ? `確認待ち ${counts.needs_you}体` : null, counts.blocked ? `停止中 ${counts.blocked}体` : null].filter(Boolean);
    const text = `${pulse.text}。${WORLD_AGENT_SOURCE_TEXT}。判断の記録（広場）とは別に、各事業の入口と共通本部に立っています。`;
    if (exceptions.length) note('AI', text, 'attention', `AI（Orca投影）：${exceptions.join('・')}`, null, { action: { label: '見る', onClick: () => showAgentsRail('exceptions') } });
    else note('AI', text);
  }
  /** The business (city) an agent's home stands in, a sub-project resolved to its parent city as on the map. */
  function agentBusiness(agent) {
    const code = worldAgentCityCode(agent.home, knownBusinesses);
    return code ? businessOf(code) : null;
  }
  function scheduleAgentExpiry() {
    clearTimeout(agentExpiryTimer);
    const now = Date.now();
    let next = Infinity;
    let changed = false;
    for (const agent of agentsProjection?.agents ?? []) {
      if (expireWorldAgent(agent, now)) {
        scene?.refreshAgent(agent);
        for (const node of wrap.querySelectorAll('[data-world-agent-state]')) {
          if (node.getAttribute('data-world-agent-state') !== agent.id) continue;
          node.textContent = worldAgentStateText(agent);
          const row = node.closest?.('.bb-world-agent-row');
          const card = node.closest?.('.bb-world-agent-state');
          for (const block of [row, card]) {
            block?.classList.remove('is-working', 'is-idle');
            block?.classList.toggle('is-stale', agent.look === 'stale');
            block?.classList.toggle('is-caution', agent.caution);
          }
        }
        changed = true;
      }
      if (agent.stale_at !== null) next = Math.min(next, agent.stale_at);
    }
    if (changed) refreshPulse();
    if (Number.isFinite(next)) {
      agentExpiryTimer = setTimeout(scheduleAgentExpiry, Math.min(next - now, 2147483647));
      agentExpiryTimer.unref?.();
    }
  }

  function showAgent(agent) {
    scene?.selectAgent(agent.id);
    const blocks = worldAgentCardBlocks(doc, agent, { businessName: agentBusiness(agent)?.name ?? null });
    const back = workspaceButton(doc, { text: 'AI一覧に戻る', onClick: () => showAgentsRail('all', { focus: agent.id }) });
    showRail([...blocks, back], { agentDetail: true });
    canvasUI?.openRail();
    const heading = blocks[0].querySelector('h2');
    heading.setAttribute('tabindex', '-1');
    heading.focus?.();
  }

  function agentList(agents, { showLocation = false } = {}) {
    const list = el(doc, 'ul', { className: 'bb-world-agent-list' });
    for (const agent of agents) {
      const item = el(doc, 'li');
      const button = el(doc, 'button', { className: `bb-world-agent-row is-${agent.look}${agent.caution ? ' is-caution' : ''}`, attrs: { type: 'button', 'data-world-agent-id': agent.id } });
      const state = el(doc, 'span', { className: 'bb-world-agent-row-state', text: worldAgentStateText(agent), attrs: { 'data-world-agent-state': agent.id } });
      const business = agent.zone === 'business' ? agentBusiness(agent) : null;
      const name = showLocation ? `${agent.name}（${business?.name ?? '共通本部'}）` : agent.name;
      button.append(worldAgentAvatar(doc, agent), el(doc, 'span', { className: 'bb-world-agent-name', text: name }), state);
      button.addEventListener('click', () => showAgent(agent));
      item.append(button);
      list.append(item);
    }
    return list;
  }

  /** The agents as a list in the rail: the exceptions, those at the headquarters, or all. */
  function showAgentsRail(which = 'all', { focus = null } = {}) {
    if (!agentsProjection) return;
    const agents = agentsProjection.agents.filter((agent) => which === 'exceptions' ? agent.look === 'needs_you' || agent.look === 'blocked' : which === 'hq' ? agent.zone === 'hq' || !agentBusiness(agent) : true);
    const list = agentList(agents);
    showRail([
      workspaceRailHead(doc, { kicker: 'AI（Orca投影）', title: which === 'hq' ? '共通本部' : which === 'exceptions' ? '確認待ち・停止中のAI' : 'AI' }),
      workspaceRailBlock(doc, { title: '', content: agents.length ? list : { text: 'ありません' } }),
      el(doc, 'p', { className: 'bb-world-agent-source', text: WORLD_AGENT_SOURCE_TEXT }),
    ], { agentDetail: true });
    canvasUI?.openRail();
    const buttons = [...list.querySelectorAll('.bb-world-agent-row')];
    (buttons.find((node) => node.getAttribute('data-world-agent-id') === focus) ?? buttons[0])?.focus?.();
  }

  /** Without 3D the agents are a list under the businesses, each opening the same card. */
  function renderAgentList(container) {
    const section = el(doc, 'div', { className: 'bb-world-fallback bb-world-agent-fallback' });
    section.append(el(doc, 'h2', { text: 'AI（Orca投影）' }), agentList(agentsProjection.agents, { showLocation: true }), el(doc, 'p', { className: 'bb-world-agent-source', text: WORLD_AGENT_SOURCE_TEXT }));
    container.append(section);
  }

  // --- the world's sources through the surface cache (INV-1〜4) ------------------------------------
  const surfaceHost = surfaceWindow ?? (typeof doc?.defaultView?.addEventListener === 'function' ? doc.defaultView : undefined);
  const sourcesCache = hostSurface ?? createWorldSurface(scope, { window: surfaceHost });
  const ownsSurface = !hostSurface;
  let attachedView = true;
  let worldNote = null;
  /**
   * Every read of this screen goes through here: a 401/403 on any of them (the sources, the work
   * summary, a district's work) ends the session for the scope, here and in other tabs (INV-1).
   * The host's readers (agents, memory, queues, exits) end it through endSession() in the same way.
   */
  async function readWorld(path) {
    const result = await readJson(fetcher, path);
    if (endsSession(result)) endSession();
    return result;
  }
  /** Ends the session for the scope: the cache is dropped here and in other tabs, and the world is cleared (INV-1). */
  function endSession() {
    sourcesCache.invalidate({ type: 'session-invalidated' });
  }
  /** Reads the businesses and the judgments with their places (one read of the world's sources). */
  async function readSources() {
    const businessesResult = await readWorld(worldBusinessesPath());
    if (disposed) return null;
    // A world drawn from an organization's Graph shows only that organization's judgments: the host keeps
    // the others (another company's work, or unknown) back and sends only how many it kept back.
    const organizationScoped = businessesResult.ok && businessesResult.data?.status === 'ok'
      && businessesResult.data.source?.authority === 'organization_graph';
    if (organizationScoped) {
      const scoped = await readWorld('/api/extensions/world/organization-judgments');
      const available = scoped.ok && scoped.data?.status === 'available';
      return {
        businessesResult,
        withheld: available ? scoped.data.withheld : 0,
        homeResult: available ? { ok: true, data: scoped.data.home } : scoped.ok ? { ok: true, data: { status: 'unavailable', reason: scoped.data?.reason } } : scoped,
        placesResult: available ? { ok: true, data: { status: 'available', places: scoped.data.places } } : { ok: true, data: { status: 'unavailable', reason: scoped.data?.reason } },
      };
    }
    const [homeResult, placesResult] = await Promise.all([
      readWorld('/api/value-proofs/home'),
      readWorld('/api/extensions/world/judgment-places'),
    ]);
    return { businessesResult, withheld: 0, homeResult, placesResult };
  }
  const sessionEnded = (sources) => [sources?.businessesResult, sources?.homeResult, sources?.placesResult].some(endsSession);
  /**
   * Settles one read of the sources: the businesses answering makes it complete (what the judgments
   * could not answer is drawn as such); a failed read is kept apart from the last complete one.
   */
  function settleSources(requestGen, sources) {
    if (!sources) return false;
    if (sessionEnded(sources)) {
      endSession();
      return false;
    }
    if (!sources.businessesResult.ok) return sourcesCache.fail(requestGen, { reason: sources.businessesResult.error, sources });
    return sourcesCache.accept(requestGen, { data: sources, isComplete: true });
  }
  /** Says once, in the notes, how the drawn world stands against the last re-read. */
  let freshnessLine = null;
  /** Takes back what the last re-read said about freshness: only the latest re-read is described. */
  function clearFreshness() {
    let removed = false;
    for (const key of [...canvasNotes.keys()]) {
      if (key.startsWith('最新:')) removed = canvasNotes.delete(key) || removed;
    }
    if (removed) renderCanvasNotes();
    freshnessLine?.remove?.();
    freshnessLine = null;
  }
  function noteFreshness(note, tone, textValue, summary) {
    clearFreshness();
    if (!note) return;
    freshnessLine = note('最新', textValue, tone, summary, null, tone === 'warning' ? { incident: true } : {}) ?? null;
  }
  /** Reads the sources again behind a world already drawn from the cache (revalidating). */
  async function revalidate(drawn) {
    if (disposed || !attachedView) return;
    const requestGen = sourcesCache.begin();
    const sources = await readSources();
    if (disposed) return;
    // A newer read or leaving the screen superseded this one: it is dropped (INV-4).
    if (!settleSources(requestGen, sources)) return;
    const snapshot = sourcesCache.read();
    if (snapshot.state === 'stale_error') {
      noteFreshness(worldNote, 'warning', `${WORLD_STALE_TEXT}（${snapshot.error?.reason ?? '理由不明'}）`, '最新ではありません');
    } else if (snapshot.state === 'ready' && !sameWorldSources(snapshot.data, drawn)) {
      noteFreshness(worldNote, 'attention', WORLD_NEWER_TEXT, '新しい内容があります');
    } else if (snapshot.state === 'ready') {
      // The re-read answered with what is drawn: an earlier 最新ではありません no longer holds.
      clearFreshness();
    }
  }
  let drawnSources = null;
  // Sign-out, 401/403 or an organization switch (here or in another tab) clears the world (INV-1).
  let stopInvalidation = sourcesCache.onInvalidate(function onInvalidate(event) {
    if (disposed) return;
    const reason = WORLD_INVALIDATED_TEXT[event?.type] ?? WORLD_INVALIDATED_TEXT['scope-invalidated'];
    teardown();
    // The standard presentation writes the rail outside root (showRail): it is this screen's, so it goes too.
    if (!canvasUI) rail?.replaceChildren();
    root.replaceChildren(workspaceNotice(doc, { label: '表示を消しました', tone: 'warning', text: reason, role: 'status' }));
  });

  let firstReadSkeleton = null;
  async function load() {
    // The host's readers are read under the same session: a 401/403 from any of them ends it (INV-1).
    const memoryRead = readMemoryStatus(memoryStatus, endSession);
    const queuesRead = readWaitingQueues(waitingQueues, endSession);
    const agentsRead = readWorldAgents(worldAgents, { onSessionEnd: endSession });
    const cached = sourcesCache.read();
    let sources;
    if (cached.isComplete) {
      // A revisit: the world is drawn at once from the last complete read, read again behind it.
      sources = cached.data;
      drawnSources = sources;
    } else {
      const skeleton = workspaceSkeleton(doc, { variant: 'cards', count: 3, ariaLabel: '世界を読み込み中' });
      // A first read dropped by leaving the screen is replaced by this one: one skeleton, not two.
      firstReadSkeleton?.remove?.();
      firstReadSkeleton = skeleton;
      stage.append(skeleton);
      const requestGen = sourcesCache.begin();
      sources = await readSources();
      skeleton.remove?.();
      if (disposed || !sources) return;
      // Left during the first read (or the session ended): its answer is dropped, not drawn (INV-4).
      if (!settleSources(requestGen, sources) || disposed) return;
      drawnSources = sources;
    }
    const { businessesResult, homeResult, placesResult } = sources;
    withheld = sources.withheld;
    notices.replaceChildren();
    const note = (label, textValue, tone = 'info', summary = null, link = null, { action = null, reason = null, tier = null, incident = false } = {}) => {
      if (canvasUI) {
        setCanvasNote(`${label}:${summary ?? 'detail'}`, { label, text: textValue, tone, summary, link, action, reason, tier, incident });
        return;
      }
      const line = el(doc, 'p', { className: `bb-world-hud-line is-${tone}`, attrs: tone === 'info' ? {} : { role: 'alert' } });
      line.append(el(doc, 'strong', { text: label }), el(doc, 'span', { text: textValue }));
      if (link) line.append(el(doc, 'a', { className: link.className, text: link.label, attrs: { href: link.href } }));
      notices.append(line);
      return line;
    };
    worldNote = note;
    if (cached.isComplete) void revalidate(drawnSources);
    const businessPayload = businessesResult.ok ? businessesResult.data : null;
    const businesses = businessPayload?.status === 'ok' ? businessPayload.businesses : [];
    if (businessPayload?.status === 'ok' && businessPayload.vocabulary) worldVocabulary = businessPayload.vocabulary;
    if (exitsEnabled) renderExitLegend();
    if (!businessesResult.ok || businessPayload?.status !== 'ok') {
      const reason = businessesResult.ok ? `${BUSINESS_STATE_TEXT[businessPayload?.status] ?? '状態不明'}（${businessPayload?.reason ?? '理由不明'}）` : `取得に失敗しました（${businessesResult.error}）`;
      note('事業', `${reason}。事業の件数は未確認です。0件とは確認できません。`, 'warning', '事業：読めない（0件とは確認できません）', null, { incident: true });
    } else {
      const extra = [];
      if (businessPayload.unplaced.length) extra.push(`親の事業がGraphに無い案件${businessPayload.unplaced.length}件は描いていません`);
      if (businessPayload.excluded.inactive) extra.push(`終了・統合済み${businessPayload.excluded.inactive}件は除外`);
      const sourceText = businessPayload.source.authority === 'organization_graph' ? `組織のGraph（${businessPayload.source.server}）` : 'このMacのGraph';
      const unclassified = businesses.filter((business) => !business.kind).length;
      if (unclassified) extra.push(`分類の無い事業${unclassified}件は「分類なし」として描いています`);
      if (businessPayload.vocabulary?.terms === 'unavailable') {
        extra.push('組織の用語を読めないため、分類の名前は語彙ファイルか値のままです');
        if (canvasMode) note('用語', '組織の用語を読めないため、分類の名前は語彙ファイルか値のままです。', 'warning', '組織の用語：読めない');
      }
      if (canvasMode && businessPayload.unplaced.length) note('案件', '親の事業がGraphに無い案件は描いていません。', 'warning', `親の事業が見つからない案件 ${businessPayload.unplaced.length}件`, null, { tier: 'constraint' });
      // The display filter keeps test and finished projects off the map; how many is said, never dropped silently.
      if (Number.isInteger(businessPayload.filtered_out_count) && businessPayload.filtered_out_count > 0) extra.push(`テスト用・終了した事業など${businessPayload.filtered_out_count}件は地図に出していません（記録は消していません）`);
      note('事業', `${sourceText}の事業${businesses.length}件・案件${businesses.reduce((sum, business) => sum + business.engagements.length, 0)}件。${extra.join('。')}${extra.length ? '。' : ''}`);
    }
    const home = homeResult.ok ? homeResult.data : null;
    const readable = home?.status === 'available' && Array.isArray(home.delegation_map?.rows);
    const rows = readable ? home.delegation_map.rows : [];
    if (!homeResult.ok || !readable) {
      const reason = homeResult.ok ? home?.reason ?? home?.status ?? '状態不明' : homeResult.error;
      judgmentsUnavailable = JUDGMENT_UNAVAILABLE_TEXT[reason]
        ? { title: '判断の記録：未接続', text: `${JUDGMENT_UNAVAILABLE_TEXT[reason]}。`, short: JUDGMENT_UNAVAILABLE_SHORT[reason] }
        : { title: '判断の記録：読めない', text: `判断の記録を読めません（${reason}）。判断の記録の件数は未確認です。0件とは確認できません。`, short: `理由：${reason}` };
      if (JUDGMENT_UNAVAILABLE_TEXT[reason]) note('判断', `${JUDGMENT_UNAVAILABLE_TEXT[reason]}。事業だけを描いています。`, 'warning', '判断の記録：未接続', null, { reason: judgmentsUnavailable.short, tier: 'constraint' });
      else note('判断', judgmentsUnavailable.text, 'warning', '判断の記録：読めない', null, { reason: judgmentsUnavailable.short, incident: true });
    } else {
      proofs = proofIndex(home);
      judgmentsConnected = true;
      const waiting = [...proofs.values()].filter(isWaiting).length;
      const places = placesResult.ok && placesResult.data?.status === 'available' ? placesResult.data.places : null;
      if (places) {
        // Only judgments the home lists are placed, so the world and 判断の履歴 count the same judgments.
        const known = places.filter((place) => proofs.has(place.decision_attempt_id)).map((place) => ({ ...place, item: proofs.get(place.decision_attempt_id) }));
        placement = groupJudgmentPlaces(known, businesses);
        const placed = known.length - placement.unplaced.length;
        const kept = withheld ? `この組織の事業で作業したと確かめられない判断${withheld}件は、この世界には出していません（「判断の履歴」で見られます）。` : '';
        note('判断', `${home.delegation_map.judged}件のうち${placed}件を作業した事業の判断所に、${placement.unplaced.length}件は事業が分からないため広場に。${kept}今あなたを待っている判断${waiting}件${waiting ? '（光の柱）' : ''}。`, waiting ? 'attention' : 'info', waiting ? `あなたを待っている判断 ${waiting}件` : null);
      } else {
        note('判断', `${home.delegation_map.judged}件。作業した場所を読めないため、事業には置かず広場の種類別だけで描いています（${placesResult.ok ? placesResult.data?.reason ?? '理由不明' : placesResult.error}）。今あなたを待っている判断${waiting}件。`, 'warning', '判断の作業場所：読めない');
      }
    }
    if (judgmentsConnected) {
      for (const line of waitingLines(proofs, judgmentHref)) note('待っている判断', line.text, 'attention', line.summary, line.link);
    }
    const queues = await queuesRead;
    if (disposed) return;
    for (const line of waitingQueueLines(queues)) note('待っている', line.text, line.tone, line.summary, line.link);
    const rowItems = new Map(rows.map((row) => [row.key, Array.isArray(row.items) ? row.items : []]));
    const memory = await memoryRead;
    if (disposed) return;
    for (const line of memoryLines(memory)) note('記憶', line.text, line.tone, line.summary, line.link, { tier: line.tier ?? null });
    // The agents' read is optional: the world is drawn now with whatever it answered so far (nothing while it
    // is still pending), and the agents are added to it when it answers (applyAgents below).
    const AGENTS_PENDING = Symbol('pending');
    const agentsEarly = await Promise.race([agentsRead, Promise.resolve(AGENTS_PENDING)]);
    if (disposed) return;
    const agentsPending = agentsEarly === AGENTS_PENDING;
    agentsProjection = agentsPending ? null : agentsEarly;
    if (agentsProjection) agentNotes(note);
    scheduleAgentExpiry();
    /** Draws the agents that arrived after the world: the banner row, the list or the figures, and the pulse line. */
    const applyAgents = (projection) => {
      if (disposed || !projection) return;
      agentsProjection = projection;
      scheduleAgentExpiry();
      agentNotes(note);
      if (scene && worldLayout) scene.addAgents(placeWorldAgents(projection, worldLayout, { plazaRadius: PLAZA_RADIUS, cityRing: CITY_RING }));
      else if (fallbackStage) renderAgentList(fallbackStage);
      refreshPulse();
    };
    let fallbackStage = null;
    const lateAgents = () => {
      if (agentsPending) void agentsRead.then(applyAgents);
    };

    knownBusinesses = businesses;
    canvasUI?.setCities(businesses, current.code);
    const webgl = webglSupport(doc);
    if (webgl !== 'ok') {
      if (webgl === 'slow') note('表示', 'この環境ではGPUを使えず、3Dの描画が非常に遅いため、一覧で出しています。', 'warning', '3D表示が遅い環境・一覧表示');
      else note('表示', 'この環境では3Dを表示できないため、一覧で出しています。', 'warning', '3D表示を利用できません・一覧表示');
      const exitSlot = exitsEnabled ? fallbackExitSlot : null;
      fallbackStage = stage;
      if (canvasMode) {
        renderFallbackList(doc, stage, businesses, rows, exitSlot);
        if (agentsProjection) renderAgentList(stage);
        pulseReady = true;
        refreshPulse();
        showEmptyRail();
        restoreSelection();
        void loadWorkSummary(note);
      } else {
        stage.classList.add('is-fallback');
        renderFallbackList(doc, stage, businesses, rows, exitSlot);
        if (agentsProjection) renderAgentList(stage);
      }
      for (const business of exitsEnabled ? businesses : []) loadExits(business);
      lateAgents();
      return;
    }
    scene = createScene({ doc, stage, labelsLayer, reducedMotion, onPick, onClear: clearAll, onEscape: goUp, onSign: (business, code) => showSignMeaning(business ?? knownBusinesses.find((entry) => entry.code === code) ?? null) });
    scene.setSky(SKY_MODES[skyIndex].value);
    scene.buildPlaza(rows, rowItems, (row) => (rowItems.get(row.key) ?? []).filter((ref) => isWaiting(proofs.get(ref.decision_attempt_id))).length, Date.now(), { state: judgmentsUnavailable ? judgmentsUnavailable.title.replace('判断の記録：', '') : null });
    const layout = layoutWorld(businesses);
    worldLayout = { ...layout };
    // The agents' places come first, so the land reaches their headquarters (nothing changes without them).
    const agentPlaces = agentsProjection ? placeWorldAgents(agentsProjection, layout, { plazaRadius: PLAZA_RADIUS, cityRing: CITY_RING }) : null;
    if (agentPlaces) layout.extent = agentPlaces.extent;
    scene.buildCities(layout, placement.byBusiness, agentPlaces?.hq ? [{ x: agentPlaces.hq.x, z: agentPlaces.hq.z, size: Math.max(agentPlaces.hq.width, agentPlaces.hq.depth) }] : []);
    if (agentPlaces) scene.buildAgents(agentPlaces);
    showChangesSinceLastVisit(note, businesses, rows);
    knownBusinesses = businesses;
    pulseReady = true;
    refreshPulse();
    applyPulseInset();
    if (!current.code) showEmptyRail();
    restoreSelection();
    void loadWorkSummary(note);
    lateAgents();
  }

  /**
   * What moved since this viewer last opened the world (a per-viewer convenience kept in this browser;
   * nothing is lost if the browser forgets it).
   */
  function showChangesSinceLastVisit(note, businesses, rows) {
    const key = 'brainbase.world.lastVisit';
    let lastVisit = null;
    try {
      lastVisit = globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      lastVisit = null;
    }
    const changes = changesSince(lastVisit, businesses, placement.byBusiness, rows);
    try {
      globalThis.localStorage?.setItem(key, new Date().toISOString());
    } catch {
      // Without storage the world simply shows no marks next time.
    }
    if (!changes) {
      note('前回から', '初めての表示です。次に開いたときから、前回から動きがあった所に光の印を出します。');
      return;
    }
    const names = new Map(businesses.map((business) => [business.code, business.name]));
    const cityNames = changes.cities.map((code) => names.get(code) ?? code);
    const last = new Date(changes.since);
    const pad = (value) => String(value).padStart(2, '0');
    const when = `${pad(last.getMonth() + 1)}/${pad(last.getDate())} ${pad(last.getHours())}:${pad(last.getMinutes())}`;
    if (cityNames.length === 0 && changes.plaza.length === 0) {
      note('前回から', `前回（${when}）から、新しい決定や判断はありません。`);
      return;
    }
    const parts = [
      cityNames.length ? `都市：${cityNames.join('・')}` : null,
      changes.plaza.length ? `広場の判断の種類${changes.plaza.length}つ` : null,
    ].filter(Boolean);
    note('前回から', `前回（${when}）から動きがあった所に光の印を出しています。${parts.join('、')}。`, 'attention');
    scene?.markChanges(changes);
  }

  function teardown() {
    disposed = true;
    stopInvalidation();
    clearInterval(pulseTimer);
    clearTimeout(agentExpiryTimer);
    doc.removeEventListener?.('visibilitychange', onVisible);
    wrap.removeEventListener?.('keydown', onRootEscape, true);
    canvasUI?.dispose();
    district?.dispose();
    scene?.dispose();
    if (ownsSurface) sourcesCache.dispose();
  }

  void load();
  return {
    get surface() { return sourcesCache; },
    get attached() { return attachedView; },
    /** Leaves the screen without forgetting the world: a read in flight is dropped (INV-4). */
    detach() {
      if (disposed || !attachedView) return;
      attachedView = false;
      sourcesCache.supersede();
    },
    /** Comes back: the drawn world stays, and its sources are read again behind it. */
    attach({ revalidate: again = true } = {}) {
      if (disposed || attachedView) return;
      attachedView = true;
      if (again && drawnSources) void revalidate(drawnSources);
      // The first read was dropped when the screen was left: nothing is drawn, so read it now.
      else if (!drawnSources) void load();
    },
    dispose() {
      if (disposed) return;
      teardown();
    },
  };
}

export const screen = Object.freeze({
  id: 'world',
  label: '世界',
  usesGraph: false,
  rail: true,
  source: '手元のGraph・判断journal（読み取りのみ）',
  mount(container, context) {
    const root = context.document.createElement('div');
    root.className = 'bb-shell-page';
    container.append(root);
    return createWorldView({ root, rail: context.rail, page: context.page, document: context.document, fetcher: context.fetcher });
  },
});
