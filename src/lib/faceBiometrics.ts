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
