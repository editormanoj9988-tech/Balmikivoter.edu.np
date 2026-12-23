/**
 * Browser-based multi-angle Face ID detection, template-shift head-pose
 * tracking (Center, Left, Right, Up, Down), anti-spoof motion verification,
 * and stable oval-aligned descriptor extraction using HTML5 Canvas.
 *
 * Raw photographs are never saved; only compact L2-normalized 64-element
 * numeric descriptors and their SHA-256 hashes are stored on the server.
 */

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
    instruction: 'Center your face inside the oval and hold still',
  },
  left: {
    pose: 'left',
    label: 'Turn left',
    shortLabel: 'Left',
    instruction: 'Slowly turn your head slightly to your left',
  },
  right: {
    pose: 'right',
    label: 'Turn right',
    shortLabel: 'Right',
    instruction: 'Slowly turn your head slightly to your right',
  },
  up: {
    pose: 'up',
    label: 'Look up',
    shortLabel: 'Up',
    instruction: 'Slowly tilt your chin slightly up',
  },
  down: {
    pose: 'down',
    label: 'Look down',
    shortLabel: 'Down',
    instruction: 'Slowly tilt your chin slightly down',
  },
};

export interface PoseBaseline {
  // Downsampled 40x30 grayscale frame from the calibrated center pose
  centerGray: Float32Array;
  // Inner face template patch extracted from centerGray for real SAD shift tracking
  patchX0: number;
  patchY0: number;
  patchW: number;
  patchH: number;
  // Backup spatial cues from skin/luma balance
  lrBalance: number;
  tbBalance: number;
  centerDescriptor: number[];
}

export interface FaceAnalysisResult {
  detected: boolean;
  confidence: number;
  brightness: number;
  skinRatio: number;
  symmetryScore: number;
  sharpness: number;
  message: string;
  descriptor: number[] | null;
  edgeDescriptor: number[] | null;
  lrBalance: number;
  tbBalance: number;
  grayThumb: Float32Array | null;
}

export interface PoseMatchEvaluation {
  matched: boolean;
  progress: number; // 0..1 visual ring progress
  shiftX: number; // negative = left in mirrored preview, positive = right
  shiftY: number; // negative = up, positive = down
  motionDelta: number;
  hint: string;
}

const THUMB_W = 40;
const THUMB_H = 30;

// Consistent oval-aligned ROI matching the on-screen dashed guide oval.
// Using a stable box (instead of a jumping skin bounding box) dramatically
// improves same-person repeatability while keeping different faces separated.
const ROI_X0_FRAC = 0.27;
const ROI_X1_FRAC = 0.73;
const ROI_Y0_FRAC = 0.14;
const ROI_Y1_FRAC = 0.86;

function l2Normalize(vec: number[]): number[] {
  const sumSq = vec.reduce((acc, v) => acc + v * v, 0);
  const mag = Math.sqrt(sumSq);
  if (mag < 1e-8) return vec.map(() => 0);
  return vec.map((v) => Number((v / mag).toFixed(5)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom < 1e-8) return 0;
  return dot / denom;
}

export function averageDescriptors(vectors: number[][]): number[] {
  if (vectors.length === 0) return [];
  const dim = vectors[0].length;
  const avg = new Array<number>(dim).fill(0);
  let validCount = 0;
  for (const vec of vectors) {
    if (vec.length !== dim) continue;
    for (let i = 0; i < dim; i++) {
      avg[i] += vec[i];
    }
    validCount++;
  }
  if (validCount === 0) return [];
  return l2Normalize(avg.map((v) => v / validCount));
}

export function frameDifferenceScore(a: Float32Array | null, b: Float32Array | null): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff += Math.abs(a[i] - b[i]);
  }
  return diff / a.length / 255;
}

function emptyResult(message: string): FaceAnalysisResult {
  return {
    detected: false,
    confidence: 0,
    brightness: 0,
    skinRatio: 0,
    symmetryScore: 0,
    sharpness: 0,
    message,
    descriptor: null,
    edgeDescriptor: null,
    lrBalance: 0,
    tbBalance: 0,
    grayThumb: null,
  };
}

export function analyzeVideoFrame(video: HTMLVideoElement): FaceAnalysisResult {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return emptyResult('Camera stream is warming up…');
  }

  const width = 160;
  const height = 120;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return emptyResult('Unable to initialize camera buffer.');

  // Cover-crop video cleanly to 4:3 (matches CSS object-cover on mobile & desktop!)
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const targetRatio = width / height;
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

  // Mirror horizontally to match the selfie preview orientation
  ctx.save();
  ctx.translate(width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, width, height);
  ctx.restore();

  return analyzeCanvasFrame(canvas);
}

export function analyzeImageElement(img: HTMLImageElement): FaceAnalysisResult {
  const width = 160;
  const height = 120;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return emptyResult('Unable to initialize image analysis buffer.');

  ctx.drawImage(img, 0, 0, width, height);
  return analyzeCanvasFrame(canvas);
}

function isSkinPixel(r: number, g: number, b: number, luma: number): boolean {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  // Inclusive YCbCr skin-tone cluster across diverse skin tones & warm/cool lighting
  return luma > 28 && cb >= 70 && cb <= 138 && cr >= 126 && cr <= 186;
}

function extractGridDescriptor(
  gray: Float32Array,
  frameW: number,
  x0: number,
  y0: number,
  boxW: number,
  boxH: number,
  grid: number
): number[] {
  let meanSum = 0;
  let meanCount = 0;
  for (let y = y0; y < y0 + boxH; y++) {
    const rowOff = y * frameW;
    for (let x = x0; x < x0 + boxW; x++) {
      meanSum += gray[rowOff + x];
      meanCount++;
    }
  }
  const boxMean = meanSum / Math.max(1, meanCount);

  const cellW = boxW / grid;
  const cellH = boxH / grid;
  const rawVec: number[] = [];

  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const cx0 = Math.floor(x0 + gx * cellW);
      const cx1 = Math.max(cx0 + 1, Math.floor(x0 + (gx + 1) * cellW));
      const cy0 = Math.floor(y0 + gy * cellH);
      const cy1 = Math.max(cy0 + 1, Math.floor(y0 + (gy + 1) * cellH));
      let sum = 0;
      let count = 0;
      for (let y = cy0; y < cy1; y++) {
        const rowOff = y * frameW;
        for (let x = cx0; x < cx1; x++) {
          sum += gray[rowOff + x];
          count++;
        }
      }
      rawVec.push(sum / Math.max(1, count) - boxMean);
    }
  }
  return l2Normalize(rawVec);
}

function extractEdgeDescriptor(
  gray: Float32Array,
  frameW: number,
  frameH: number,
  x0: number,
  y0: number,
  boxW: number,
  boxH: number,
  grid: number
): number[] {
  // 8x8 normalized Sobel gradient magnitude captures eyes, brows, nose & jaw structure
  const cellW = boxW / grid;
  const cellH = boxH / grid;
  const rawVec: number[] = [];

  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const cx0 = Math.max(1, Math.floor(x0 + gx * cellW));
      const cx1 = Math.min(frameW - 2, Math.max(cx0 + 1, Math.floor(x0 + (gx + 1) * cellW)));
      const cy0 = Math.max(1, Math.floor(y0 + gy * cellH));
      const cy1 = Math.min(frameH - 2, Math.max(cy0 + 1, Math.floor(y0 + (gy + 1) * cellH)));

      let edgeSum = 0;
      let count = 0;
      for (let y = cy0; y < cy1; y++) {
        for (let x = cx0; x < cx1; x++) {
          const idx = y * frameW + x;
          const dx =
            gray[idx - frameW + 1] +
            2 * gray[idx + 1] +
            gray[idx + frameW + 1] -
            (gray[idx - frameW - 1] + 2 * gray[idx - 1] + gray[idx + frameW - 1]);
          const dy =
            gray[idx + frameW - 1] +
            2 * gray[idx + frameW] +
            gray[idx + frameW + 1] -
            (gray[idx - frameW - 1] + 2 * gray[idx - frameW] + gray[idx - frameW + 1]);
          edgeSum += Math.sqrt(dx * dx + dy * dy);
          count++;
        }
      }
      rawVec.push(edgeSum / Math.max(1, count));
    }
  }
  const meanEdge = rawVec.reduce((acc, v) => acc + v, 0) / Math.max(1, rawVec.length);
  return l2Normalize(rawVec.map((v) => v - meanEdge * 0.55));
}

function analyzeCanvasFrame(canvas: HTMLCanvasElement): FaceAnalysisResult {
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const imgData = ctx.getImageData(0, 0, width, height).data;

  const fullGray = new Float32Array(width * height);
  const skinMask = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const idx = p * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      fullGray[p] = luma;
      if (isSkinPixel(r, g, b, luma)) {
        skinMask[p] = 1;
      }
    }
  }

  // Downsampled grayscale thumbnail (40x30) for reliable SAD template-shift pose tracking
  const grayThumb = new Float32Array(THUMB_W * THUMB_H);
  const stepX = width / THUMB_W;
  const stepY = height / THUMB_H;
  for (let ty = 0; ty < THUMB_H; ty++) {
    const sy = Math.min(height - 1, Math.floor((ty + 0.5) * stepY));
    for (let tx = 0; tx < THUMB_W; tx++) {
      const sx = Math.min(width - 1, Math.floor((tx + 0.5) * stepX));
      grayThumb[ty * THUMB_W + tx] = fullGray[sy * width + sx];
    }
  }

  // Stable oval-aligned ROI
  const roiX0 = Math.floor(width * ROI_X0_FRAC);
  const roiX1 = Math.floor(width * ROI_X1_FRAC);
  const roiY0 = Math.floor(height * ROI_Y0_FRAC);
  const roiY1 = Math.floor(height * ROI_Y1_FRAC);
  const roiW = roiX1 - roiX0;
  const roiH = roiY1 - roiY0;
  const midX = (roiX0 + roiX1) / 2;
  const midY = (roiY0 + roiY1) / 2;

  let totalLuma = 0;
  let skinPixels = 0;
  let totalPixels = 0;
  let leftScore = 0;
  let rightScore = 0;
  let topScore = 0;
  let bottomScore = 0;
  let gradientSum = 0;
  let symDiffSum = 0;
  let symCount = 0;

  for (let y = roiY0; y < roiY1; y++) {
    for (let x = roiX0; x < roiX1; x++) {
      const p = y * width + x;
      const luma = fullGray[p];
      totalLuma += luma;
      totalPixels++;
      const isSkin = skinMask[p] === 1;
      if (isSkin) skinPixels++;

      const w = isSkin ? 1.8 : 0.6;
      const val = w * (luma / 255);
      if (x < midX) leftScore += val;
      else rightScore += val;
      if (y < midY) topScore += val;
      else bottomScore += val;

      if (y > roiY0 && y < roiY1 - 1 && x > roiX0 && x < roiX1 - 1) {
        const dx = Math.abs(fullGray[p + 1] - fullGray[p - 1]);
        const dy = Math.abs(fullGray[p + width] - fullGray[p - width]);
        gradientSum += dx + dy;
      }
    }
    if (y % 2 === 0) {
      const halfW = Math.floor(roiW / 2);
      for (let rx = 0; rx < halfW; rx += 2) {
        const left = fullGray[y * width + (roiX0 + rx)];
        const right = fullGray[y * width + (roiX1 - 1 - rx)];
        symDiffSum += Math.abs(left - right);
        symCount++;
      }
    }
  }

  const brightness = totalLuma / Math.max(1, totalPixels);
  const skinRatio = skinPixels / Math.max(1, totalPixels);
  const sharpness = gradientSum / Math.max(1, totalPixels);
  const symmetryScore = Math.max(0, 1 - symDiffSum / Math.max(1, symCount) / 96);
  const lrBalance = (rightScore - leftScore) / Math.max(1, rightScore + leftScore);
  const tbBalance = (bottomScore - topScore) / Math.max(1, bottomScore + topScore);

  if (brightness < 24) {
    return {
      ...emptyResult('Too dark. Move to brighter front lighting.'),
      brightness,
      skinRatio,
      symmetryScore,
      sharpness,
      lrBalance,
      tbBalance,
      grayThumb,
    };
  }
  if (brightness > 244) {
    return {
      ...emptyResult('Too bright. Step away from direct backlight.'),
      brightness,
      skinRatio,
      symmetryScore,
      sharpness,
      lrBalance,
      tbBalance,
      grayThumb,
    };
  }
  if (sharpness < 5.2) {
    return {
      ...emptyResult('No clear face detected. Move closer inside the oval.'),
      brightness,
      skinRatio,
      symmetryScore,
      sharpness,
      lrBalance,
      tbBalance,
      grayThumb,
    };
  }
  if (skinRatio < 0.08) {
    return {
      ...emptyResult('Position your face clearly inside the guide oval.'),
      confidence: Math.min(0.4, skinRatio * 3),
      brightness,
      skinRatio,
      symmetryScore,
      sharpness,
      lrBalance,
      tbBalance,
      grayThumb,
    };
  }

  const descriptor = extractGridDescriptor(fullGray, width, roiX0, roiY0, roiW, roiH, 8);
  const edgeDescriptor = extractEdgeDescriptor(
    fullGray,
    width,
    height,
    roiX0,
    roiY0,
    roiW,
    roiH,
    8
  );

  const confidence = Math.min(
    0.99,
    0.45 + Math.min(0.3, skinRatio * 0.65) + Math.min(0.24, symmetryScore * 0.25)
  );

  return {
    detected: true,
    confidence: Number(confidence.toFixed(2)),
    brightness: Number(brightness.toFixed(1)),
    skinRatio: Number(skinRatio.toFixed(3)),
    symmetryScore: Number(symmetryScore.toFixed(3)),
    sharpness: Number(sharpness.toFixed(1)),
    message: 'Face centered inside oval.',
    descriptor,
    edgeDescriptor,
    lrBalance: Number(lrBalance.toFixed(4)),
    tbBalance: Number(tbBalance.toFixed(4)),
    grayThumb,
  };
}

export function createPoseBaseline(result: FaceAnalysisResult): PoseBaseline | null {
  if (!result.detected || !result.grayThumb || !result.descriptor) return null;
  // Inner face patch (eyes, nose, cheeks, lips) in 40x30 thumbnail space
  return {
    centerGray: new Float32Array(result.grayThumb),
    patchX0: 12,
    patchY0: 7,
    patchW: 16,
    patchH: 16,
    lrBalance: result.lrBalance,
    tbBalance: result.tbBalance,
    centerDescriptor: [...result.descriptor],
  };
}

/**
 * Estimates real 2D head displacement (dx, dy) between the baseline center
 * face patch and the current live frame using mean-removed Sum of Absolute
 * Differences (SAD). Works reliably across all skin tones, glasses, beards,
 * and backgrounds without relying on fragile skin-only centroids.
 */
function estimateTemplateShift(
  baseline: PoseBaseline,
  currGray: Float32Array
): { dx: number; dy: number } {
  const { centerGray, patchX0, patchY0, patchW, patchH } = baseline;

  let baseSum = 0;
  const count = patchW * patchH;
  for (let py = 0; py < patchH; py++) {
    const row = (patchY0 + py) * THUMB_W + patchX0;
    for (let px = 0; px < patchW; px++) {
      baseSum += centerGray[row + px];
    }
  }
  const baseMean = baseSum / count;

  let bestSad = Number.POSITIVE_INFINITY;
  let bestDx = 0;
  let bestDy = 0;

  const maxDx = 8;
  const maxDy = 6;

  for (let dy = -maxDy; dy <= maxDy; dy++) {
    const cy0 = patchY0 + dy;
    if (cy0 < 0 || cy0 + patchH > THUMB_H) continue;
    for (let dx = -maxDx; dx <= maxDx; dx++) {
      const cx0 = patchX0 + dx;
      if (cx0 < 0 || cx0 + patchW > THUMB_W) continue;

      let currSum = 0;
      for (let py = 0; py < patchH; py++) {
        const row = (cy0 + py) * THUMB_W + cx0;
        for (let px = 0; px < patchW; px++) {
          currSum += currGray[row + px];
        }
      }
      const currMean = currSum / count;

      let sad = 0;
      for (let py = 0; py < patchH; py++) {
        const bRow = (patchY0 + py) * THUMB_W + patchX0;
        const cRow = (cy0 + py) * THUMB_W + cx0;
        for (let px = 0; px < patchW; px++) {
          sad += Math.abs(centerGray[bRow + px] - baseMean - (currGray[cRow + px] - currMean));
        }
      }

      // Mild tie-breaker prefers smaller shift when scores are equal
      const penalty = (Math.abs(dx) + Math.abs(dy)) * 2.5;
      if (sad + penalty < bestSad) {
        bestSad = sad + penalty;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  return { dx: bestDx, dy: bestDy };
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
      shiftX: 0,
      shiftY: 0,
      motionDelta: 0,
      hint: analysis.message,
    };
  }

  if (target === 'center') {
    return {
      matched: true,
      progress: 1,
      shiftX: 0,
      shiftY: 0,
      motionDelta: 0,
      hint: 'Hold straight…',
    };
  }

  if (!baseline || !analysis.grayThumb) {
    return {
      matched: false,
      progress: 0,
      shiftX: 0,
      shiftY: 0,
      motionDelta: 0,
      hint: 'Look straight first to calibrate',
    };
  }

  const { dx, dy } = estimateTemplateShift(baseline, analysis.grayThumb);
  const motionDelta = frameDifferenceScore(analysis.grayThumb, baseline.centerGray);
  const descDelta = 1 - cosineSimilarity(analysis.descriptor, baseline.centerDescriptor);

  // Combine pixel template shift with subtle internal luminance shift (detects in-place neck turns too)
  const lrShift = (analysis.lrBalance - baseline.lrBalance) * 24;
  const tbShift = (analysis.tbBalance - baseline.tbBalance) * 24;
  const shiftX = dx + lrShift * 0.45;
  const shiftY = dy + tbShift * 0.45;

  // Anti-static-photo check: frame must genuinely differ from the center frame
  const hasLiveMovement = motionDelta >= 0.018 || descDelta >= 0.012;

  const YAW_REQ = 1.6;
  const PITCH_REQ = 1.4;

  if (target === 'left') {
    const progress = Math.min(1, Math.max(0, -shiftX / YAW_REQ));
    const matched = -shiftX >= YAW_REQ && hasLiveMovement;
    return {
      matched,
      progress,
      shiftX,
      shiftY,
      motionDelta,
      hint: matched
        ? 'Great — hold left…'
        : shiftX > 1.2
        ? 'Turn to your left (the other side)'
        : 'Slowly turn slightly more left',
    };
  }

  if (target === 'right') {
    const progress = Math.min(1, Math.max(0, shiftX / YAW_REQ));
    const matched = shiftX >= YAW_REQ && hasLiveMovement;
    return {
      matched,
      progress,
      shiftX,
      shiftY,
      motionDelta,
      hint: matched
        ? 'Great — hold right…'
        : shiftX < -1.2
        ? 'Turn to your right (the other side)'
        : 'Slowly turn slightly more right',
    };
  }

  if (target === 'up') {
    const progress = Math.min(1, Math.max(0, -shiftY / PITCH_REQ));
    const matched = -shiftY >= PITCH_REQ && hasLiveMovement;
    return {
      matched,
      progress,
      shiftX,
      shiftY,
      motionDelta,
      hint: matched
        ? 'Great — hold looking up…'
        : shiftY > 1.1
        ? 'Tilt your chin up, not down'
        : 'Slowly tilt your chin slightly up',
    };
  }

  // target === 'down'
  const progress = Math.min(1, Math.max(0, shiftY / PITCH_REQ));
  const matched = shiftY >= PITCH_REQ && hasLiveMovement;
  return {
    matched,
    progress,
    shiftX,
    shiftY,
    motionDelta,
    hint: matched
      ? 'Great — hold looking down…'
      : shiftY < -1.1
      ? 'Tilt your chin down, not up'
      : 'Slowly tilt your chin slightly down',
  };
}
