import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  FacePose,
  LiveFaceExpression,
  LiveFaceTelemetry,
} from '../lib/faceBiometrics';

interface Live3DFaceTwinProps {
  telemetryRef: React.MutableRefObject<LiveFaceTelemetry | null>;
  active: boolean;
  faceDetected: boolean;
  scanComplete?: boolean;
  activePose?: FacePose;
}

// Reusable math helpers outside render loop (zero per-frame GC)
const _colorTarget = new THREE.Color();
const _scanColorGold = new THREE.Color(0xc49335);
const _scanColorEmerald = new THREE.Color(0x5bd68f);
const _lipBaseColor = new THREE.Color(0x4c9ec9);
const _lipDarkColor = new THREE.Color(0x1f3d52);

const EXPRESSION_BADGE: Record<
  LiveFaceExpression,
  { label: string; className: string }
> = {
  IDLE: { label: '3D READY', className: 'bg-[#3A1F14] text-[#F6EBC5]' },
  TRACKING: { label: 'LIVE 3D', className: 'bg-[#1D4E6E] text-[#FAF7F2]' },
  WINK: { label: 'WINK', className: 'bg-[#2B1810] text-[#FAF7F2]' },
  BLINK: { label: 'BLINK', className: 'bg-[#D9531E] text-[#FAF7F2]' },
  SMILE: { label: 'SMILE', className: 'bg-[#1E6B45] text-[#FAF7F2]' },
  OPEN: { label: 'OPEN', className: 'bg-[#334155] text-[#FAF7F2]' },
  LEFT: { label: 'LEFT', className: 'bg-[#3A1F14] text-[#F6EBC5]' },
  RIGHT: { label: 'RIGHT', className: 'bg-[#3A1F14] text-[#F6EBC5]' },
  UP: { label: 'UP', className: 'bg-[#3A1F14] text-[#F6EBC5]' },
  DOWN: { label: 'DOWN', className: 'bg-[#3A1F14] text-[#F6EBC5]' },
};

function gaussian(x: number, y: number, cx: number, cy: number, sx: number, sy: number): number {
  const dx = (x - cx) / sx;
  const dy = (y - cy) / sy;
  return Math.exp(-(dx * dx + dy * dy));
}

function detectSoftwareGl(): boolean {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2') || probe.getContext('webgl');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param) || '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

/**
 * Procedural smooth sculpted human head geometry built from a high-segment sphere
 * displaced anatomically (cranium, temples, brow ridge, recessed eye sockets,
 * cheekbones, rounded chin, jaw taper, philtrum/nasolabial contours).
 */
function buildSculptedHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 72, 64);
  const pos = geo.attributes.position;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Base human cranium proportions
    const nx = x;
    const ny = y;
    const nz = z;

    // Slight elongation vertically, slightly narrower across X, fuller depth back-to-front
    x *= 0.90;
    y *= 1.19;
    z *= 0.99;

    // Broaden cranium slightly near top-back, flatten sides gently at temples
    if (ny > 0.12) {
      const crown = Math.sin(Math.min(1, (ny - 0.12) / 0.88) * Math.PI);
      x *= 1 + 0.045 * crown;
      if (nz < 0) z *= 1 + 0.075 * crown;
    }
    if (ny > 0.0 && ny < 0.55 && nz > -0.1) {
      const templeFlat = gaussian(Math.abs(nx), ny, 0.86, 0.28, 0.26, 0.26);
      x -= Math.sign(nx) * 0.055 * templeFlat;
    }

    // Taper lower face toward jawline and sculpted rounded chin
    if (ny < 0.06) {
      const t = Math.min(1, (0.06 - ny) / 1.06);
      const jawPinch = Math.pow(t, 1.38) * 0.30;
      x *= 1 - jawPinch;

      // Soft rounded jaw angle below ears
      const jawAngle = gaussian(Math.abs(nx), ny, 0.72, -0.45, 0.26, 0.22);
      x += Math.sign(nx) * 0.04 * jawAngle;

      // Soft chin projection forward & gentle rounded tip
      const chin = gaussian(nx, ny, 0, -0.78, 0.28, 0.22);
      if (nz > 0) {
        z += 0.135 * chin * Math.max(0, nz);
        y -= 0.04 * chin;
      }

      // Flatten slightly underneath the chin toward neck transition
      if (ny < -0.78 && nz < 0.38) {
        y += (-0.78 - ny) * 0.32;
      }
    }

    // Front facial plane sculpting
    if (nz > 0.05) {
      const frontWeight = Math.min(1, (nz - 0.05) / 0.55);

      // Gentle brow ridge & supraorbital curve
      const brow =
        gaussian(nx, ny, -0.29, 0.22, 0.22, 0.095) +
        gaussian(nx, ny, 0.29, 0.22, 0.22, 0.095) +
        gaussian(nx, ny, 0, 0.21, 0.16, 0.09) * 0.65;
      z += 0.055 * brow * frontWeight;

      // Recessed orbital eye sockets (creates natural studio eye shadow depth)
      const leftSocket = gaussian(nx, ny, -0.32, 0.045, 0.205, 0.135);
      const rightSocket = gaussian(nx, ny, 0.32, 0.045, 0.205, 0.135);
      z -= 0.155 * (leftSocket + rightSocket) * frontWeight;

      // Subtle cheekbone volume
      const leftCheek = gaussian(nx, ny, -0.48, -0.17, 0.26, 0.20);
      const rightCheek = gaussian(nx, ny, 0.48, -0.17, 0.26, 0.20);
      z += 0.088 * (leftCheek + rightCheek) * frontWeight;
      x += (rightCheek - leftCheek) * 0.032;

      // Gentle cheek fullness / jowl warmth matching sculpted clay bust
      const leftLowerCheek = gaussian(nx, ny, -0.43, -0.44, 0.27, 0.22);
      const rightLowerCheek = gaussian(nx, ny, 0.43, -0.44, 0.27, 0.22);
      z += 0.058 * (leftLowerCheek + rightLowerCheek) * frontWeight;

      // Slight nasolabial smile cushion near mouth corners
      const leftFold = gaussian(nx, ny, -0.30, -0.39, 0.12, 0.16);
      const rightFold = gaussian(nx, ny, 0.30, -0.39, 0.12, 0.16);
      z += 0.022 * (leftFold + rightFold) * frontWeight;

      // Gentle muzzle / upper-lower lip barrel mound
      const mouthMound = gaussian(nx, ny, 0, -0.49, 0.28, 0.16);
      z += 0.068 * mouthMound * frontWeight;

      // Subtle recessed labiomental groove between lower lip and chin
      const chinGroove = gaussian(nx, ny, 0, -0.66, 0.19, 0.065);
      z -= 0.032 * chinGroove * frontWeight;

      // Subtle forehead rounding
      const forehead = gaussian(nx, ny, 0, 0.56, 0.52, 0.28);
      z += 0.032 * forehead * frontWeight;

      // Soft philtrum groove under nose
      const philtrum = gaussian(nx, ny, 0, -0.33, 0.045, 0.08);
      z -= 0.015 * philtrum * frontWeight;
    }

    pos.setXYZ(i, x, y, z);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * Procedural sculpted neck and upper trapezius / collar bust using LatheGeometry
 */
function buildSculptedNeckGeometry(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(1.16, -2.05),
    new THREE.Vector2(1.06, -1.86),
    new THREE.Vector2(0.84, -1.68),
    new THREE.Vector2(0.64, -1.52),
    new THREE.Vector2(0.55, -1.32),
    new THREE.Vector2(0.535, -1.08),
    new THREE.Vector2(0.56, -0.84),
    new THREE.Vector2(0.60, -0.62),
  ];
  const geo = new THREE.LatheGeometry(pts, 48);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    // Oval cross-section (wider across X at shoulders)
    const shoulderBlend = THREE.MathUtils.clamp((-1.32 - y) / 0.72, 0, 1);
    x *= 1 + shoulderBlend * 0.12;
    z *= 0.88 - shoulderBlend * 0.34;
    // Slight forward lean of cervical column
    z -= (y + 1.0) * 0.08;
    // Subtle sternocleidomastoid / trachea relief at front center
    if (z > 0.25 && y > -1.58 && y < -0.92) {
      const adam = gaussian(x, y, 0, -1.24, 0.13, 0.12);
      z += 0.024 * adam;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Procedural sculpted outer ear with gentle curved rim + recessed concha shadow
 */
function buildSculptedEar(
  side: -1 | 1,
  skinMat: THREE.MeshStandardMaterial,
  recessMat: THREE.MeshStandardMaterial
): THREE.Group {
  const ear = new THREE.Group();

  // Outer helix rim shaped via ExtrudeGeometry
  const earShape = new THREE.Shape();
  earShape.moveTo(0, -0.26);
  earShape.bezierCurveTo(side * 0.12, -0.28, side * 0.20, -0.14, side * 0.21, 0.06);
  earShape.bezierCurveTo(side * 0.23, 0.25, side * 0.16, 0.36, side * 0.04, 0.33);
  earShape.bezierCurveTo(side * -0.05, 0.30, side * -0.08, 0.10, side * -0.07, -0.08);
  earShape.bezierCurveTo(side * -0.06, -0.20, side * -0.04, -0.25, 0, -0.26);

  const outerGeo = new THREE.ExtrudeGeometry(earShape, {
    depth: 0.09,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.042,
    bevelSegments: 5,
    curveSegments: 20,
  });
  outerGeo.center();
  const outer = new THREE.Mesh(outerGeo, skinMat);
  outer.castShadow = true;
  outer.receiveShadow = true;
  outer.rotation.y = side * -0.42;
  outer.rotation.z = side * -0.12;
  ear.add(outer);

  // Inner concha recess (slightly darker matte tone for authentic shadow read)
  const recessGeo = new THREE.SphereGeometry(0.11, 18, 16);
  recessGeo.scale(0.62, 1.38, 0.45);
  const recess = new THREE.Mesh(recessGeo, recessMat);
  recess.position.set(side * 0.018, 0.02, 0.055);
  recess.rotation.y = side * -0.42;
  recess.rotation.z = side * -0.12;
  ear.add(recess);

  // Antihelix ridge arc
  const ridgeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(side * 0.02, 0.18, 0.05),
    new THREE.Vector3(side * 0.07, 0.06, 0.075),
    new THREE.Vector3(side * 0.04, -0.10, 0.065),
  ]);
  const ridgeGeo = new THREE.TubeGeometry(ridgeCurve, 14, 0.026, 8, false);
  const ridge = new THREE.Mesh(ridgeGeo, skinMat);
  ridge.position.z = 0.02;
  ridge.rotation.y = side * -0.38;
  ear.add(ridge);

  ear.position.set(side * 0.855, -0.02, -0.06);
  return ear;
}

/**
 * Procedural sculpted nose group (bridge, tip, flared alar wings, recessed nostrils)
 */
function buildSculptedNose(
  skinMat: THREE.MeshStandardMaterial,
  recessMat: THREE.MeshStandardMaterial
): THREE.Group {
  const nose = new THREE.Group();

  // Bridge tapering from glabella down to tip
  const bridgeGeo = new THREE.CapsuleGeometry(0.105, 0.34, 12, 22);
  bridgeGeo.scale(0.84, 1.0, 1.08);
  const bridge = new THREE.Mesh(bridgeGeo, skinMat);
  bridge.position.set(0, -0.05, 0.96);
  bridge.rotation.x = -0.34;
  bridge.castShadow = true;
  bridge.receiveShadow = true;
  nose.add(bridge);

  // Rounded nose tip
  const tipGeo = new THREE.SphereGeometry(0.132, 24, 20);
  tipGeo.scale(1.12, 0.88, 1.04);
  const tip = new THREE.Mesh(tipGeo, skinMat);
  tip.position.set(0, -0.225, 1.06);
  tip.castShadow = true;
  tip.receiveShadow = true;
  nose.add(tip);

  // Left & right alar wings (nostril sides)
  const wingGeo = new THREE.SphereGeometry(0.088, 18, 16);
  wingGeo.scale(1.06, 0.86, 0.92);
  for (const side of [-1, 1] as const) {
    const wing = new THREE.Mesh(wingGeo, skinMat);
    wing.position.set(side * 0.118, -0.245, 0.995);
    wing.castShadow = true;
    wing.receiveShadow = true;
    nose.add(wing);

    // Subtle dark nostril opening
    const holeGeo = new THREE.SphereGeometry(0.036, 12, 10);
    holeGeo.scale(1.25, 0.62, 0.9);
    const hole = new THREE.Mesh(holeGeo, recessMat);
    hole.position.set(side * 0.072, -0.282, 1.028);
    hole.rotation.z = side * 0.28;
    nose.add(hole);
  }

  // Subtle columella septum between nostrils
  const septumGeo = new THREE.CapsuleGeometry(0.026, 0.06, 6, 10);
  const septum = new THREE.Mesh(septumGeo, skinMat);
  septum.position.set(0, -0.278, 1.025);
  septum.rotation.x = 1.15;
  nose.add(septum);

  return nose;
}

interface EyeAssembly {
  root: THREE.Group;
  eyeball: THREE.Group;
  upperLid: THREE.Mesh;
  lowerLid: THREE.Mesh;
  lashCrease: THREE.Mesh;
  brow: THREE.Mesh;
}

/**
 * Procedural articulated eye assembly with glossy sclera, dark iris/pupil, specular glint,
 * smooth matte-blue upper & lower eyelids that close cleanly for WINK / BLINK,
 * a subtle crease line for closed-eye legibility, and an expressive sculpted brow ridge.
 */
function buildEyeAssembly(
  side: -1 | 1,
  skinMat: THREE.MeshStandardMaterial,
  eyelidMat: THREE.MeshStandardMaterial,
  scleraMat: THREE.MeshPhysicalMaterial,
  irisMat: THREE.MeshStandardMaterial,
  pupilMat: THREE.MeshBasicMaterial,
  glintMat: THREE.MeshBasicMaterial,
  creaseMat: THREE.MeshStandardMaterial
): EyeAssembly {
  const root = new THREE.Group();
  root.position.set(side * 0.295, 0.055, 0.775);

  const eyeRadius = 0.145;

  // Glossy eyeball group (moves subtly with gaze / tracking)
  const eyeball = new THREE.Group();
  const sclera = new THREE.Mesh(new THREE.SphereGeometry(eyeRadius, 28, 24), scleraMat);
  eyeball.add(sclera);

  const iris = new THREE.Mesh(new THREE.CircleGeometry(0.058, 24), irisMat);
  iris.position.z = eyeRadius + 0.002;
  eyeball.add(iris);

  const pupil = new THREE.Mesh(new THREE.CircleGeometry(0.036, 20), pupilMat);
  pupil.position.z = eyeRadius + 0.004;
  eyeball.add(pupil);

  // Tiny studio catchlight dot on the pupil
  const glint = new THREE.Mesh(new THREE.CircleGeometry(0.012, 12), glintMat);
  glint.position.set(0.018, 0.02, eyeRadius + 0.006);
  eyeball.add(glint);

  root.add(eyeball);

  // Upper eyelid dome shell (negative X = open/lifted up, positive X = closed downward)
  const upperLidGeo = new THREE.SphereGeometry(
    eyeRadius + 0.017,
    28,
    18,
    0,
    Math.PI * 2,
    0,
    Math.PI * 0.5
  );
  const upperLid = new THREE.Mesh(upperLidGeo, eyelidMat);
  upperLid.castShadow = true;
  upperLid.receiveShadow = true;
  upperLid.rotation.x = -0.58; // Open resting angle (front rim lifted above pupil)
  root.add(upperLid);

  // Lower eyelid dome shell (positive X = open/lowered, negative X = lifted gently)
  const lowerLidGeo = new THREE.SphereGeometry(
    eyeRadius + 0.016,
    28,
    16,
    0,
    Math.PI * 2,
    Math.PI * 0.5,
    Math.PI * 0.5
  );
  const lowerLid = new THREE.Mesh(lowerLidGeo, eyelidMat);
  lowerLid.receiveShadow = true;
  lowerLid.rotation.x = 0.48; // Open resting angle (front rim dropped below pupil)
  root.add(lowerLid);

  // Subtle curved horizontal lash/eyelid crease visible clearly when winking/blinking
  const creaseCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.11, 0.012, eyeRadius + 0.016),
    new THREE.Vector3(0, -0.012, eyeRadius + 0.030),
    new THREE.Vector3(0.11, 0.014, eyeRadius + 0.016),
  ]);
  const lashCrease = new THREE.Mesh(
    new THREE.TubeGeometry(creaseCurve, 16, 0.0085, 6, false),
    creaseMat
  );
  lashCrease.position.y = -0.01;
  lashCrease.visible = false;
  root.add(lashCrease);

  // Subtle sculpted eyebrow ridge arc matching smooth matte-blue bust style
  const browCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(side * -0.135, 0.165, 0.125),
    new THREE.Vector3(0, 0.215, 0.165),
    new THREE.Vector3(side * 0.145, 0.175, 0.095),
  ]);
  const brow = new THREE.Mesh(
    new THREE.TubeGeometry(browCurve, 18, 0.034, 10, false),
    skinMat
  );
  brow.castShadow = true;
  root.add(brow);

  // Slight outward yaw so eyes sit naturally on curved face surface
  root.rotation.y = side * 0.14;

  return { root, eyeball, upperLid, lowerLid, lashCrease, brow };
}

export function Live3DFaceTwin({
  telemetryRef,
  active,
  faceDetected,
  scanComplete = false,
  activePose = 'center',
}: Live3DFaceTwinProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef({ active, faceDetected, scanComplete, activePose });
  propsRef.current = { active, faceDetected, scanComplete, activePose };

  const [badgeKey, setBadgeKey] = useState<LiveFaceExpression>('IDLE');
  const lastBadgeRef = useRef<LiveFaceExpression>('IDLE');

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    const width = Math.max(200, container.clientWidth || 320);
    const height = Math.max(150, container.clientHeight || 240);

    // Scene with warm sand studio background matching BLC palette & reference bust card
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfd5c6);
    scene.fog = new THREE.Fog(0xdfd5c6, 9, 18);

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 40);
    camera.position.set(0, -0.05, 4.95);
    camera.lookAt(0, -0.08, 0);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Mandatory procedural studio environment reflections
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmremGenerator.dispose();

    // Balanced 3-point warm/cool studio lighting rig
    const hemiLight = new THREE.HemisphereLight(0xf6f9fc, 0x9c8876, 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff4e2, 1.55);
    keyLight.position.set(2.4, 3.2, 4.2);
    keyLight.castShadow = !isSoftwareGl;
    if (keyLight.castShadow) {
      keyLight.shadow.mapSize.width = 1024;
      keyLight.shadow.mapSize.height = 1024;
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 14;
      const d = 2.6;
      keyLight.shadow.camera.left = -d;
      keyLight.shadow.camera.right = d;
      keyLight.shadow.camera.top = d;
      keyLight.shadow.camera.bottom = -d;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xd7e8f7, 0.55);
    fillLight.position.set(-3.0, 0.6, 2.8);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xeef6ff, 0.68);
    rimLight.position.set(0.2, 2.2, -3.5);
    scene.add(rimLight);

    // Sculpted matte sky-blue clay materials (varied roughness >= 0.25 across adjacent parts)
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0x5ab5e6,
      roughness: 0.64,
      metalness: 0.03,
    });
    const eyelidMat = new THREE.MeshStandardMaterial({
      color: 0x54b0e2,
      roughness: 0.60,
      metalness: 0.03,
    });
    const recessMat = new THREE.MeshStandardMaterial({
      color: 0x2f759c,
      roughness: 0.90,
      metalness: 0.02,
    });
    const scleraMat = new THREE.MeshPhysicalMaterial({
      color: 0xf4f7fa,
      roughness: 0.14,
      metalness: 0.0,
      clearcoat: 0.8,
      clearcoatRoughness: 0.1,
    });
    const irisMat = new THREE.MeshStandardMaterial({
      color: 0x212932,
      roughness: 0.22,
      metalness: 0.05,
    });
    const pupilMat = new THREE.MeshBasicMaterial({ color: 0x050709 });
    const glintMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const creaseMat = new THREE.MeshStandardMaterial({
      color: 0x2b6d92,
      roughness: 0.82,
      metalness: 0.0,
    });
    const mouthLineMat = new THREE.MeshStandardMaterial({
      color: 0x2e6f95,
      roughness: 0.78,
      metalness: 0.0,
    });
    const mouthCavityMat = new THREE.MeshStandardMaterial({
      color: 0x1b3648,
      roughness: 0.92,
      metalness: 0.0,
    });
    const scanRingMat = new THREE.MeshStandardMaterial({
      color: 0xc49335,
      emissive: 0xc49335,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.85,
      transparent: true,
      opacity: 0.0,
    });

    // Root bust pivot
    const bustRoot = new THREE.Group();
    bustRoot.position.y = 0.04;
    scene.add(bustRoot);

    // Grounded neck + shoulders column
    const neckMesh = new THREE.Mesh(buildSculptedNeckGeometry(), skinMat);
    neckMesh.receiveShadow = true;
    neckMesh.castShadow = true;
    bustRoot.add(neckMesh);

    // Articulated head pivot positioned at atlanto-occipital joint
    const headPivot = new THREE.Group();
    headPivot.position.set(0, -0.58, -0.05);
    bustRoot.add(headPivot);

    const headInner = new THREE.Group();
    headInner.position.set(0, 0.58, 0.05);
    headPivot.add(headInner);

    // 1. Primary sculpted head mesh
    const headMesh = new THREE.Mesh(buildSculptedHeadGeometry(), skinMat);
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
    headInner.add(headMesh);

    // 2. Sculpted nose
    headInner.add(buildSculptedNose(skinMat, recessMat));

    // 3. Sculpted left & right outer ears
    headInner.add(buildSculptedEar(-1, skinMat, recessMat));
    headInner.add(buildSculptedEar(1, skinMat, recessMat));

    // 4. Articulated left & right eyes (viewer-left = -1, viewer-right = +1)
    const leftEye = buildEyeAssembly(
      -1,
      skinMat,
      eyelidMat,
      scleraMat,
      irisMat,
      pupilMat,
      glintMat,
      creaseMat
    );
    const rightEye = buildEyeAssembly(
      1,
      skinMat,
      eyelidMat,
      scleraMat,
      irisMat,
      pupilMat,
      glintMat,
      creaseMat
    );
    headInner.add(leftEye.root);
    headInner.add(rightEye.root);

    // 5. Sculpted mouth / lips assembly (supports smile width/lift + jaw opening)
    const mouthGroup = new THREE.Group();
    mouthGroup.position.set(0, -0.505, 0.845);

    const upperLipCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.27, 0.015, -0.065),
      new THREE.Vector3(-0.11, 0.032, 0.065),
      new THREE.Vector3(0, 0.022, 0.088),
      new THREE.Vector3(0.11, 0.032, 0.065),
      new THREE.Vector3(0.27, 0.015, -0.065),
    ]);
    const upperLip = new THREE.Mesh(
      new THREE.TubeGeometry(upperLipCurve, 22, 0.038, 10, false),
      skinMat
    );
    upperLip.castShadow = true;
    upperLip.receiveShadow = true;
    mouthGroup.add(upperLip);

    const lowerLipCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.24, -0.012, -0.055),
      new THREE.Vector3(0, -0.036, 0.085),
      new THREE.Vector3(0.24, -0.012, -0.055),
    ]);
    const lowerLip = new THREE.Mesh(
      new THREE.TubeGeometry(lowerLipCurve, 20, 0.044, 10, false),
      skinMat
    );
    lowerLip.receiveShadow = true;
    mouthGroup.add(lowerLip);

    // Crisp horizontal mouth parting line
    const mouthLineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.265, 0.008, -0.052),
      new THREE.Vector3(-0.11, -0.006, 0.088),
      new THREE.Vector3(0, -0.008, 0.104),
      new THREE.Vector3(0.11, -0.006, 0.088),
      new THREE.Vector3(0.265, 0.008, -0.052),
    ]);
    const mouthLine = new THREE.Mesh(
      new THREE.TubeGeometry(mouthLineCurve, 24, 0.0125, 8, false),
      mouthLineMat
    );
    mouthGroup.add(mouthLine);

    // Subtle dark corner dimples matching reference bust expression
    const dimpleGeo = new THREE.SphereGeometry(0.022, 10, 10);
    for (const side of [-1, 1] as const) {
      const dimple = new THREE.Mesh(dimpleGeo, creaseMat);
      dimple.position.set(side * 0.275, 0.008, -0.055);
      mouthGroup.add(dimple);
    }

    // Inner oral cavity (reveals smoothly when user opens mouth)
    const cavityGeo = new THREE.SphereGeometry(0.135, 16, 12);
    cavityGeo.scale(1.45, 0.35, 0.38);
    const mouthCavity = new THREE.Mesh(cavityGeo, mouthCavityMat);
    mouthCavity.position.set(0, -0.01, 0.032);
    mouthCavity.scale.y = 0.05;
    mouthGroup.add(mouthCavity);

    headInner.add(mouthGroup);

    // 6. Subtle floating antique-gold / emerald biometric scan halo ring
    const scanRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.18, 0.011, 10, 72),
      scanRingMat
    );
    scanRing.rotation.x = Math.PI / 2;
    scanRing.position.y = 0.1;
    bustRoot.add(scanRing);

    // Pre-warm shaders on real GPUs (skip on software WebGL per skill guideline)
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Smooth damped animation state
    let curYaw = 0;
    let curPitch = 0;
    let curRoll = 0;
    let curLeftOpen = 1;
    let curRightOpen = 1;
    let curMouthOpen = 0;
    let curSmile = 0;
    let curJawScale = 1;
    let curRingOpacity = 0;
    let idleTime = 0;

    let frameId = 0;
    let disposed = false;
    let lastNow = performance.now();

    function updateBadge(next: LiveFaceExpression) {
      if (lastBadgeRef.current !== next) {
        lastBadgeRef.current = next;
        setBadgeKey(next);
      }
    }

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 6);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 6);
    }

    function applyLidState(eye: EyeAssembly, openness: number, browLift: number) {
      const closed = 1 - THREE.MathUtils.clamp(openness, 0, 1);
      // Right-hand rule around +X: negative tilts front rim UP (open), positive drops DOWN (shut)
      eye.upperLid.rotation.x = THREE.MathUtils.lerp(-0.58, 0.16, closed);
      // Lower lid lifts gently upward to meet upper lid cleanly at seam
      eye.lowerLid.rotation.x = THREE.MathUtils.lerp(0.48, -0.12, closed);
      // Show horizontal eyelid seam crease cleanly as eye shuts (WINK / BLINK)
      eye.lashCrease.visible = closed > 0.45;
      eye.lashCrease.position.y = THREE.MathUtils.lerp(0.025, -0.016, closed);
      eye.lashCrease.scale.y = THREE.MathUtils.lerp(0.6, 1.05, closed);
      // Subtle expressive brow movement
      eye.brow.position.y = THREE.MathUtils.lerp(0, 0.032, browLift) - closed * 0.012;
    }

    function tick() {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.06, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      idleTime += dt;

      const { active: isActive, faceDetected: isDetected, scanComplete: isDone } = propsRef.current;
      const t = telemetryRef.current;

      let targetYaw = 0;
      let targetPitch = 0;
      let targetRoll = 0;
      let targetLeftOpen = 1;
      let targetRightOpen = 1;
      let targetMouthOpen = 0;
      let targetSmile = 0.08;
      let targetJawScale = 1;
      let badge: LiveFaceExpression = 'IDLE';

      if (isActive && isDetected && t) {
        // Direct live mirror from 68-landmark face tracking
        targetYaw = THREE.MathUtils.clamp(t.yaw * 1.15, -0.68, 0.68);
        targetPitch = THREE.MathUtils.clamp((t.pitch - 0.45) * 1.75, -0.45, 0.48);
        targetRoll = THREE.MathUtils.clamp(-t.roll * 0.85, -0.35, 0.35);
        targetLeftOpen = t.leftEyeOpen;
        targetRightOpen = t.rightEyeOpen;
        targetMouthOpen = t.mouthOpen;
        targetSmile = t.smile;
        targetJawScale = THREE.MathUtils.clamp(t.jawRatio, 0.92, 1.09);
        badge = t.expression;
      } else if (isDone) {
        // Gentle proud smile & subtle breathing nod when verified
        targetYaw = Math.sin(idleTime * 0.9) * 0.06;
        targetPitch = -0.04 + Math.sin(idleTime * 1.4) * 0.02;
        targetSmile = 0.72;
        badge = 'SMILE';
      } else {
        // Alive idle preview: gentle breathing head drift + occasional natural blink/wink
        targetYaw = Math.sin(idleTime * 0.55) * 0.14;
        targetPitch = Math.sin(idleTime * 0.42) * 0.05;
        targetRoll = Math.sin(idleTime * 0.31) * 0.035;
        const cycle = idleTime % 6.2;
        if (cycle > 2.2 && cycle < 2.42) {
          targetLeftOpen = 0.06;
          targetRightOpen = 0.06;
          badge = 'BLINK';
        } else if (cycle > 4.6 && cycle < 5.35) {
          targetRightOpen = 0.04;
          targetLeftOpen = 1;
          targetSmile = 0.32;
          badge = 'WINK';
        } else {
          badge = isActive ? 'TRACKING' : 'IDLE';
        }
      }

      updateBadge(badge);

      // Silky-smooth exponential damping at 60fps even while landmarks tick at ~6-7fps
      const rotLambda = isActive && isDetected ? 11 : 4.5;
      const eyeLambda = isActive && isDetected ? 18 : 14;

      curYaw = THREE.MathUtils.damp(curYaw, targetYaw, rotLambda, dt);
      curPitch = THREE.MathUtils.damp(curPitch, targetPitch, rotLambda, dt);
      curRoll = THREE.MathUtils.damp(curRoll, targetRoll, rotLambda, dt);
      curLeftOpen = THREE.MathUtils.damp(curLeftOpen, targetLeftOpen, eyeLambda, dt);
      curRightOpen = THREE.MathUtils.damp(curRightOpen, targetRightOpen, eyeLambda, dt);
      curMouthOpen = THREE.MathUtils.damp(curMouthOpen, targetMouthOpen, 14, dt);
      curSmile = THREE.MathUtils.damp(curSmile, targetSmile, 8, dt);
      curJawScale = THREE.MathUtils.damp(curJawScale, targetJawScale, 4, dt);

      headPivot.rotation.set(curPitch, curYaw, curRoll);
      headInner.scale.set(curJawScale, 1, 1);

      // Subtle eye gaze follows turn slightly for lifelike presence
      const gazeY = THREE.MathUtils.clamp(-curYaw * 0.16, -0.14, 0.14);
      const gazeX = THREE.MathUtils.clamp(-curPitch * 0.12, -0.1, 0.1);
      leftEye.eyeball.rotation.set(gazeX, gazeY, 0);
      rightEye.eyeball.rotation.set(gazeX, gazeY, 0);

      const browLift = Math.max(0, -curPitch * 1.4) + curSmile * 0.28;
      applyLidState(leftEye, curLeftOpen, browLift);
      applyLidState(rightEye, curRightOpen, browLift);

      // Mouth articulation (smile lift + open cavity)
      mouthGroup.scale.set(1 + curSmile * 0.18, 1 + curMouthOpen * 0.25, 1);
      upperLip.position.y = curMouthOpen * 0.025 + curSmile * 0.008;
      lowerLip.position.y = -curMouthOpen * 0.078;
      mouthLine.scale.y = 1 + curMouthOpen * 1.5;
      mouthLine.position.y = -curMouthOpen * 0.025;
      mouthCavity.scale.y = 0.04 + curMouthOpen * 0.85;
      mouthCavity.position.y = -0.012 - curMouthOpen * 0.025;
      _colorTarget.copy(_lipBaseColor).lerp(_lipDarkColor, curMouthOpen * 0.7);
      mouthLineMat.color.copy(_colorTarget);

      // Gentle vertical sweep on biometric scan ring when scanning or complete
      const targetRingOpacity = isDone ? 0.55 : isActive ? 0.34 : 0.0;
      curRingOpacity = THREE.MathUtils.damp(curRingOpacity, targetRingOpacity, 5, dt);
      scanRingMat.opacity = curRingOpacity;
      if (curRingOpacity > 0.01) {
        const sweepColor = isDone ? _scanColorEmerald : _scanColorGold;
        scanRingMat.color.copy(sweepColor);
        scanRingMat.emissive.copy(sweepColor);
        scanRing.position.y = isDone ? -0.95 : Math.sin(idleTime * 1.65) * 0.92;
      }

      // Subtle living breath micro-motion on shoulders
      bustRoot.position.y = 0.04 + Math.sin(idleTime * 1.8) * 0.012;

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    // ResizeObserver keeps aspect ratio crisp inside responsive grid cards
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || disposed) return;
      const w = Math.max(180, Math.floor(entry.contentRect.width));
      const h = Math.max(135, Math.floor(entry.contentRect.height));
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    ro.observe(container);

    tick();

    return () => {
      disposed = true;
      ro.disconnect();
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);

      const disposedGeos = new Set<THREE.BufferGeometry>();
      const disposedMats = new Set<THREE.Material>();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (!disposedGeos.has(obj.geometry)) {
            disposedGeos.add(obj.geometry);
            obj.geometry.dispose();
          }
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          }
        }
      });
      envTex.dispose();
      renderer.dispose();
      container.innerHTML = '';
    };
  }, [telemetryRef]);

  const badge = EXPRESSION_BADGE[badgeKey];

  return (
    <div className="relative rounded-2xl overflow-hidden aspect-[4/3] bg-[#DFD5C6] border border-[#D4C7B5] select-none">
      {/* Dedicated isolated mount container for WebGL canvas */}
      <div ref={mountRef} className="w-full h-full" aria-label="Live 3D Face Twin" />

      {/* Clean minimal top-left caption (solid warm surface, no backdrop-filter) */}
      <div className="pointer-events-none absolute top-2.5 left-2.5">
        <span className="inline-block rounded-md bg-[#2B1810]/85 text-[#F6EBC5] text-[10px] font-semibold tracking-wider uppercase px-2 py-0.5">
          3D Face Model
        </span>
      </div>

      {/* Live expression badge matching reference card style (static, zero pulsing dots) */}
      <div className="pointer-events-none absolute bottom-2.5 inset-x-0 flex justify-center">
        <span
          className={`inline-block rounded-md px-3 py-1 text-[11px] font-bold tracking-widest uppercase shadow-sm transition-colors duration-150 ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>
    </div>
  );
}
