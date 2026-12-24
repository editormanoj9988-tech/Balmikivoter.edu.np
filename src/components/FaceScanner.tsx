import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  ScanFace,
  RotateCcw,
  Lock,
} from 'lucide-react';
import {
  analyzeImageElement,
  analyzeVideoFrame,
  averageDescriptors,
  createPoseBaseline,
  ensureFaceModelsLoaded,
  evaluateTargetPose,
  POSE_META,
  POSE_SEQUENCE,
  type FaceAnalysisResult,
  type FacePose,
  type LiveFaceTelemetry,
  type PoseBaseline,
  type PoseMetric,
} from '../lib/faceBiometrics';
import { Live3DFaceTwin } from './Live3DFaceTwin';

interface FaceScannerProps {
  voterToken: string;
  faceEnrolled: boolean;
  onBack?: () => void;
  onSuccess: (payload: {
    faceProofToken: string;
    similarity: number;
    enrolledNow: boolean;
  }) => void;
}

const TOTAL_TICKS = 60;
const HOLD_TICKS_REQUIRED: Record<FacePose, number> = {
  center: 3, // ~660ms calm hold to calibrate baseline
  left: 2,   // ~440ms clear turn hold
  right: 2,
  up: 2,
  down: 2,
};

function tickPoseSector(angleDeg: number): Exclude<FacePose, 'center'> {
  // angleDeg: 0 = top (12 o'clock), clockwise to 360
  if (angleDeg >= 315 || angleDeg < 45) return 'up';
  if (angleDeg >= 45 && angleDeg < 135) return 'right';
  if (angleDeg >= 135 && angleDeg < 225) return 'down';
  return 'left';
}

export function FaceScanner({ voterToken, faceEnrolled, onBack, onSuccess }: FaceScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Refs avoid stale closures inside the live camera polling loop
  const baselineRef = useRef<PoseBaseline | null>(null);
  const activePoseRef = useRef<FacePose>('center');
  const completedPosesRef = useRef<Set<FacePose>>(new Set());
  const angleDescriptorsRef = useRef<Partial<Record<FacePose, number[]>>>({});
  const poseMetricsRef = useRef<Partial<Record<FacePose, PoseMetric>>>({});
  const centerFramesRef = useRef<number[][]>([]);
  const centerMetricsRef = useRef<PoseMetric[]>([]);
  const holdTicksRef = useRef<number>(0);
  const pausedRef = useRef<boolean>(false);
  const inFlightRef = useRef<boolean>(false);
  const scanSessionRef = useRef<number>(0);
  const telemetryRef = useRef<LiveFaceTelemetry | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const mode: 'verify' | 'enroll' = faceEnrolled ? 'verify' : 'enroll';
  const [activePose, setActivePose] = useState<FacePose>('center');
  const [completedPoses, setCompletedPoses] = useState<FacePose[]>([]);
  const [poseProgress, setPoseProgress] = useState<number>(0);
  const [faceDetected, setFaceDetected] = useState(false);
  const [liveHint, setLiveHint] = useState(POSE_META.center.instruction);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const stopCamera = useCallback(() => {
    scanSessionRef.current += 1;
    inFlightRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    telemetryRef.current = null;
    setCameraActive(false);
    setModelLoading(false);
  }, []);

  const resetScanProgress = useCallback(() => {
    scanSessionRef.current += 1;
    baselineRef.current = null;
    activePoseRef.current = 'center';
    completedPosesRef.current = new Set();
    angleDescriptorsRef.current = {};
    poseMetricsRef.current = {};
    centerFramesRef.current = [];
    centerMetricsRef.current = [];
    holdTicksRef.current = 0;
    pausedRef.current = false;
    inFlightRef.current = false;
    telemetryRef.current = null;

    setActivePose('center');
    setCompletedPoses([]);
    setPoseProgress(0);
    setFaceDetected(false);
    setLiveHint(POSE_META.center.instruction);
    setErrorMsg('');
    setSuccessMsg('');
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const submitPayload = useCallback(
    async (
      targetMode: 'verify' | 'enroll',
      payload: {
        descriptor: number[];
        angleDescriptors?: Partial<Record<FacePose, number[]>>;
        poseMetrics?: Partial<Record<FacePose, PoseMetric>>;
        posesCompleted?: FacePose[];
        modelVersion: 'facenet128_v3';
        method: 'liveness_5pose' | 'photo_fallback';
      }
    ) => {
      setBusy(true);
      setErrorMsg('');
      try {
        const url = targetMode === 'enroll' ? '/api/voter/face/enroll' : '/api/voter/face/verify';
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${voterToken}`,
          },
          body: JSON.stringify(payload),
        });
        const data = await resp.json();
        if (!resp.ok) {
          // Keep polling paused until the user taps "Try scan again" (prevents infinite re-submit loop)
          pausedRef.current = true;
          const simText =
            typeof data.similarity === 'number' ? ` (match ${data.similarity}%)` : '';
          setErrorMsg(
            (data.error || 'Face verification failed. Please scan again in good light.') +
              (simText && !String(data.error || '').includes('%') ? simText : '')
          );
          setLiveHint('Scan paused — tap "Try scan again" below.');
          return;
        }
        const sim = targetMode === 'enroll' ? 100 : Number(data.similarity || 100);
        setSuccessMsg(
          targetMode === 'enroll'
            ? '5-angle Face ID registered and locked.'
            : `Face verified (${sim.toFixed(1)}% match).`
        );
        stopCamera();
        onSuccess({
          faceProofToken: data.faceProofToken,
          similarity: sim,
          enrolledNow: targetMode === 'enroll',
        });
      } catch {
        pausedRef.current = true;
        setErrorMsg('Network error while checking face verification. Tap "Try scan again".');
      } finally {
        setBusy(false);
      }
    },
    [onSuccess, stopCamera, voterToken]
  );

  // Live 5-angle Face ID polling loop (async, non-overlapping ~220ms ticks for mobile CPUs)
  useEffect(() => {
    if (!cameraActive) return;

    let cancelled = false;
    const id = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || pausedRef.current || inFlightRef.current) return;

      const sessionAtStart = scanSessionRef.current;
      inFlightRef.current = true;

      void (async () => {
        try {
          const result: FaceAnalysisResult = await analyzeVideoFrame(video);
          if (cancelled || pausedRef.current || sessionAtStart !== scanSessionRef.current) {
            return;
          }

          setFaceDetected(result.detected);
          telemetryRef.current = result.detected && result.telemetry ? result.telemetry : null;

          const currentTarget = activePoseRef.current;
          const evalRes = evaluateTargetPose(result, baselineRef.current, currentTarget);

          if (evalRes.matched && result.descriptor) {
            holdTicksRef.current += 1;

            if (currentTarget === 'center') {
              centerFramesRef.current.push(result.descriptor);
              centerMetricsRef.current.push({ yaw: result.yaw, pitch: result.pitch });
            }

            const needed = HOLD_TICKS_REQUIRED[currentTarget];
            setPoseProgress(Math.min(1, holdTicksRef.current / needed));
            setLiveHint(evalRes.hint);

            if (holdTicksRef.current >= needed) {
              if (currentTarget === 'center') {
                const base = createPoseBaseline(result);
                const avgCenter = averageDescriptors(centerFramesRef.current);
                const metrics = centerMetricsRef.current;
                const avgYaw =
                  metrics.length > 0
                    ? metrics.reduce((s, m) => s + m.yaw, 0) / metrics.length
                    : result.yaw;
                const avgPitch =
                  metrics.length > 0
                    ? metrics.reduce((s, m) => s + m.pitch, 0) / metrics.length
                    : result.pitch;
                const stableYaw = Number(avgYaw.toFixed(4));
                const stablePitch = Number(avgPitch.toFixed(4));
                const centerDesc = avgCenter.length === 128 ? avgCenter : result.descriptor;
                if (base) {
                  base.centerDescriptor = centerDesc;
                  base.yaw = stableYaw;
                  base.pitch = stablePitch;
                }
                baselineRef.current = base;
                angleDescriptorsRef.current.center = centerDesc;
                poseMetricsRef.current.center = { yaw: stableYaw, pitch: stablePitch };
              } else {
                angleDescriptorsRef.current[currentTarget] = result.descriptor;
                poseMetricsRef.current[currentTarget] = {
                  yaw: result.yaw,
                  pitch: result.pitch,
                };
              }

              completedPosesRef.current.add(currentTarget);
              const doneList = POSE_SEQUENCE.filter((p) => completedPosesRef.current.has(p));
              setCompletedPoses(doneList);
              holdTicksRef.current = 0;

              const nextIdx = POSE_SEQUENCE.indexOf(currentTarget) + 1;
              if (nextIdx < POSE_SEQUENCE.length) {
                const nextPose = POSE_SEQUENCE[nextIdx];
                activePoseRef.current = nextPose;
                setActivePose(nextPose);
                setPoseProgress(0);
                setLiveHint(POSE_META[nextPose].instruction);
              } else {
                // Pause loop before submitting so we never double-submit or loop on error
                pausedRef.current = true;
                setPoseProgress(1);
                setLiveHint('All 5 angles captured. Verifying identity…');

                const centerDesc =
                  angleDescriptorsRef.current.center &&
                  angleDescriptorsRef.current.center.length === 128
                    ? angleDescriptorsRef.current.center
                    : result.descriptor;

                void submitPayload(mode, {
                  descriptor: centerDesc,
                  angleDescriptors: { ...angleDescriptorsRef.current },
                  poseMetrics: { ...poseMetricsRef.current },
                  posesCompleted: doneList,
                  modelVersion: 'facenet128_v3',
                  method: 'liveness_5pose',
                });
              }
            }
          } else {
            // Gentle decay so a single jitter frame doesn't reset progress
            holdTicksRef.current = Math.max(0, holdTicksRef.current - 0.5);
            setPoseProgress(
              currentTarget === 'center'
                ? Math.min(0.45, evalRes.progress * 0.45)
                : Math.min(0.95, evalRes.progress * 0.92)
            );
            setLiveHint(evalRes.hint || POSE_META[currentTarget].instruction);
          }
        } catch {
          if (!cancelled && sessionAtStart === scanSessionRef.current) {
            pausedRef.current = true;
            setErrorMsg(
              'Face ID model failed to analyze the camera frame. Please reload the page and try again.'
            );
            setLiveHint('Scan paused — tap "Try scan again" below.');
          }
        } finally {
          if (sessionAtStart === scanSessionRef.current) {
            inFlightRef.current = false;
          }
        }
      })();
    }, 150);

    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [cameraActive, mode, submitPayload]);

  const startCamera = async () => {
    resetScanProgress();

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraDenied(true);
      setErrorMsg('Camera is unavailable here. You can upload a clear portrait photo instead.');
      return;
    }

    try {
      setModelLoading(true);
      setLiveHint('Loading Face ID model…');
      const [stream] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        }),
        ensureFaceModelsLoaded(),
      ]);
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraDenied(false);
      setModelLoading(false);
      setLiveHint(POSE_META.center.instruction);
      setCameraActive(true);
    } catch (err) {
      setModelLoading(false);
      const isModelErr =
        err instanceof Error &&
        /model|fetch|load|network|tensor/i.test(err.message) &&
        !/permission|denied|notallowed/i.test(err.message);
      if (isModelErr) {
        setErrorMsg('Could not load the local Face ID model files. Please check your connection and retry.');
      } else {
        setCameraDenied(true);
        setErrorMsg('Camera access was blocked. Allow camera permission in your browser settings.');
      }
    }
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    setBusy(true);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        void (async () => {
          try {
            const res = await analyzeImageElement(img);
            if (!res.detected || !res.descriptor) {
              setErrorMsg(res.message);
              setBusy(false);
              return;
            }
            await submitPayload(mode, {
              descriptor: res.descriptor,
              modelVersion: 'facenet128_v3',
              method: 'photo_fallback',
            });
          } catch {
            setErrorMsg('Could not analyze the uploaded photo. Please try a clear front-facing photo.');
            setBusy(false);
          }
        })();
      };
      img.onerror = () => {
        setErrorMsg('Unable to read that image file.');
        setBusy(false);
      };
      img.src = String(reader.result);
    };
    reader.onerror = () => {
      setErrorMsg('Unable to read that image file.');
      setBusy(false);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // Precompute 60 radial ticks with clean sequential index per quadrant
  const ticks = useMemo(() => {
    const cx = 140;
    const cy = 140;
    const rxInner = 92;
    const ryInner = 112;
    const rxOuterBase = 104;
    const ryOuterBase = 124;

    const sectorBuckets: Record<Exclude<FacePose, 'center'>, number> = {
      up: 0,
      right: 0,
      down: 0,
      left: 0,
    };

    const list = Array.from({ length: TOTAL_TICKS }, (_, i) => {
      const angleDeg = (i / TOTAL_TICKS) * 360;
      const rad = ((angleDeg - 90) * Math.PI) / 180;
      const sector = tickPoseSector(angleDeg);
      const orderInSector = sectorBuckets[sector];
      sectorBuckets[sector] += 1;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      return {
        key: i,
        sector,
        orderInSector,
        x1: cx + rxInner * cos,
        y1: cy + ryInner * sin,
        x2Idle: cx + rxOuterBase * cos,
        y2Idle: cy + ryOuterBase * sin,
        x2Active: cx + (rxOuterBase + 5) * cos,
        y2Active: cy + (ryOuterBase + 5) * sin,
      };
    });

    return { list, counts: sectorBuckets };
  }, []);

  const doneSet = new Set(completedPoses);
  const allDone = completedPoses.length === POSE_SEQUENCE.length;

  return (
    <div className="max-w-3xl mx-auto blc-card p-6 sm:p-8 space-y-5">
      {onBack && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            stopCamera();
            onBack();
          }}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#9A422D] hover:text-[#2B1810]"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      )}
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="blc-pill mb-3">Step 1 of 2, required</span>
          <h2 className="text-3xl font-bold text-[#2B1810] tracking-tight">
            {mode === 'enroll' ? 'Register your face' : 'Face verification'}
          </h2>
        </div>
        {cameraActive && (
          <button
            type="button"
            disabled={busy}
            onClick={() => resetScanProgress()}
            className="text-xs font-medium text-[#9A422D] hover:text-[#2B1810] inline-flex items-center gap-1 mt-1"
            title="Restart 5-angle scan"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Restart
          </button>
        )}
      </div>

      {/* Side-by-side Live Camera + Sculpted 3D Face Twin */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
        {/* Espresso viewport with always-mounted <video> so Android/Safari play() never hangs */}
        <div className="relative bg-[#3A1F14] rounded-2xl overflow-hidden aspect-[4/3] flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className={`absolute inset-0 w-full h-full object-cover scale-x-[-1] transition-opacity duration-200 ${
              cameraActive ? 'opacity-100' : 'opacity-0'
            }`}
          />

        {cameraActive && (
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#2B1810]/70 via-transparent to-[#2B1810]/25" />
        )}

        {/* Face ID style segmented SVG radial ring + center oval */}
        <div className="pointer-events-none relative z-10 flex items-center justify-center">
          <svg
            viewBox="0 0 280 280"
            className="w-[228px] h-[228px] sm:w-[258px] sm:h-[258px] overflow-visible"
            aria-hidden="true"
          >
            <ellipse
              cx="140"
              cy="140"
              rx="84"
              ry="104"
              fill="none"
              stroke={allDone ? '#5BD68F' : faceDetected ? '#E8C46A' : '#C49335'}
              strokeWidth="2.5"
              strokeDasharray="6 6"
              opacity={cameraActive ? 0.9 : 0.75}
              className="transition-colors duration-200"
            />

            {ticks.list.map((t) => {
              const sectorCompleted = doneSet.has(t.sector);
              const isCenterStep = cameraActive && activePose === 'center';
              const isTargetSector = cameraActive && activePose === t.sector;

              let stroke = 'rgba(196, 147, 53, 0.25)';
              let strokeWidth = 2.4;
              let x2 = t.x2Idle;
              let y2 = t.y2Idle;

              if (sectorCompleted || (isCenterStep && doneSet.has('center'))) {
                stroke = '#5BD68F';
                strokeWidth = 3.2;
                x2 = t.x2Active;
                y2 = t.y2Active;
              } else if (isCenterStep) {
                stroke = poseProgress > 0.35 ? '#5BD68F' : 'rgba(232, 196, 106, 0.78)';
                strokeWidth = poseProgress > 0.35 ? 3 : 2.5;
              } else if (isTargetSector) {
                const totalInSector = Math.max(1, ticks.counts[t.sector]);
                const lit = (t.orderInSector + 1) / totalInSector <= poseProgress;
                stroke = lit ? '#5BD68F' : '#C49335';
                strokeWidth = lit ? 3.5 : 3;
                x2 = lit ? t.x2Active : t.x2Idle;
                y2 = lit ? t.y2Active : t.y2Idle;
              }

              return (
                <line
                  key={t.key}
                  x1={t.x1}
                  y1={t.y1}
                  x2={x2}
                  y2={y2}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  className="transition-all duration-150"
                />
              );
            })}
          </svg>

          {cameraActive && !allDone && activePose === 'left' && (
            <div className="absolute left-3 sm:left-6 top-1/2 -translate-y-1/2 bg-[#2B1810]/85 border border-[#C49335] text-[#F6EBC5] rounded-full p-2 animate-pulse">
              <ArrowLeft className="w-5 h-5" />
            </div>
          )}
          {cameraActive && !allDone && activePose === 'right' && (
            <div className="absolute right-3 sm:right-6 top-1/2 -translate-y-1/2 bg-[#2B1810]/85 border border-[#C49335] text-[#F6EBC5] rounded-full p-2 animate-pulse">
              <ArrowRight className="w-5 h-5" />
            </div>
          )}
          {cameraActive && !allDone && activePose === 'up' && (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 bg-[#2B1810]/85 border border-[#C49335] text-[#F6EBC5] rounded-full p-2 animate-pulse">
              <ArrowUp className="w-5 h-5" />
            </div>
          )}
          {cameraActive && !allDone && activePose === 'down' && (
            <div className="absolute bottom-12 left-1/2 -translate-x-1/2 bg-[#2B1810]/85 border border-[#C49335] text-[#F6EBC5] rounded-full p-2 animate-pulse">
              <ArrowDown className="w-5 h-5" />
            </div>
          )}
          {cameraActive && !allDone && activePose === 'center' && (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 bg-[#2B1810]/85 border border-[#C49335]/80 text-[#F6EBC5] rounded-full px-3 py-1 text-[11px] font-medium inline-flex items-center gap-1.5">
              <ScanFace className="w-3.5 h-3.5" />
              Calibrating
            </div>
          )}
        </div>

        {(cameraActive || modelLoading) && (
          <div className="pointer-events-none absolute z-20 bottom-3 inset-x-4 flex justify-center">
            <span className="bg-[#2B1810]/90 text-[#FAF7F2] text-xs font-medium px-3.5 py-1.5 rounded-full text-center">
              {modelLoading
                ? 'Loading Face ID model…'
                : busy
                ? 'Checking your identity…'
                : liveHint}
            </span>
          </div>
        )}
        </div>

        {/* Live sculpted matte sky-blue 3D face twin mirroring head turn, wink, blink & smile */}
        <Live3DFaceTwin
          telemetryRef={telemetryRef}
          active={cameraActive}
          faceDetected={faceDetected}
          scanComplete={allDone}
          activePose={activePose}
        />
      </div>

      {/* Compact 5-step Face ID checklist */}
      <div className="grid grid-cols-5 gap-1.5 text-center">
        {POSE_SEQUENCE.map((pose) => {
          const isDone = doneSet.has(pose);
          const isCurrent = cameraActive && activePose === pose && !allDone;
          return (
            <div
              key={pose}
              className={`rounded-lg py-1.5 px-1 text-[11px] font-medium border transition-colors ${
                isDone
                  ? 'bg-[#E9F7EF] border-[#5BD68F] text-[#166534]'
                  : isCurrent
                  ? 'bg-[#F6EBC5] border-[#C49335] text-[#2B1810]'
                  : 'bg-[#FAF7F2] border-[#E7DDD2] text-[#7A6357]'
              }`}
            >
              <span className="inline-flex items-center gap-0.5 justify-center">
                {isDone && <CheckCircle2 className="w-3 h-3 shrink-0" />}
                {POSE_META[pose].shortLabel}
              </span>
            </div>
          );
        })}
      </div>

      <p className="text-sm text-[#2B1810]">
        <strong className="font-semibold">Live 3D check:</strong> look straight, then turn slightly
        left, right, up, and down. Try winking, blinking, or smiling to watch your 3D face mirror
        you in real time.
      </p>

      {errorMsg && (
        <p className="text-sm text-[#7F1D1D] flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </p>
      )}
      {successMsg && (
        <p className="text-sm text-[#166534] flex items-center gap-2 font-medium">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </p>
      )}

      <div className="space-y-3">
        {!cameraActive ? (
          <button
            type="button"
            disabled={busy || modelLoading}
            onClick={() => void startCamera()}
            className="blc-btn-primary w-full py-3 text-sm"
          >
            {modelLoading
              ? 'Loading Face ID model…'
              : busy
              ? 'Checking…'
              : faceEnrolled
              ? 'Start face scan'
              : 'Start camera & register face'}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (errorMsg) {
                resetScanProgress();
              } else {
                stopCamera();
              }
            }}
            className="blc-btn-primary w-full py-3 text-sm"
          >
            {busy ? 'Verifying…' : errorMsg ? 'Try scan again' : 'Stop camera'}
          </button>
        )}

        {faceEnrolled ? (
          <p className="text-xs text-[#5C463B] bg-[#FAF7F2] border border-[#E7DDD2] rounded-xl px-3.5 py-2.5 flex items-start gap-2">
            <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#9A422D]" />
            <span>
              Face ID is locked to your enrolled profile. No other face can vote on this account.
              Contact an administrator if you need a reset.
            </span>
          </p>
        ) : (
          <p className="text-xs text-[#5C463B] bg-[#FAF7F2] border border-[#E7DDD2] rounded-xl px-3.5 py-2.5">
            One-time enrollment: your 5-angle Face ID will be locked to this student profile and
            cannot be reused on another account.
          </p>
        )}

        {cameraDenied && !faceEnrolled && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full py-2.5 text-xs font-medium text-[#9A422D] underline inline-flex items-center justify-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload a clear front-facing photo instead
          </button>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="user"
        onChange={handlePhotoUpload}
        className="hidden"
      />

      <p className="text-sm text-[#5C463B]">
        After a match, you continue to the email code.
      </p>
    </div>
  );
}
