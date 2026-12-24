/**
 * Real neural-network Face ID engine powered by @vladmandic/face-api
 * running 100% locally in the browser using bundled models under /models/:
 *   - TinyFaceDetector        (accurate face bounding box, ignores walls/ceilings)
 *   - FaceLandmark68Net       (68 eye/nose/jaw landmarks for real 3D yaw & pitch)
 *   - FaceRecognitionNet      (128-dim ResNet FaceNet identity embedding)
 *
 * Raw photographs are never saved; only compact 128-element numeric embeddings
 * and their SHA-256 hashes are stored on the server.
 */
import * as faceapi from '@vladmandic/face-api';

export type FacePose = 'center' | 'left' | 'right' | 'up' | 'down';

export const POSE_SEQUENCE: FacePose[] = ['center', 'left', 'right', 'up', 'down'];

export interface PoseMeta {
  pose: FacePose;
  label: string;
  shortLabel: string;
  instruction: string;
}

export const POSE_META: Record<FacePose, PoseMeta> = {
  center: {
    pose: 'center',
    label: 'Look straight',
    shortLabel: 'Center',
    instruction: 'Look straight at the camera inside the oval',
  },
  left: {
    pose: 'left',
    label: 'Turn left',
    shortLabel: 'Left',
    instruction: 'Slowly turn your head to your left',
  },
  right: {
    pose: 'right',
    label: 'Turn right',
    shortLabel: 'Right',
    instruction: 'Slowly turn your head to your right',
  },
  up: {
    pose: 'up',
    label: 'Look up',
    shortLabel: 'Up',
    instruction: 'Slowly tilt your chin up',
  },
  down: {
    pose: 'down',
    label: 'Look down',
    shortLabel: 'Down',
    instruction: 'Slowly tilt your chin down',
  },
};

export interface PoseMetric {
  yaw: number;
  pitch: number;
}

export interface PoseBaseline {
  yaw: number;
  pitch: number;
  centerDescriptor: number[];
}

export type LiveFaceExpression =
  | 'IDLE'
  | 'TRACKING'
  | 'WINK'
  | 'BLINK'
  | 'SMILE'
  | 'OPEN'
  | 'LEFT'
  | 'RIGHT'
  | 'UP'
  | 'DOWN';

export interface LiveFaceTelemetry {
  yaw: number; // -1 (left) .. +1 (right) in mirrored selfie view
  pitch: number; // ~0.25 (up) .. ~0.70 (down)
  roll: number; // radians, negative = tilted toward screen left
  leftEyeOpen: number; // 0 (closed) .. 1 (open) — viewer left eye (mirrored)
  rightEyeOpen: number; // 0 (closed) .. 1 (open) — viewer right eye (mirrored)
  mouthOpen: number; // 0 (closed) .. 1 (open)
  smile: number; // 0 (neutral) .. 1 (wide smile)
  jawRatio: number; // subtle face width factor (~0.92..1.09)
  expression: LiveFaceExpression;
}

export interface FaceAnalysisResult {
  detected: boolean;
  multipleFaces: boolean;
  faceCount: number;
  confidence: number;
  yaw: number; // negative = turned toward screen LEFT (mirrored), positive = RIGHT
  pitch: number; // lower = chin tilted UP, higher = chin tilted DOWN
  message: string;
  descriptor: number[] | null; // 128-dim FaceNet embedding
  box?: { x: number; y: number; width: number; height: number };
  telemetry?: LiveFaceTelemetry;
}

export interface PoseMatchEvaluation {
  matched: boolean;
  progress: number; // 0..1 visual ring progress
  yawDelta: number;
  pitchDelta: number;
  hint: string;
}

const MODEL_BASE_URL = '/models';
let loadPromise: Promise<void> | null = null;

export function ensureFaceModelsLoaded(): Promise<void> {
  if (!loadPromise) {
    loadPromise = Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_BASE_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_BASE_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_BASE_URL),
    ])
      .then(() => undefined)
      .catch((err) => {
        loadPromise = null;
        throw err;
      });
  }
  return loadPromise;
}

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function averageDescriptors(vectors: number[][]): number[] {
  if (vectors.length === 0) return [];
  const dim = vectors[0].length;
  const avg = new Array<number>(dim).fill(0);
  let count = 0;
  for (const vec of vectors) {
    if (vec.length !== dim) continue;
    for (let i = 0; i < dim; i++) avg[i] += vec[i];
    count++;
  }
  if (count === 0) return [];
  return avg.map((v) => Number((v / count).toFixed(6)));
}

function emptyResult(message: string, faceCount = 0): FaceAnalysisResult {
  return {
    detected: false,
    multipleFaces: faceCount > 1,
    faceCount,
    confidence: 0,
    yaw: 0,
    pitch: 0.45,
    message,
    descriptor: null,
  };
}

function computeYawPitch(landmarks: faceapi.FaceLandmarks68): PoseMetric {
  const pts = landmarks.positions;
  const jawLeft = pts[0];
  const jawRight = pts[16];
  const chin = pts[8];
  const noseTip = pts[30];

  const leftEye = landmarks.getLeftEye();
  const rightEye = landmarks.getRightEye();
  const avgY = (arr: faceapi.Point[]) => arr.reduce((s, p) => s + p.y, 0) / Math.max(1, arr.length);
  const eyeCenterY = (avgY(leftEye) + avgY(rightEye)) / 2;

  // Yaw: relative nose tip horizontal position between left & right jaw edges
  // In mirrored selfie coordinates: turning LEFT shifts nose closer to jawLeft -> yaw < 0
  const distLeft = Math.max(1, noseTip.x - jawLeft.x);
  const distRight = Math.max(1, jawRight.x - noseTip.x);
  const yaw = (distLeft - distRight) / (distLeft + distRight);

  // Pitch: vertical ratio of eye-to-nose vs nose-to-chin
  // Looking UP compresses eye-to-nose distance -> smaller pitch
  // Looking DOWN lengthens eye-to-nose distance -> larger pitch
  const upper = Math.max(1, noseTip.y - eyeCenterY);
  const lower = Math.max(1, chin.y - noseTip.y);
  const pitch = upper / (upper + lower);

  return {
    yaw: Number(yaw.toFixed(4)),
    pitch: Number(pitch.toFixed(4)),
  };
}

function pointDist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function eyeAspectRatio(eye: faceapi.Point[]): number {
  if (eye.length < 6) return 0.28;
  const v1 = pointDist(eye[1], eye[5]);
  const v2 = pointDist(eye[2], eye[4]);
  const h = Math.max(1, pointDist(eye[0], eye[3]));
  return (v1 + v2) / (2 * h);
}

function computeLiveFaceTelemetry(
  landmarks: faceapi.FaceLandmarks68,
  yaw: number,
  pitch: number
): LiveFaceTelemetry {
  const pts = landmarks.positions;
  const leftEye = landmarks.getLeftEye(); // viewer-left on mirrored canvas
  const rightEye = landmarks.getRightEye(); // viewer-right on mirrored canvas
  const mouth = landmarks.getMouth();

  const avgPoint = (arr: faceapi.Point[]) => ({
    x: arr.reduce((s, p) => s + p.x, 0) / Math.max(1, arr.length),
    y: arr.reduce((s, p) => s + p.y, 0) / Math.max(1, arr.length),
  });

  const leftCenter = avgPoint(leftEye);
  const rightCenter = avgPoint(rightEye);
  const eyeCenter = {
    x: (leftCenter.x + rightCenter.x) / 2,
    y: (leftCenter.y + rightCenter.y) / 2,
  };

  // Head side-tilt roll angle (radians)
  const roll = Math.atan2(rightCenter.y - leftCenter.y, rightCenter.x - leftCenter.x);

  // Eye Aspect Ratio -> normalized openness 0 (shut) .. 1 (open)
  const leftEar = eyeAspectRatio(leftEye);
  const rightEar = eyeAspectRatio(rightEye);
  const normOpen = (ear: number) => Math.max(0, Math.min(1, (ear - 0.175) / 0.11));
  const leftEyeOpen = normOpen(leftEar);
  const rightEyeOpen = normOpen(rightEar);

  // Subtle face width factor from jaw edges vs eye-to-chin height
  const jawWidth = pointDist(pts[0], pts[16]);
  const faceHeight = Math.max(1, pointDist(eyeCenter, pts[8]) * 1.72);
  const jawRatio = Math.max(0.92, Math.min(1.09, 0.88 + (jawWidth / faceHeight) * 0.14));

  // Mouth openness & gentle smile detection
  let mouthOpen = 0;
  let smile = 0;
  if (mouth.length >= 20) {
    const outerWidth = Math.max(1, pointDist(mouth[0], mouth[6]));
    const innerHeight = pointDist(mouth[14], mouth[18]);
    const mar = innerHeight / outerWidth;
    mouthOpen = Math.max(0, Math.min(1, (mar - 0.12) / 0.36));

    // Smile ratio: mouth width relative to jaw width
    const widthRatio = outerWidth / Math.max(1, jawWidth);
    // Corner lift relative to center upper lip
    const cornerAvgY = (mouth[0].y + mouth[6].y) / 2;
    const centerLipY = (mouth[14].y + mouth[18].y) / 2;
    const cornerLift = Math.max(0, (centerLipY - cornerAvgY) / outerWidth);
    smile = Math.max(
      0,
      Math.min(1, (widthRatio - 0.37) * 5.2 + cornerLift * 3.8)
    );
  }

  // Expression badge priority (matches clean live WINK / BLINK / pose callouts)
  let expression: LiveFaceExpression = 'TRACKING';
  const relativelyLevel = Math.abs(yaw) < 0.38 && pitch < 0.63;
  if (relativelyLevel && leftEyeOpen < 0.36 && rightEyeOpen < 0.36) {
    expression = 'BLINK';
  } else if (
    relativelyLevel &&
    ((leftEyeOpen < 0.38 && rightEyeOpen > 0.56 && rightEyeOpen - leftEyeOpen > 0.25) ||
      (rightEyeOpen < 0.38 && leftEyeOpen > 0.56 && leftEyeOpen - rightEyeOpen > 0.25))
  ) {
    expression = 'WINK';
  } else if (mouthOpen > 0.42) {
    expression = 'OPEN';
  } else if (smile > 0.52) {
    expression = 'SMILE';
  } else if (yaw < -0.18) {
    expression = 'LEFT';
  } else if (yaw > 0.18) {
    expression = 'RIGHT';
  } else if (pitch < 0.36) {
    expression = 'UP';
  } else if (pitch > 0.55) {
    expression = 'DOWN';
  }

  return {
    yaw,
    pitch,
    roll: Number(roll.toFixed(4)),
    leftEyeOpen: Number(leftEyeOpen.toFixed(3)),
    rightEyeOpen: Number(rightEyeOpen.toFixed(3)),
    mouthOpen: Number(mouthOpen.toFixed(3)),
    smile: Number(smile.toFixed(3)),
    jawRatio: Number(jawRatio.toFixed(3)),
    expression,
  };
}

const detectorOptions = new faceapi.TinyFaceDetectorOptions({
  inputSize: 224,
  scoreThreshold: 0.45,
});

export async function analyzeVideoFrame(video: HTMLVideoElement): Promise<FaceAnalysisResult> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return emptyResult('Camera stream is warming up…');
  }

  await ensureFaceModelsLoaded();

  // Mirror horizontally onto an offscreen canvas so screen-left matches user's physical left
  const w = 320;
  const h = 240;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return emptyResult('Unable to initialize camera buffer.');

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const targetRatio = w / h;
  const videoRatio = vw / vh;
  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;
  if (videoRatio > targetRatio) {
    sw = vh * targetRatio;
    sx = (vw - sw) / 2;
  } else if (videoRatio < targetRatio) {
    sh = vw / targetRatio;
    sy = (vh - sh) / 2;
  }

  ctx.save();
  ctx.translate(w, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  ctx.restore();

  return analyzeCanvas(canvas);
}

export async function analyzeImageElement(img: HTMLImageElement): Promise<FaceAnalysisResult> {
  await ensureFaceModelsLoaded();
  const canvas = document.createElement('canvas');
  const maxW = 480;
  const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth || img.width));
  canvas.width = Math.max(160, Math.round((img.naturalWidth || img.width) * scale));
  canvas.height = Math.max(120, Math.round((img.naturalHeight || img.height) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return emptyResult('Unable to read image.');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return analyzeCanvas(canvas);
}

async function analyzeCanvas(canvas: HTMLCanvasElement): Promise<FaceAnalysisResult> {
  const detections = await faceapi
    .detectAllFaces(canvas, detectorOptions)
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    return emptyResult('No face detected. Face the camera clearly inside the oval.', 0);
  }
  if (detections.length > 1) {
    return emptyResult('Multiple faces detected. Only one person should be in front of the camera.', detections.length);
  }

  const det = detections[0];
  const box = det.detection.box;

  // Reject tiny/distant faces for reliable FaceNet embeddings
  if (box.width < canvas.width * 0.18 || box.height < canvas.height * 0.22) {
    return emptyResult('Move slightly closer so your face fills the oval.', 1);
  }

  const { yaw, pitch } = computeYawPitch(det.landmarks);
  const telemetry = computeLiveFaceTelemetry(det.landmarks, yaw, pitch);
  const descriptor = Array.from(det.descriptor).map((n) => Number(n.toFixed(6)));

  return {
    detected: true,
    multipleFaces: false,
    faceCount: 1,
    confidence: Number(det.detection.score.toFixed(2)),
    yaw,
    pitch,
    message: 'Face detected.',
    descriptor,
    box: {
      x: box.x / canvas.width,
      y: box.y / canvas.height,
      width: box.width / canvas.width,
      height: box.height / canvas.height,
    },
    telemetry,
  };
}

export function createPoseBaseline(result: FaceAnalysisResult): PoseBaseline | null {
  if (!result.detected || !result.descriptor) return null;
  return {
    yaw: result.yaw,
    pitch: result.pitch,
    centerDescriptor: [...result.descriptor],
  };
}

export function evaluateTargetPose(
  analysis: FaceAnalysisResult,
  baseline: PoseBaseline | null,
  target: FacePose
): PoseMatchEvaluation {
  if (!analysis.detected || !analysis.descriptor) {
    return {
      matched: false,
      progress: 0,
      yawDelta: 0,
      pitchDelta: 0,
      hint: analysis.message,
    };
  }

  if (target === 'center') {
    const straight = Math.abs(analysis.yaw) <= 0.18;
    const progress = Math.max(0, Math.min(1, 1 - Math.abs(analysis.yaw) / 0.35));
    return {
      matched: straight,
      progress: straight ? 1 : Math.min(0.65, progress),
      yawDelta: 0,
      pitchDelta: 0,
      hint: straight ? 'Hold still — calibrating…' : 'Look straight toward the camera',
    };
  }

  if (!baseline) {
    return {
      matched: false,
      progress: 0,
      yawDelta: 0,
      pitchDelta: 0,
      hint: 'Look straight first to calibrate',
    };
  }

  // Ensure the SAME person is turning their head (cannot swap person mid-scan!)
  const samePersonDist = euclideanDistance(analysis.descriptor, baseline.centerDescriptor);
  if (samePersonDist > 0.68) {
    return {
      matched: false,
      progress: 0,
      yawDelta: 0,
      pitchDelta: 0,
      hint: 'Keep the same face inside the frame during all 5 angles',
    };
  }

  const yawDelta = analysis.yaw - baseline.yaw;
  const pitchDelta = analysis.pitch - baseline.pitch;

  // Comfortable, natural mobile Face ID–style turn thresholds
  const YAW_REQ = 0.16;
  const PITCH_REQ = 0.068;

  if (target === 'left') {
    const progress = Math.min(1, Math.max(0, -yawDelta / YAW_REQ));
    const matched = yawDelta <= -YAW_REQ;
    return {
      matched,
      progress,
      yawDelta,
      pitchDelta,
      hint: matched
        ? 'Great — hold left…'
        : yawDelta > 0.08
        ? 'Turn to your left (the other side)'
        : 'Turn your head slightly more left',
    };
  }

  if (target === 'right') {
    const progress = Math.min(1, Math.max(0, yawDelta / YAW_REQ));
    const matched = yawDelta >= YAW_REQ;
    return {
      matched,
      progress,
      yawDelta,
      pitchDelta,
      hint: matched
        ? 'Great — hold right…'
        : yawDelta < -0.08
        ? 'Turn to your right (the other side)'
        : 'Turn your head slightly more right',
    };
  }

  if (target === 'up') {
    const progress = Math.min(1, Math.max(0, -pitchDelta / PITCH_REQ));
    const matched = pitchDelta <= -PITCH_REQ;
    return {
      matched,
      progress,
      yawDelta,
      pitchDelta,
      hint: matched
        ? 'Great — hold looking up…'
        : pitchDelta > 0.04
        ? 'Tilt your chin up, not down'
        : 'Slowly tilt your chin slightly up',
    };
  }

  // target === 'down'
  const progress = Math.min(1, Math.max(0, pitchDelta / PITCH_REQ));
  const matched = pitchDelta >= PITCH_REQ;
  return {
    matched,
    progress,
    yawDelta,
    pitchDelta,
    hint: matched
      ? 'Great — hold looking down…'
      : pitchDelta < -0.04
      ? 'Tilt your chin down, not up'
      : 'Slowly tilt your chin slightly down',
  };
}
