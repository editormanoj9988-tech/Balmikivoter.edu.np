import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Info,
  ShieldCheck,
  Users,
  User,
  Star,
  Vote,
  Send,
  Sparkles,
  BarChart3,
} from 'lucide-react';
import type {
  ElectionConfig,
  EligibleRace,
  PublicResultsSnapshot,
  SafeVoter,
  VoterSession,
  VoteReceipt,
} from '../types';
import { FaceScanner } from './FaceScanner';
import { PWAInstallButton } from './PWAInstallButton';
import { LiveResultsPanel } from './LiveResultsPanel';

interface VoterPortalProps {
  session: VoterSession;
  publicUpdateSignal?: string;
  onLogout: () => void;
  onVoteCast: () => Promise<void>;
}

type VoterStep = 'home' | 'profile' | 'face' | 'otp' | 'candidates' | 'confirm' | 'success';

export function VoterPortal({
  session,
  publicUpdateSignal,
  onLogout,
  onVoteCast,
}: VoterPortalProps) {
  const [step, setStep] = useState<VoterStep>('home');
  const [voter, setVoter] = useState<SafeVoter>(session.voter);
  const [election, setElection] = useState<ElectionConfig | null>(null);
  const [races, setRaces] = useState<EligibleRace[]>([]);
  const [activeRaceKey, setActiveRaceKey] = useState<string>('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>('');

  // Multi-factor proof tokens kept strictly in memory
  const [faceProofToken, setFaceProofToken] = useState('');
  const [otpProofToken, setOtpProofToken] = useState('');

  // OTP state
  const [otpChallengeId, setOtpChallengeId] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [otpDeliveryMode, setOtpDeliveryMode] = useState<'smtp' | 'gmail_api' | 'preview' | ''>('');
  const [otpPreviewCode, setOtpPreviewCode] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpExpiresSec, setOtpExpiresSec] = useState(120);
  const [otpResendSec, setOtpResendSec] = useState(30);
  const otpExpiresAtRef = useRef<number>(0);
  const otpResendAtRef = useRef<number>(0);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState('');

  const [castBusy, setCastBusy] = useState(false);
  const [castError, setCastError] = useState('');
  const [receipt, setReceipt] = useState<VoteReceipt | null>(null);

  // Live poll results & AI results assistant inside voter profile
  const [liveResults, setLiveResults] = useState<PublicResultsSnapshot | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiHistory, setAiHistory] = useState<
    Array<{ q: string; a: string; isError?: boolean }>
  >([]);

  const loadRaces = useCallback(async () => {
    const resp = await fetch('/api/voter/races', {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (!resp.ok) return;
    const data = await resp.json();
    setElection(data.election);
    setVoter(data.voter);
    setRaces(data.races || []);
  }, [session.token]);

  const loadLiveResults = useCallback(async () => {
    setResultsLoading(true);
    try {
      const resp = await fetch('/api/voter/results', {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!resp.ok) return;
      setLiveResults((await resp.json()) as PublicResultsSnapshot);
    } catch {
      // Transient retry on next refresh/SSE tick
    } finally {
      setResultsLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    void loadRaces();
  }, [loadRaces]);

  useEffect(() => {
    if (step === 'profile') {
      void loadLiveResults();
    }
  }, [step, publicUpdateSignal, loadLiveResults]);

  const askVoterAi = async (rawQuestion: string) => {
    const q = rawQuestion.trim();
    if (!q || aiBusy) return;
    setAiBusy(true);
    setAiQuestion('');
    try {
      const resp = await fetch('/api/voter/results-assistant', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ question: q }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setAiHistory((prev) => [
          ...prev,
          { q, a: data.error || 'Could not reach the results assistant.', isError: true },
        ]);
        return;
      }
      setAiHistory((prev) => [...prev, { q, a: data.answer }]);
    } catch {
      setAiHistory((prev) => [
        ...prev,
        { q, a: 'Network error contacting the results assistant.', isError: true },
      ]);
    } finally {
      setAiBusy(false);
    }
  };

  // Real-time countdown anchored to wall clock so switching to Gmail never drifts
  useEffect(() => {
    if (step !== 'otp' || !otpChallengeId) return;
    const syncTimer = () => {
      const now = Date.now();
      const expRem = Math.max(0, Math.ceil((otpExpiresAtRef.current - now) / 1000));
      const resRem = Math.max(0, Math.ceil((otpResendAtRef.current - now) / 1000));
      setOtpExpiresSec(expRem);
      setOtpResendSec(expRem === 0 ? 0 : resRem);
    };
    syncTimer();
    const timer = window.setInterval(syncTimer, 500);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncTimer();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [step, otpChallengeId]);

  const sendOtp = useCallback(async () => {
    setOtpBusy(true);
    setOtpError('');
    try {
      const resp = await fetch('/api/otp/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
      });
      const data = await resp.json();
      if (!resp.ok) {
        setOtpError(data.error || 'Could not send OTP.');
        return;
      }
      const ttlSeconds = Number(data.expiresInSeconds) > 0 ? Number(data.expiresInSeconds) : 120;
      const now = Date.now();
      otpExpiresAtRef.current = now + ttlSeconds * 1000;
      otpResendAtRef.current = now + Math.min(30, ttlSeconds) * 1000;
      setOtpChallengeId(data.challengeId);
      setMaskedEmail(data.maskedEmail || voter.email);
      setOtpDeliveryMode(
        data.deliveryMode === 'smtp'
          ? 'smtp'
          : data.deliveryMode === 'gmail_api'
          ? 'gmail_api'
          : 'preview'
      );
      setOtpPreviewCode(data.previewCode || '');
      setOtpExpiresSec(ttlSeconds);
      setOtpResendSec(Math.min(30, ttlSeconds));
      setOtpInput('');
    } catch {
      setOtpError('Network error while sending OTP.');
    } finally {
      setOtpBusy(false);
    }
  }, [session.token, voter.email]);

  const activeRace = races.find((r) => r.raceKey === activeRaceKey) || null;
  const selectedCandidate =
    activeRace?.candidates.find((c) => c.id === selectedCandidateId) || null;

  const openRace = (race: EligibleRace) => {
    setActiveRaceKey(race.raceKey);
    setSelectedCandidateId('');
    setCastError('');
    // Show candidates with PP, name, party & slogan FIRST before verification
    setStep('candidates');
  };

  const proceedFromCandidateSelection = () => {
    if (!selectedCandidateId) return;
    setCastError('');
    if (!faceProofToken) {
      setStep('face');
    } else if (!otpProofToken) {
      setStep('otp');
      void sendOtp();
    } else {
      setStep('confirm');
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpChallengeId) return;
    setOtpBusy(true);
    setOtpError('');
    try {
      const resp = await fetch('/api/otp/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ challengeId: otpChallengeId, code: otpInput.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setOtpError(data.error || 'Incorrect verification code.');
        return;
      }
      setOtpProofToken(data.otpProofToken);
      setOtpPreviewCode('');
      setStep(selectedCandidateId ? 'confirm' : 'candidates');
    } catch {
      setOtpError('Network error while verifying code.');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleCastVote = async () => {
    if (!activeRace || !selectedCandidate) return;
    setCastBusy(true);
    setCastError('');
    try {
      const resp = await fetch('/api/voter/vote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          raceKey: activeRace.raceKey,
          candidateId: selectedCandidate.id,
          faceProofToken,
          otpProofToken,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setCastError(data.error || 'Could not record vote.');
        return;
      }
      setVoter(data.voter);
      setReceipt(data.receipt);
      setStep('success');
      await loadRaces();
      await onVoteCast();
    } catch {
      setCastError('Network error while submitting ballot.');
    } finally {
      setCastBusy(false);
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] flex flex-col">
      {/* Exact white top bar from PDF Pages 8–13 */}
      <header className="bg-white border-b border-[#EFE7DF]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setStep('home')}
            className="flex items-center gap-3 text-left"
          >
            <img
              src="/src/assets/images/blc_logo.png"
              alt="Balmiki Lincoln College logo"
              className="w-10 h-10 object-contain"
            />
            <span className="font-bold text-base text-[#2B1810] whitespace-nowrap">
              Balmiki Lincoln College
            </span>
          </button>

          <div className="flex items-center gap-2 sm:gap-4">
            <nav className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => setStep('home')}
                className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
                  step !== 'profile'
                    ? 'bg-[#3A1F14] text-white'
                    : 'text-[#4D3B32] hover:bg-[#FAF7F2]'
                }`}
              >
                Vote
              </button>
              <button
                type="button"
                onClick={() => setStep('profile')}
                className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
                  step === 'profile'
                    ? 'bg-[#3A1F14] text-white'
                    : 'text-[#4D3B32] hover:bg-[#FAF7F2]'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Profile &amp; Results</span>
                <span className="sm:hidden">Profile</span>
              </button>
            </nav>
            <div className="hidden md:block">
              <PWAInstallButton />
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="text-sm font-medium text-[#9A422D] hover:underline whitespace-nowrap"
            >
              Logout
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-6 py-10">
        {/* PAGE 8: Welcome, Student Home */}
        {step === 'home' && (
          <div className="space-y-7">
            <div>
              <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">
                Welcome, {voter.fullName}
              </h1>
              <p className="text-sm text-[#4D3B32] mt-2">
                Student ID {voter.studentId}. {voter.faculty}, semester {voter.semester}. CR and faculty representative election,{' '}
                {election?.status === 'open' ? 'open now.' : 'currently closed.'}
              </p>
            </div>

            <div className="grid md:grid-cols-3 gap-6">
              {races.map((race) => (
                <div key={race.raceKey} className="blc-card p-6 flex flex-col gap-4">
                  <h2 className="text-xl font-bold text-[#2B1810]">{race.title}</h2>
                  <div>
                    <span className="blc-pill">
                      {race.voted ? 'Voted' : 'Not voted'}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={race.voted || race.status !== 'open'}
                    onClick={() => openRace(race)}
                    className="blc-btn-primary w-full py-3 text-sm mt-auto"
                  >
                    {race.voted ? 'Vote recorded' : 'View candidates'}
                  </button>
                </div>
              ))}
            </div>

            <div className="blc-card p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <h2 className="text-base font-bold text-[#2B1810]">
                  Live poll results &amp; AI assistant
                </h2>
                <p className="text-xs text-[#5C463B]">
                  View live vote counts and ask the AI assistant inside your voter profile.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep('profile')}
                className="blc-btn-outline px-5 py-2.5 text-sm inline-flex items-center gap-2"
              >
                <BarChart3 className="w-4 h-4 text-[#9A422D]" />
                Open Profile &amp; Results
              </button>
            </div>
          </div>
        )}

        {/* Voter Profile: Details, Live Poll Results & AI Results Assistant */}
        {step === 'profile' && (
          <div className="space-y-7">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h1 className="text-3xl sm:text-4xl font-bold text-[#2B1810] tracking-tight">
                  Voter profile
                </h1>
                <p className="text-sm text-[#4D3B32] mt-1">
                  Your account summary, live poll results, and AI results assistant.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep('home')}
                className="blc-btn-outline px-4 py-2 text-sm inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to voting
              </button>
            </div>

            {/* Profile Summary Card */}
            <section className="blc-card p-6 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <p className="text-xs text-[#6B5A50]">Full name</p>
                <p className="text-sm font-bold text-[#2B1810] mt-1">{voter.fullName}</p>
              </div>
              <div>
                <p className="text-xs text-[#6B5A50]">Student ID</p>
                <p className="text-sm font-mono font-semibold text-[#2B1810] mt-1">
                  {voter.studentId}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#6B5A50]">Faculty &amp; semester</p>
                <p className="text-sm font-semibold text-[#2B1810] mt-1">
                  {voter.faculty}, semester {voter.semester}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#6B5A50]">Voting status</p>
                <p className="text-sm font-semibold text-[#2C6E49] mt-1 tabular-nums">
                  {races.filter((r) => r.voted).length} / {races.length} positions voted
                </p>
              </div>
            </section>

            {/* Live Poll Results */}
            <LiveResultsPanel
              results={liveResults}
              loading={resultsLoading}
              onRefresh={() => void loadLiveResults()}
              defaultFaculty={voter.faculty}
            />

            {/* AI Results Assistant */}
            <section className="blc-card p-6 sm:p-7 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-[#2B1810] flex items-center gap-2">
                    <Sparkles className="w-5 h-5 text-[#9A422D]" />
                    AI results assistant
                  </h2>
                  <p className="text-xs text-[#5C463B] mt-0.5">
                    Ask about leading candidates, vote counts, or turnout. No personal data or credentials are ever shared.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {[
                  'Who is leading overall?',
                  `What are the latest ${voter.faculty} results?`,
                  'What is the current turnout?',
                ].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void askVoterAi(prompt)}
                    className="text-xs font-medium px-3 py-1.5 rounded-full bg-[#FAF7F2] border border-[#E7DDD2] text-[#4D3B32] hover:border-[#9A422D] hover:text-[#9A422D] transition-colors disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>

              {aiHistory.length > 0 && (
                <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                  {aiHistory.map((item, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DF] p-4 space-y-2"
                    >
                      <p className="text-xs font-semibold text-[#6B5A50]">Q: {item.q}</p>
                      <p
                        className={`text-sm leading-relaxed ${
                          item.isError ? 'text-[#7F1D1D]' : 'text-[#2B1810]'
                        }`}
                      >
                        {item.a}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void askVoterAi(aiQuestion);
                }}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  type="text"
                  value={aiQuestion}
                  onChange={(e) => setAiQuestion(e.target.value)}
                  maxLength={400}
                  placeholder="Ask a question about live poll results…"
                  className="blc-input flex-1"
                />
                <button
                  type="submit"
                  disabled={aiBusy || !aiQuestion.trim()}
                  className="blc-btn-primary px-5 py-2.5 text-sm inline-flex items-center justify-center gap-2 shrink-0 disabled:opacity-50"
                >
                  <Send className="w-4 h-4" />
                  {aiBusy ? 'Asking…' : 'Ask AI'}
                </button>
              </form>
            </section>
          </div>
        )}

        {/* PAGE 9: Face Verification */}
        {step === 'face' && (
          <FaceScanner
            voterToken={session.token}
            faceEnrolled={voter.faceEnrolled}
            onBack={() => setStep(activeRace ? 'candidates' : 'home')}
            onSuccess={({ faceProofToken: token, enrolledNow }) => {
              setFaceProofToken(token);
              if (enrolledNow) {
                setVoter((prev) => ({ ...prev, faceEnrolled: true, status: 'verified' }));
              }
              if (!otpProofToken) {
                setStep('otp');
                void sendOtp();
              } else {
                setStep(selectedCandidateId ? 'confirm' : 'candidates');
              }
            }}
          />
        )}

        {/* PAGE 10: Check your email */}
        {step === 'otp' && (
          <div className="max-w-lg mx-auto blc-card p-7 sm:p-9 space-y-5">
            <button
              type="button"
              onClick={() => setStep(activeRace ? 'candidates' : 'home')}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#9A422D] hover:text-[#2B1810]"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to candidates
            </button>
            <div className="space-y-2">
              <span className="blc-pill">Step 2 of 2, required</span>
              <p className="text-sm font-medium text-[#2B1810]">✓ Face verified</p>
              <h2 className="text-3xl font-bold text-[#2B1810] tracking-tight">
                Check your email
              </h2>
              <p className="text-sm text-[#4D3B32]">
                Enter the 6-digit code sent to {maskedEmail || voter.email}.
              </p>
            </div>

            {otpBusy && !otpChallengeId && !otpError && (
              <div className="rounded-xl bg-[#FAF7F2] border border-[#E7DDD2] px-4 py-3 text-sm text-[#4D3B32]">
                Sending a 6-digit verification code to your registered email…
              </div>
            )}

            {(otpDeliveryMode === 'smtp' || otpDeliveryMode === 'gmail_api') &&
              otpChallengeId &&
              !otpError && (
                <div className="rounded-xl bg-[#E9F7EF] border border-[#5BD68F] px-4 py-3 text-sm text-[#166534]">
                  ✓ A 6-digit verification code was sent to{' '}
                  <strong>{maskedEmail || voter.email}</strong>. It expires in{' '}
                  <strong>2 minutes</strong> — check your Inbox (and Spam/Junk folder).
                </div>
              )}

            {otpPreviewCode && !otpError && (
              <div className="rounded-xl bg-[#F6EBC5] border border-[#E7D39C] px-4 py-3 text-sm text-[#4A3410] space-y-1">
                <p className="text-xs leading-relaxed">
                  Email sending is currently in preview mode until Gmail SMTP settings are added in{' '}
                  <strong>.env</strong> (or <strong>Settings → Secrets</strong>). Temporary 2-minute
                  code:{' '}
                  <strong className="font-mono tracking-widest select-all text-sm">
                    {otpPreviewCode}
                  </strong>
                </p>
              </div>
            )}

            <form onSubmit={(e) => void handleVerifyOtp(e)} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                  One-time password
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="blc-input font-mono tracking-[0.2em]"
                />
              </div>

              {otpChallengeId && otpExpiresSec > 0 && (
                <p
                  className={`text-sm tabular-nums ${
                    otpExpiresSec <= 30 ? 'text-[#9A422D] font-medium' : 'text-[#4D3B32]'
                  }`}
                >
                  Expires in <strong>{formatTimer(otpExpiresSec)}</strong>.{' '}
                  {otpResendSec > 0
                    ? `Resend available in ${formatTimer(otpResendSec)}.`
                    : 'You can resend a new code now.'}
                </p>
              )}

              {otpChallengeId && otpExpiresSec === 0 && (
                <p className="text-sm text-[#7F1D1D] flex items-start gap-2 font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>This 2-minute OTP has expired. Click Resend OTP to get a fresh code.</span>
                </p>
              )}

              {otpError && (
                <p className="text-sm text-[#7F1D1D] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{otpError}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={otpBusy || !otpChallengeId || otpExpiresSec === 0 || otpInput.length !== 6}
                className="blc-btn-primary w-full py-3 text-sm"
              >
                {otpBusy && otpChallengeId ? 'Verifying…' : 'Verify OTP and proceed to voting'}
              </button>
              <button
                type="button"
                disabled={otpBusy || (Boolean(otpChallengeId) && otpExpiresSec > 0 && otpResendSec > 0)}
                onClick={() => void sendOtp()}
                className="blc-btn-outline w-full py-3 text-sm"
              >
                {otpBusy && !otpChallengeId
                  ? 'Sending OTP…'
                  : !otpChallengeId
                  ? 'Send OTP code to email'
                  : 'Resend OTP'}
              </button>
            </form>
          </div>
        )}

        {/* PAGE 11: Choose Your Candidate (Screenshot #1 layout in BLC warm palette) */}
        {step === 'candidates' && activeRace && (
          <div className="max-w-5xl mx-auto space-y-6">
            {/* Instruction bar */}
            <div className="rounded-xl bg-[#F6EBC5]/70 border border-[#E7D39C] px-4 py-2.5 flex items-center gap-2.5 text-sm text-[#3A1F14]">
              <Info className="w-4 h-4 shrink-0 text-[#9A422D]" />
              <span>
                Please select one candidate and click on <strong>“Cast Vote”</strong> to continue
                to verification and submit your vote.
              </span>
            </div>

            {/* Header with Back button */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#3A1F14] text-[#F6EBC5] flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-2xl sm:text-3xl font-bold text-[#2B1810] tracking-tight">
                    Choose Your Candidate
                  </h1>
                  <p className="text-sm text-[#5C463B]">{activeRace.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStep('home')}
                className="blc-btn-outline px-4 py-2 text-sm inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
            </div>

            {activeRace.candidates.length === 0 ? (
              <div className="blc-card p-10 text-center space-y-4">
                <p className="text-base font-semibold text-[#2B1810]">
                  No candidates registered for {activeRace.title} yet.
                </p>
                <p className="text-sm text-[#5C463B]">
                  Ask the Election Administrator to add candidates (with PP photo) under Manage candidates.
                </p>
                <button
                  type="button"
                  onClick={() => setStep('home')}
                  className="blc-btn-outline px-6 py-2.5 text-sm inline-flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back to positions
                </button>
              </div>
            ) : (
              <>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {activeRace.candidates.map((cand, idx) => {
                    const selected = selectedCandidateId === cand.id;
                    const partyColors = [
                      'bg-[#3A1F14] text-white',
                      'bg-[#9A422D] text-white',
                      'bg-[#2C6E49] text-white',
                      'bg-[#8A5A10] text-white',
                    ];
                    const partyBadgeClass = partyColors[idx % partyColors.length];

                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => setSelectedCandidateId(cand.id)}
                        className={`group relative text-center rounded-2xl bg-white p-4 flex flex-col items-center gap-3.5 transition-all cursor-pointer border-2 ${
                          selected
                            ? 'border-[#9A422D] shadow-md ring-2 ring-[#9A422D]/20'
                            : 'border-[#E7DDD2] hover:border-[#C49335] shadow-sm'
                        }`}
                      >
                        {/* Top-right selection ring / checkmark */}
                        <span
                          className={`absolute top-6 right-6 z-10 w-7 h-7 rounded-full flex items-center justify-center transition-colors border-2 ${
                            selected
                              ? 'bg-[#9A422D] border-[#9A422D] text-white shadow'
                              : 'bg-white/90 border-[#C9BCB0] text-transparent group-hover:border-[#9A422D]'
                          }`}
                        >
                          <Check className="w-4 h-4" strokeWidth={3} />
                        </span>

                        {/* Candidate PP / Portrait Photograph */}
                        <div className="w-full aspect-[4/3] rounded-xl bg-[#EFE7DF] overflow-hidden flex items-center justify-center">
                          {cand.photoUrl ? (
                            <img
                              src={cand.photoUrl}
                              alt={cand.name}
                              className="w-full h-full object-cover object-top"
                            />
                          ) : (
                            <div className="flex flex-col items-center justify-center gap-1.5 text-[#8A756A]">
                              <User className="w-12 h-12 opacity-60" />
                              <span className="text-xs font-medium">No photo uploaded</span>
                            </div>
                          )}
                        </div>

                        {/* Candidate name & position */}
                        <div className="space-y-1 px-1">
                          <h2 className="text-lg font-bold text-[#2B1810] leading-snug">
                            {cand.name}
                          </h2>
                          <p className="text-xs text-[#5C463B]">{cand.badge}</p>
                        </div>

                        {/* Party / Panel pill badge (if set by admin) */}
                        {cand.party && (
                          <span
                            className={`inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-semibold ${partyBadgeClass}`}
                          >
                            <Star className="w-3 h-3 fill-current" />
                            {cand.party}
                          </span>
                        )}

                        {/* Slogan / Details quote (if set by admin) */}
                        {cand.slogan && (
                          <p className="text-xs italic text-[#4D3B32] px-2 pb-1 leading-relaxed">
                            “{cand.slogan}”
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Centered Cast Vote CTA + Back button + security footer */}
                <div className="flex flex-col items-center gap-3 pt-3">
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setStep('home')}
                      className="blc-btn-outline px-6 py-3 text-sm inline-flex items-center gap-1.5"
                    >
                      <ArrowLeft className="w-4 h-4" />
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={!selectedCandidateId}
                      onClick={proceedFromCandidateSelection}
                      className="blc-btn-primary px-10 py-3 text-sm inline-flex items-center gap-2 disabled:opacity-50"
                    >
                      <Vote className="w-4 h-4" />
                      {faceProofToken && otpProofToken ? 'Cast Vote' : 'Verify & Cast Vote'}
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="rounded-xl bg-[#EFE7DF]/70 border border-[#DFD4C8] px-5 py-2 text-xs text-[#4D3B32] inline-flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#2C6E49]" />
                    <span>Your vote is secure and confidential.</span>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* PAGE 12: Confirm your vote */}
        {step === 'confirm' && activeRace && selectedCandidate && (
          <div className="max-w-lg mx-auto blc-card p-8 sm:p-10 space-y-5">
            <h2 className="text-3xl font-bold text-[#2B1810] tracking-tight">
              Confirm your vote
            </h2>
            <p className="text-sm text-[#4D3B32]">Position: {activeRace.title}</p>
            <p className="text-2xl font-bold text-[#2B1810]">{selectedCandidate.name}</p>
            <p className="text-sm text-[#4D3B32]">You cannot change this vote after submitting.</p>

            {castError && (
              <p className="text-sm text-[#7F1D1D] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{castError}</span>
              </p>
            )}

            <div className="space-y-3 pt-2">
              <button
                type="button"
                disabled={castBusy}
                onClick={() => void handleCastVote()}
                className="blc-btn-primary w-full py-3 text-sm"
              >
                {castBusy ? 'Sealing vote on blockchain…' : 'Cast vote'}
              </button>
              <button
                type="button"
                disabled={castBusy}
                onClick={() => setStep('candidates')}
                className="blc-btn-outline w-full py-3 text-sm"
              >
                Go back
              </button>
            </div>
          </div>
        )}

        {/* PAGE 13: Celebratory Animated Congratulations Screen */}
        {step === 'success' && (
          <div className="max-w-lg mx-auto blc-card blc-vote-card p-8 sm:p-12 text-center space-y-6 overflow-hidden">
            <div className="relative h-28 flex items-center justify-center">
              {/* Subtle expanding halo rings */}
              <span
                aria-hidden="true"
                className="blc-vote-ring absolute w-20 h-20 rounded-full border-4 border-[#5BD68F]"
              />
              <span
                aria-hidden="true"
                className="blc-vote-ring-delay absolute w-20 h-20 rounded-full border-2 border-[#C49335]"
              />

              {/* Festive confetti sparkles in Balmiki Lincoln College palette */}
              {[
                { tx: '-68px', ty: '-44px', color: '#C49335', shape: 'rounded-sm w-2.5 h-2.5' },
                { tx: '68px', ty: '-42px', color: '#9A422D', shape: 'rounded-full w-2.5 h-2.5' },
                { tx: '-54px', ty: '34px', color: '#2C6E49', shape: 'rounded-full w-2 h-2' },
                { tx: '58px', ty: '30px', color: '#C49335', shape: 'rounded-sm w-2 h-3' },
                { tx: '-22px', ty: '-62px', color: '#5BD68F', shape: 'rounded-full w-2 h-2' },
                { tx: '24px', ty: '-60px', color: '#3A1F14', shape: 'rounded-sm w-2 h-2' },
                { tx: '-76px', ty: '-4px', color: '#9A422D', shape: 'rounded-full w-2 h-2' },
                { tx: '76px', ty: '-6px', color: '#5BD68F', shape: 'rounded-sm w-2.5 h-2' },
                { tx: '0px', ty: '-68px', color: '#C49335', shape: 'rounded-full w-2.5 h-2.5' },
                { tx: '-34px', ty: '48px', color: '#9A422D', shape: 'rounded-sm w-2 h-2' },
                { tx: '34px', ty: '46px', color: '#2C6E49', shape: 'rounded-full w-2 h-2' },
              ].map((dot, idx) => (
                <span
                  key={idx}
                  aria-hidden="true"
                  className={`blc-vote-confetti absolute left-1/2 top-1/2 ${dot.shape}`}
                  style={
                    {
                      backgroundColor: dot.color,
                      '--tx': dot.tx,
                      '--ty': dot.ty,
                    } as React.CSSProperties
                  }
                />
              ))}

              {/* Main animated emerald checkmark seal */}
              <div className="blc-vote-check relative z-10 w-20 h-20 rounded-full bg-[#2C6E49] text-white shadow-lg ring-4 ring-[#E9F7EF] flex items-center justify-center">
                <Check className="w-10 h-10" strokeWidth={3} />
              </div>
            </div>

            <div className="space-y-2.5">
              <span className="blc-pill mx-auto">Vote recorded safely</span>
              <h2 className="text-3xl sm:text-4xl font-bold text-[#2B1810] tracking-tight">
                Congratulations!
              </h2>
              <p className="text-lg font-semibold text-[#2C6E49]">
                Thank you for voting
              </p>
              <p className="text-sm text-[#4D3B32] leading-relaxed max-w-sm mx-auto">
                Your{' '}
                {receipt?.positionType ? receipt.positionType.toLowerCase() : 'election'} vote for
                Balmiki Lincoln College has been counted securely. Your choice stays completely
                private.
              </p>
            </div>

            <div className="pt-2 space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedCandidateId('');
                  setActiveRaceKey('');
                  setStep('home');
                }}
                className="blc-btn-primary w-full py-3 text-sm"
              >
                Vote for next position
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="blc-btn-outline w-full py-2.5 text-sm"
              >
                Finish &amp; sign out
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
