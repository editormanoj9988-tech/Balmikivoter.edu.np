import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, Eye, EyeOff, Printer, X } from 'lucide-react';
import {
  FACULTIES,
  FACULTY_MAX_SEMESTER,
  POSITION_TYPES,
  type AdminOverviewData,
  type CandidateRecord,
  type ChainVerificationResult,
  type Faculty,
  type IssuedCredentialSlip,
  type PositionType,
  type SafeVoter,
} from '../types';
import { GoogleSignInButton } from './GoogleSignInButton';
import {
  clearCachedGmailToken,
  connectGmailAccount,
  disconnectGmailAccount,
  getCachedGmailToken,
  subscribeGmailAuth,
} from '../lib/gmailAuth';
import {
  getCloudDatabaseInfo,
  syncOverviewToFirestore,
} from '../lib/firestoreSync';

interface AdminPortalProps {
  adminToken: string;
  initialOverview: AdminOverviewData;
  publicUpdateSignal: string;
  onLogout: () => void;
  onCredentialsUpdated?: (token: string, overview: AdminOverviewData) => void;
  onServerVerify: () => Promise<ChainVerificationResult>;
}

type AdminSection =
  | 'dashboard'
  | 'voters'
  | 'candidates'
  | 'election'
  | 'stats'
  | 'results'
  | 'profile';

const SIDEBAR_ITEMS: Array<{ id: AdminSection; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'voters', label: 'Manage voters' },
  { id: 'candidates', label: 'Manage candidates' },
  { id: 'election', label: 'Election management' },
  { id: 'stats', label: 'Voting statistics' },
  { id: 'results', label: 'Election results' },
  { id: 'profile', label: 'Admin profile' },
];

function formatBadge(c: CandidateRecord): string {
  if (c.positionType === 'Class representative') {
    return `${c.faculty} semester ${c.semester ?? 1} CR`;
  }
  if (c.positionType === 'Faculty representative, boy') {
    return `${c.faculty} faculty rep, boy`;
  }
  return `${c.faculty} faculty rep, girl`;
}

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 480;
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas unavailable'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.onerror = () => reject(new Error('Invalid image file'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function AdminPortal({
  adminToken,
  initialOverview,
  publicUpdateSignal,
  onLogout,
  onCredentialsUpdated,
}: AdminPortalProps) {
  const [section, setSection] = useState<AdminSection>('dashboard');
  const [overview, setOverview] = useState<AdminOverviewData>(initialOverview);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Page 5: Manage voters form
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [vName, setVName] = useState('');
  const [vEmail, setVEmail] = useState('');
  const [vFaculty, setVFaculty] = useState<Faculty>('BIT');
  const [vSemester, setVSemester] = useState(1);
  const [vStudentId, setVStudentId] = useState('');
  const [vPassword, setVPassword] = useState('');
  const [issuedSlip, setIssuedSlip] = useState<IssuedCredentialSlip | null>(null);
  const [importedSlips, setImportedSlips] = useState<IssuedCredentialSlip[] | null>(null);
  const [editingVoter, setEditingVoter] = useState<SafeVoter | null>(null);

  // Page 6: Manage candidates form
  const [cName, setCName] = useState('');
  const [cFaculty, setCFaculty] = useState<Faculty>('BIT');
  const [cPosition, setCPosition] = useState<PositionType>('Class representative');
  const [cSemester, setCSemester] = useState(1);
  const [cPhotoUrl, setCPhotoUrl] = useState('');
  const [cParty, setCParty] = useState('');
  const [cSlogan, setCSlogan] = useState('');
  const [editingCand, setEditingCand] = useState<CandidateRecord | null>(null);

  // Page 7: Election management form
  const [elName, setElName] = useState(initialOverview.election.name);
  const [elStarts, setElStarts] = useState(initialOverview.election.startsAt);
  const [elEnds, setElEnds] = useState(initialOverview.election.endsAt);
  const [addPosOpen, setAddPosOpen] = useState(false);
  const [posTitle, setPosTitle] = useState('');
  const [posSeats, setPosSeats] = useState('One per class');
  const [posType, setPosType] = useState<PositionType>('Class representative');
  const [posFaculties, setPosFaculties] = useState<Faculty[]>(['BIT']);

  // Page 14: Election results filters
  const [resultsFaculty, setResultsFaculty] = useState<Faculty>('BIT');

  // Page 15: Voting statistics + AI assistant
  const [statsFaculty, setStatsFaculty] = useState<Faculty>('BIT');
  const [statsSemester, setStatsSemester] = useState(1);
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiHistory, setAiHistory] = useState<Array<{ q: string; a: string; isError?: boolean }>>([]);
  const [aiBusy, setAiBusy] = useState(false);

  // Admin profile ID & password change + SMTP test
  const [newAdminId, setNewAdminId] = useState(initialOverview.adminUsername);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [showCredPw, setShowCredPw] = useState(false);
  const [credBusy, setCredBusy] = useState(false);
  const [testOtpEmail, setTestOtpEmail] = useState('');
  const [testOtpBusy, setTestOtpBusy] = useState(false);
  const [gmailConnected, setGmailConnected] = useState(Boolean(getCachedGmailToken()));
  const [gmailEmail, setGmailEmail] = useState('');
  const [gmailBusy, setGmailBusy] = useState(false);
  const [confirmGmailSendTo, setConfirmGmailSendTo] = useState<string | null>(null);

  // Silent background Firestore cloud sync state
  const cloudDbInfo = useMemo(() => getCloudDatabaseInfo(), []);
  const lastSyncedVersionRef = useRef<string>('');

  useEffect(() => {
    return subscribeGmailAuth((state) => {
      setGmailConnected(state.connected);
      setGmailEmail(state.email || '');
    });
  }, []);

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    }),
    [adminToken]
  );

  const refreshOverview = useCallback(async () => {
    const resp = await fetch('/api/admin/overview', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as AdminOverviewData;
    setOverview(data);
    setElName(data.election.name);
    setElStarts(data.election.startsAt);
    setElEnds(data.election.endsAt);
  }, [adminToken]);

  // Real-time refresh whenever SSE broadcasts a new sealed ballot
  useEffect(() => {
    if (!publicUpdateSignal) return;
    void refreshOverview();
  }, [publicUpdateSignal, refreshOverview]);

  const showMsg = (kind: 'ok' | 'err', text: string) => setNotice({ kind, text });

  // KPI metrics
  const activeVoters = overview.voters.filter((v) => v.status !== 'deactivated');
  const registeredCount = activeVoters.length;
  const uniqueVotedCount = activeVoters.filter((v) => v.votedRaceKeys.length > 0).length;
  const totalBallotsCast = overview.blocks.filter((b) => b.index > 0).length;
  const remainingCount = Math.max(0, registeredCount - uniqueVotedCount);
  const turnoutPct =
    registeredCount > 0 ? Math.round((uniqueVotedCount / registeredCount) * 100) : 0;

  // Voter handlers
  const handleGenerateCredentials = async () => {
    const resp = await fetch('/api/admin/voters/next-id', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (!resp.ok) return;
    const data = await resp.json();
    setVStudentId(data.studentId);
    setVPassword(data.temporaryPassword);
  };

  const handleAddVoter = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const resp = await fetch('/api/admin/voters', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          fullName: vName,
          email: vEmail,
          faculty: vFaculty,
          semester: vSemester,
          studentId: vStudentId,
          password: vPassword,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showMsg('err', data.error || 'Could not add voter.');
        return;
      }
      setOverview(data.overview);
      setIssuedSlip(data.slip);
      setVName('');
      setVEmail('');
      setVStudentId('');
      setVPassword('');
      showMsg('ok', `Added voter ${data.slip.studentId}.`);
    } finally {
      setBusy(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    e.target.value = '';
    setBusy(true);
    try {
      const resp = await fetch('/api/admin/voters/import-csv', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ csv: text }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showMsg('err', data.error || 'CSV import failed.');
        return;
      }
      setOverview(data.overview);
      if (Array.isArray(data.slips) && data.slips.length > 0) {
        setImportedSlips(data.slips);
      }
      showMsg(
        'ok',
        `Imported ${data.importedCount} voter${data.importedCount === 1 ? '' : 's'}${
          data.skippedCount ? ` (${data.skippedCount} skipped)` : ''
        }.`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResetVoterPw = async (voter: SafeVoter) => {
    const resp = await fetch(`/api/admin/voters/${voter.id}/reset-password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await resp.json();
    if (!resp.ok) {
      showMsg('err', data.error || 'Reset failed.');
      return;
    }
    setOverview(data.overview);
    setIssuedSlip(data.slip);
  };

  const handleToggleVoterActive = async (voter: SafeVoter) => {
    const nextStatus =
      voter.status === 'deactivated'
        ? voter.faceEnrolled
          ? 'verified'
          : 'pending'
        : 'deactivated';
    const resp = await fetch(`/api/admin/voters/${voter.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: nextStatus }),
    });
    const data = await resp.json();
    if (resp.ok) setOverview(data);
  };

  const handleSaveVoterEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingVoter) return;
    const resp = await fetch(`/api/admin/voters/${editingVoter.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        fullName: editingVoter.fullName,
        email: editingVoter.email,
        faculty: editingVoter.faculty,
        semester: editingVoter.semester,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      showMsg('err', data.error || 'Could not update voter.');
      return;
    }
    setOverview(data);
    setEditingVoter(null);
    showMsg('ok', 'Voter updated.');
  };

  const handleDeleteVoter = async (id: string) => {
    const resp = await fetch(`/api/admin/voters/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await resp.json();
    if (resp.ok) {
      setOverview(data);
      setEditingVoter(null);
      showMsg('ok', 'Voter removed.');
    }
  };

  const handleResetVoterFace = async (voter: SafeVoter) => {
    const resp = await fetch(`/api/admin/voters/${voter.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ resetFace: true }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      showMsg('err', data.error || 'Could not reset Face ID.');
      return;
    }
    setOverview(data);
    setEditingVoter({ ...voter, faceEnrolled: false, status: voter.status === 'verified' ? 'pending' : voter.status });
    showMsg('ok', `Face ID reset for ${voter.studentId}. They can enroll again on next login.`);
  };

  // Candidate handlers
  const handleAddCandidate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const resp = await fetch('/api/admin/candidates', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: cName,
          faculty: cFaculty,
          positionType: cPosition,
          semester: cPosition === 'Class representative' ? cSemester : null,
          photoUrl: cPhotoUrl,
          party: cParty.trim(),
          slogan: cSlogan.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showMsg('err', data.error || 'Could not add candidate.');
        return;
      }
      setOverview(data);
      setCName('');
      setCPhotoUrl('');
      setCParty('');
      setCSlogan('');
      showMsg('ok', `Added candidate "${cName.trim()}".`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCandidateEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCand) return;
    const resp = await fetch(`/api/admin/candidates/${editingCand.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        name: editingCand.name,
        faculty: editingCand.faculty,
        positionType: editingCand.positionType,
        semester: editingCand.semester,
        photoUrl: editingCand.photoUrl,
        party: editingCand.party || '',
        slogan: editingCand.slogan || '',
      }),
    });
    const data = await resp.json();
    if (resp.ok) {
      setOverview(data);
      setEditingCand(null);
      showMsg('ok', 'Candidate updated.');
    }
  };

  const handleDeleteCandidate = async (id: string) => {
    const resp = await fetch(`/api/admin/candidates/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await resp.json();
    if (resp.ok) {
      setOverview(data);
      setEditingCand(null);
      showMsg('ok', 'Candidate removed.');
    }
  };

  // Election handlers
  const handleElectionAction = async (status?: 'open' | 'closed' | 'draft') => {
    const resp = await fetch('/api/admin/election', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        name: elName,
        startsAt: elStarts,
        endsAt: elEnds,
        ...(status ? { status } : {}),
      }),
    });
    const data = await resp.json();
    if (resp.ok) {
      setOverview(data);
      showMsg(
        'ok',
        status === 'open'
          ? 'Voting is now open.'
          : status === 'closed'
          ? 'Voting is now closed.'
          : 'Election details saved.'
      );
    }
  };

  const handleAddPosition = async (e: React.FormEvent) => {
    e.preventDefault();
    const resp = await fetch('/api/admin/positions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: posTitle,
        seats: posSeats,
        positionType: posType,
        faculties: posFaculties,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      showMsg('err', data.error || 'Could not add position.');
      return;
    }
    setOverview(data);
    setPosTitle('');
    setAddPosOpen(false);
    showMsg('ok', 'Position added.');
  };

  const handleLoadSampleCandidates = async () => {
    const resp = await fetch('/api/admin/sample/load', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await resp.json();
    if (resp.ok) {
      setOverview(data);
      showMsg('ok', 'Loaded sample BIT, BBA, and BHM candidates.');
    }
  };

  // Results CSV export
  const exportResultsCsv = () => {
    const rows: string[][] = [['Candidate', 'Faculty', 'Position', 'Semester', 'Votes']];
    for (const c of overview.candidates) {
      rows.push([
        c.name,
        c.faculty,
        c.positionType,
        c.semester === null ? '' : String(c.semester),
        String(c.votes),
      ]);
    }
    const csv = rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `blc-election-results-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // AI results assistant (Page 15)
  const handleAskAi = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = aiQuestion.trim();
    if (!q) return;
    setAiBusy(true);
    setAiQuestion('');
    try {
      const resp = await fetch('/api/admin/results-assistant', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ question: q }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setAiHistory((prev) => [
          ...prev,
          { q, a: data.error || 'Assistant is currently unavailable.', isError: true },
        ]);
      } else {
        setAiHistory((prev) => [...prev, { q, a: data.answer }]);
      }
    } catch {
      setAiHistory((prev) => [
        ...prev,
        { q, a: 'Network error contacting results assistant.', isError: true },
      ]);
    } finally {
      setAiBusy(false);
    }
  };

  const handleChangeAdminCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPw && newPw !== confirmPw) {
      showMsg('err', 'New password and confirm password do not match.');
      return;
    }
    setCredBusy(true);
    try {
      const resp = await fetch('/api/admin/auth/change-credentials', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: curPw,
          newUsername: newAdminId.trim(),
          newPassword: newPw,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showMsg('err', data.error || 'Could not update admin ID or password.');
        return;
      }
      if (data.overview) {
        setOverview(data.overview);
        setNewAdminId(data.overview.adminUsername);
      }
      if (data.token && data.overview && onCredentialsUpdated) {
        onCredentialsUpdated(data.token, data.overview);
      }
      setCurPw('');
      setNewPw('');
      setConfirmPw('');
      setShowCredPw(false);
      showMsg('ok', `Admin login updated (ID: ${data.username || newAdminId.trim()}).`);
    } catch {
      showMsg('err', 'Network error while updating login details.');
    } finally {
      setCredBusy(false);
    }
  };

  const handleConnectGmail = async () => {
    setGmailBusy(true);
    try {
      const { email } = await connectGmailAccount();
      setGmailConnected(true);
      setGmailEmail(email);
      if (!testOtpEmail) setTestOtpEmail(email);
      showMsg('ok', `Google connected (${email}). Real OTP emails and Firestore cloud sync are ready.`);
    } catch {
      showMsg('err', 'Google sign-in was cancelled or blocked. Allow pop-ups and try again.');
    } finally {
      setGmailBusy(false);
    }
  };

  // Silent debounced background sync to Firestore whenever overview updates while Google admin is connected
  useEffect(() => {
    if (!cloudDbInfo.configured || !gmailConnected) return;
    if (!overview.updatedAt || lastSyncedVersionRef.current === overview.updatedAt) return;
    const timer = window.setTimeout(() => {
      void syncOverviewToFirestore(overview)
        .then(() => {
          lastSyncedVersionRef.current = overview.updatedAt;
        })
        .catch(() => {
          // Silent background sync retry on next overview update
        });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [cloudDbInfo.configured, gmailConnected, overview]);

  const handleSendTestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = testOtpEmail.trim();
    if (!target) return;
    // If Gmail OAuth is connected (and SMTP is not overriding), ask explicit confirmation first
    if (!overview.smtpConfigured && gmailConnected) {
      setConfirmGmailSendTo(target);
      return;
    }
    setTestOtpBusy(true);
    try {
      const resp = await fetch('/api/admin/smtp/test', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ toEmail: target }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showMsg('err', data.error || 'Could not send test OTP email.');
        return;
      }
      showMsg('ok', data.message || 'Test OTP email sent.');
    } catch {
      showMsg('err', 'Network error while testing email OTP.');
    } finally {
      setTestOtpBusy(false);
    }
  };

  const handleConfirmGmailTestSend = async () => {
    const target = confirmGmailSendTo;
    if (!target) return;
    setConfirmGmailSendTo(null);
    const gmailToken = getCachedGmailToken();
    if (!gmailToken) {
      showMsg('err', 'Please reconnect your Gmail account first.');
      return;
    }
    setTestOtpBusy(true);
    try {
      const resp = await fetch('/api/admin/gmail/test', {
        method: 'POST',
        headers: {
          ...authHeaders,
          'X-Gmail-Access-Token': gmailToken,
        },
        body: JSON.stringify({ toEmail: target }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        if (data.gmailAuthExpired) {
          clearCachedGmailToken();
        }
        showMsg('err', data.error || 'Could not send test OTP via Gmail.');
        return;
      }
      showMsg('ok', data.message || `Test OTP sent via Gmail to ${target}.`);
    } catch {
      showMsg('err', 'Network error while sending test OTP via Gmail.');
    } finally {
      setTestOtpBusy(false);
    }
  };

  const barColors = ['#3A1F14', '#9A422D', '#C49335'];

  // Results grouped by faculty (Page 14)
  const resultsCandidatesByPos = useMemo(() => {
    const facs = overview.candidates.filter((c) => c.faculty === resultsFaculty);
    return POSITION_TYPES.map((posType) => {
      const items = facs
        .filter((c) => c.positionType === posType)
        .sort((a, b) => b.votes - a.votes);
      return { posType, items };
    }).filter((g) => g.items.length > 0);
  }, [overview.candidates, resultsFaculty]);

  // Live statistics races (Page 15)
  const statsRaces = useMemo(() => {
    return POSITION_TYPES.map((posType) => {
      const items = overview.candidates
        .filter(
          (c) =>
            c.faculty === statsFaculty &&
            c.positionType === posType &&
            (posType !== 'Class representative' || c.semester === statsSemester)
        )
        .sort((a, b) => b.votes - a.votes);
      const maxVotes = Math.max(1, ...items.map((i) => i.votes));
      return {
        label:
          posType === 'Class representative'
            ? 'Class representative'
            : posType === 'Faculty representative, boy'
            ? 'Faculty rep, boy'
            : 'Faculty rep, girl',
        items,
        maxVotes,
      };
    });
  }, [overview.candidates, statsFaculty, statsSemester]);

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#FAF7F2]">
      {/* Exact dark espresso left sidebar from PDF Pages 4–7, 14–15 */}
      <aside className="lg:w-72 shrink-0 bg-[#3A1F14] text-white flex flex-col no-print">
        <div className="px-6 pt-6 pb-4">
          <p className="text-base font-medium text-white">Balmiki Lincoln College</p>
        </div>

        <nav className="flex-1 px-4 pb-4 flex lg:flex-col gap-1 overflow-x-auto">
          {SIDEBAR_ITEMS.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`text-left px-4 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#9A422D] text-white'
                    : 'text-white/90 hover:bg-white/10'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={onLogout}
            className="text-left px-4 py-2.5 rounded-xl text-sm font-medium text-white/90 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 lg:mt-2"
          >
            Logout
          </button>
        </nav>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 px-6 sm:px-10 py-8 sm:py-10 space-y-6 overflow-x-hidden">
        {notice && (
          <div
            className={`rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-4 border ${
              notice.kind === 'ok'
                ? 'bg-[#F0FDF4] border-[#166534]/25 text-[#14532D]'
                : 'bg-[#FEF2F2] border-[#9A422D]/35 text-[#7F1D1D]'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}

        {/* PAGE 4: Dashboard */}
        {section === 'dashboard' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">Dashboard</h1>
              {overview.candidates.length === 0 && (
                <button
                  type="button"
                  onClick={() => void handleLoadSampleCandidates()}
                  className="blc-btn-outline px-4 py-2 text-xs"
                >
                  Load sample candidates
                </button>
              )}
            </div>

            <div className="grid sm:grid-cols-3 gap-5">
              <div className="blc-card p-6">
                <p className="text-sm text-[#5C463B] mb-2">Registered voters</p>
                <p className="text-3xl font-bold text-[#2B1810] tabular-nums">
                  {registeredCount.toLocaleString()}
                </p>
              </div>
              <div className="blc-card p-6">
                <p className="text-sm text-[#5C463B] mb-2">Votes cast</p>
                <p className="text-3xl font-bold text-[#2B1810] tabular-nums">
                  {totalBallotsCast.toLocaleString()}
                </p>
              </div>
              <div className="blc-card p-6">
                <p className="text-sm text-[#5C463B] mb-2">Remaining voters</p>
                <p className="text-3xl font-bold text-[#2B1810] tabular-nums">
                  {remainingCount.toLocaleString()}
                </p>
              </div>
            </div>

            <div className="blc-card p-6 space-y-3">
              <p className="text-lg font-bold text-[#2B1810] tabular-nums">
                Turnout {turnoutPct}%
              </p>
              <div className="h-3.5 w-full rounded-full bg-[#EFE7DF] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#9A422D] transition-all duration-300"
                  style={{ width: `${turnoutPct}%` }}
                />
              </div>
              <p className="text-sm text-[#5C463B]">Live totals are visible to admins only.</p>
            </div>

            <div className="blc-card p-6 space-y-4">
              <h2 className="text-lg font-bold text-[#2B1810]">Admin activity log</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#EFE7DF] text-[#2B1810]">
                      <th className="py-2.5 pr-6 w-28 font-semibold">Time</th>
                      <th className="py-2.5 font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE7DF]">
                    {overview.activityLog.slice(0, 12).map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-3 pr-6 font-mono text-[#5C463B] tabular-nums">
                          {entry.time}
                        </td>
                        <td className="py-3 text-[#2B1810]">{entry.action}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* PAGE 5: Manage Voters */}
        {section === 'voters' && (
          <div className="space-y-6">
            <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">Manage voters</h1>

            <form onSubmit={(e) => void handleAddVoter(e)} className="blc-card p-6 space-y-5">
              <h2 className="text-lg font-bold text-[#2B1810]">Add voter</h2>

              <div className="grid md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Full name
                  </label>
                  <input
                    type="text"
                    required
                    value={vName}
                    onChange={(e) => setVName(e.target.value)}
                    className="blc-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Email address
                  </label>
                  <input
                    type="email"
                    required
                    value={vEmail}
                    onChange={(e) => setVEmail(e.target.value)}
                    className="blc-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Faculty
                  </label>
                  <select
                    value={vFaculty}
                    onChange={(e) => {
                      const f = e.target.value as Faculty;
                      setVFaculty(f);
                      if (vSemester > FACULTY_MAX_SEMESTER[f]) setVSemester(1);
                    }}
                    className="blc-input"
                  >
                    {FACULTIES.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Semester
                  </label>
                  <select
                    value={vSemester}
                    onChange={(e) => setVSemester(Number(e.target.value))}
                    className="blc-input"
                  >
                    {Array.from({ length: FACULTY_MAX_SEMESTER[vFaculty] }, (_, i) => i + 1).map(
                      (s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Student ID
                  </label>
                  <input
                    type="text"
                    value={vStudentId}
                    onChange={(e) => setVStudentId(e.target.value.toUpperCase())}
                    placeholder="BLC-2026-0001"
                    className="blc-input font-mono"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Temporary password
                  </label>
                  <input
                    type="text"
                    value={vPassword}
                    onChange={(e) => setVPassword(e.target.value)}
                    placeholder="Generated"
                    className="blc-input font-mono"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" disabled={busy} className="blc-btn-primary px-6 py-2.5 text-sm">
                  Add voter
                </button>
                <button
                  type="button"
                  onClick={() => void handleGenerateCredentials()}
                  className="blc-btn-outline px-6 py-2.5 text-sm"
                >
                  Generate ID and password
                </button>
                <button
                  type="button"
                  onClick={() => csvInputRef.current?.click()}
                  className="blc-btn-outline px-6 py-2.5 text-sm"
                >
                  Import CSV
                </button>
                <input
                  ref={csvInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => void handleCsvUpload(e)}
                  className="hidden"
                />
              </div>
              <p className="text-xs text-[#6B5A50]">
                CSV format: <span className="font-mono">Full name,Email,Faculty,Semester</span> (BIT / BBA / BHM).
              </p>
            </form>

            <div className="blc-card p-6 overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-[#EFE7DF] text-[#2B1810]">
                    <th className="py-3 pr-4 font-semibold">Student ID</th>
                    <th className="py-3 pr-4 font-semibold">Name</th>
                    <th className="py-3 pr-4 font-semibold">Status</th>
                    <th className="py-3 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE7DF]">
                  {overview.voters.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-[#6B5A50]">
                        No voters added yet. Use the form above or Import CSV to register students.
                      </td>
                    </tr>
                  ) : (
                    overview.voters.map((v) => (
                      <tr key={v.id}>
                        <td className="py-3.5 pr-4 font-mono text-[#2B1810] whitespace-nowrap">
                          {v.studentId}
                        </td>
                        <td className="py-3.5 pr-4">
                          <span className="font-medium text-[#2B1810]">{v.fullName}</span>
                          <span className="block text-xs text-[#6B5A50]">
                            {v.faculty} sem {v.semester} · {v.email}
                          </span>
                        </td>
                        <td className="py-3.5 pr-4 whitespace-nowrap">
                          <span className="blc-pill capitalize">{v.status}</span>
                        </td>
                        <td className="py-3.5 whitespace-nowrap">
                          <div className="inline-flex items-center gap-4 text-sm">
                            <button
                              type="button"
                              onClick={() => setEditingVoter({ ...v })}
                              className="text-[#9A422D] underline"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleResetVoterPw(v)}
                              className="text-[#9A422D] underline"
                            >
                              Reset password
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleVoterActive(v)}
                              className="text-[#9A422D] underline"
                            >
                              {v.status === 'deactivated' ? 'Activate' : 'Deactivate'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* PAGE 6: Manage Candidates */}
        {section === 'candidates' && (
          <div className="space-y-6">
            <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">
              Manage candidates
            </h1>

            <form onSubmit={(e) => void handleAddCandidate(e)} className="blc-card p-6 space-y-5">
              <div className="grid md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Candidate name
                  </label>
                  <input
                    type="text"
                    required
                    value={cName}
                    onChange={(e) => setCName(e.target.value)}
                    className="blc-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Faculty
                  </label>
                  <select
                    value={cFaculty}
                    onChange={(e) => {
                      const f = e.target.value as Faculty;
                      setCFaculty(f);
                      if (cSemester > FACULTY_MAX_SEMESTER[f]) setCSemester(1);
                    }}
                    className="blc-input"
                  >
                    {FACULTIES.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Position
                  </label>
                  <select
                    value={cPosition}
                    onChange={(e) => setCPosition(e.target.value as PositionType)}
                    className="blc-input"
                  >
                    {POSITION_TYPES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-4">
                <div className="md:col-span-1">
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Semester (CR only)
                  </label>
                  <select
                    disabled={cPosition !== 'Class representative'}
                    value={cSemester}
                    onChange={(e) => setCSemester(Number(e.target.value))}
                    className="blc-input disabled:opacity-50"
                  >
                    {Array.from({ length: FACULTY_MAX_SEMESTER[cFaculty] }, (_, i) => i + 1).map(
                      (s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Candidate PP / Photograph
                  </label>
                  <div className="flex items-center gap-3">
                    <div className="w-14 h-14 rounded-xl bg-[#EFE7DF] overflow-hidden shrink-0 flex items-center justify-center border border-[#D9CFC6]">
                      {cPhotoUrl ? (
                        <img
                          src={cPhotoUrl}
                          alt="Preview"
                          className="w-full h-full object-cover object-top"
                        />
                      ) : (
                        <span className="text-[10px] text-[#6B5A50]">PP</span>
                      )}
                    </div>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        try {
                          setCPhotoUrl(await compressImageToDataUrl(f));
                        } catch {
                          showMsg('err', 'Could not read image file.');
                        }
                      }}
                      className="blc-input py-1.5 text-sm file:mr-3 file:px-3 file:py-1 file:rounded file:border file:border-[#D9CFC6] file:bg-[#FAF7F2] file:text-xs file:font-medium"
                    />
                    {cPhotoUrl && (
                      <button
                        type="button"
                        onClick={() => setCPhotoUrl('')}
                        className="text-xs text-[#7F1D1D] underline whitespace-nowrap"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Party / Panel (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={50}
                    value={cParty}
                    onChange={(e) => setCParty(e.target.value)}
                    placeholder="e.g. Unity Panel"
                    className="blc-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Slogan / Short bio (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={cSlogan}
                    onChange={(e) => setCSlogan(e.target.value)}
                    placeholder="e.g. Together for a stronger college"
                    className="blc-input"
                  />
                </div>
              </div>

              <button type="submit" disabled={busy} className="blc-btn-primary px-6 py-2.5 text-sm">
                Add candidate
              </button>
            </form>

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold text-[#2B1810]">Registered candidates</h2>
                {overview.candidates.length === 0 && (
                  <button
                    type="button"
                    onClick={() => void handleLoadSampleCandidates()}
                    className="text-sm text-[#9A422D] underline"
                  >
                    Load sample candidates
                  </button>
                )}
              </div>

              {overview.candidates.length === 0 ? (
                <div className="blc-card p-10 text-center text-sm text-[#6B5A50]">
                  No candidates registered yet. Add candidates using the form above.
                </div>
              ) : (
                <div className="grid md:grid-cols-3 gap-6">
                  {overview.candidates.map((cand) => (
                    <div key={cand.id} className="blc-card p-6 flex flex-col gap-4">
                      <div className="aspect-[4/3] rounded-xl bg-[#EFE7DF] overflow-hidden flex items-center justify-center">
                        {cand.photoUrl ? (
                          <img
                            src={cand.photoUrl}
                            alt={cand.name}
                            className="w-full h-full object-cover object-top"
                          />
                        ) : (
                          <span className="text-sm text-[#6B5A50]">No PP uploaded</span>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <h3 className="text-lg font-bold text-[#2B1810]">{cand.name}</h3>
                        <div className="flex flex-wrap gap-1.5">
                          <span className="blc-pill">{formatBadge(cand)}</span>
                          {cand.party && (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#9A422D] text-white">
                              {cand.party}
                            </span>
                          )}
                        </div>
                        {cand.slogan && (
                          <p className="text-xs italic text-[#5C463B]">“{cand.slogan}”</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditingCand({ ...cand })}
                        className="blc-btn-outline w-full py-2.5 text-sm mt-auto"
                      >
                        Edit / upload PP
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* PAGE 7: Election Management */}
        {section === 'election' && (
          <div className="space-y-6">
            <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">
              Election management
            </h1>

            <div className="blc-card p-6 space-y-5">
              <h2 className="text-lg font-bold text-[#2B1810]">Create election</h2>
              <div className="grid md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Election name
                  </label>
                  <input
                    type="text"
                    value={elName}
                    onChange={(e) => setElName(e.target.value)}
                    placeholder="Student council 2026"
                    className="blc-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Starts
                  </label>
                  <input
                    type="datetime-local"
                    value={elStarts}
                    onChange={(e) => setElStarts(e.target.value)}
                    className="blc-input"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Ends
                  </label>
                  <input
                    type="datetime-local"
                    value={elEnds}
                    onChange={(e) => setElEnds(e.target.value)}
                    className="blc-input"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleElectionAction()}
                  className="blc-btn-primary px-6 py-2.5 text-sm"
                >
                  Create election
                </button>
                <button
                  type="button"
                  onClick={() => void handleElectionAction('open')}
                  className="blc-btn-primary px-6 py-2.5 text-sm"
                >
                  Open voting
                </button>
                <button
                  type="button"
                  onClick={() => void handleElectionAction('closed')}
                  className="blc-btn-outline px-6 py-2.5 text-sm"
                >
                  Close voting
                </button>
              </div>
            </div>

            <div className="blc-card p-6 space-y-5 overflow-x-auto">
              <h2 className="text-lg font-bold text-[#2B1810]">Positions and status</h2>
              <table className="w-full text-left border-collapse min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b border-[#EFE7DF] text-[#2B1810]">
                    <th className="py-3 pr-4 font-semibold">Position</th>
                    <th className="py-3 pr-4 font-semibold">Seats</th>
                    <th className="py-3 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE7DF]">
                  {overview.positions.map((pos) => (
                    <tr key={pos.id}>
                      <td className="py-3.5 pr-4 text-[#2B1810]">{pos.title}</td>
                      <td className="py-3.5 pr-4 text-[#4D3B32]">{pos.seats}</td>
                      <td className="py-3.5 capitalize text-[#2B1810] font-medium">
                        {pos.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <button
                type="button"
                onClick={() => setAddPosOpen(true)}
                className="blc-btn-outline px-5 py-2.5 text-sm"
              >
                Add position
              </button>
            </div>
          </div>
        )}

        {/* PAGE 15: Voting Statistics (Live Poll Results + AI Results Assistant) */}
        {section === 'stats' && (
          <div className="space-y-6">
            <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">
              Live poll results
            </h1>

            <div className="blc-card p-5 flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                {FACULTIES.map((fac) => (
                  <button
                    key={fac}
                    type="button"
                    onClick={() => {
                      setStatsFaculty(fac);
                      if (statsSemester > FACULTY_MAX_SEMESTER[fac]) setStatsSemester(1);
                    }}
                    className={`px-4 py-2 text-sm ${
                      statsFaculty === fac ? 'blc-btn-primary' : 'blc-btn-outline'
                    }`}
                  >
                    {fac}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <label className="text-sm font-semibold text-[#2B1810]">Semester</label>
                <select
                  value={statsSemester}
                  onChange={(e) => setStatsSemester(Number(e.target.value))}
                  className="blc-input w-20 py-1.5"
                >
                  {Array.from({ length: FACULTY_MAX_SEMESTER[statsFaculty] }, (_, i) => i + 1).map(
                    (s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    )
                  )}
                </select>
              </div>

              <span className="blc-pill">Live data</span>
            </div>

            <div className="grid md:grid-cols-3 gap-6">
              {statsRaces.map((race) => (
                <div key={race.label} className="blc-card p-6 space-y-4">
                  <h2 className="text-xl font-bold text-[#2B1810]">{race.label}</h2>
                  {race.items.length === 0 ? (
                    <p className="text-sm text-[#6B5A50]">No candidates yet.</p>
                  ) : (
                    <div className="space-y-4">
                      {race.items.map((cand, idx) => (
                        <div key={cand.id} className="space-y-1.5">
                          <p className="text-sm text-[#2B1810] tabular-nums">
                            {cand.name}: {cand.votes}
                          </p>
                          <div className="h-3.5 w-full rounded-full bg-[#EFE7DF] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${(cand.votes / race.maxVotes) * 100}%`,
                                backgroundColor: idx % 2 === 0 ? '#9A422D' : '#C49335',
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* AI results assistant (exact Page 15 card powered by Gemini server-side) */}
            <div className="blc-card p-6 space-y-4">
              <h2 className="text-lg font-bold text-[#2B1810]">AI results assistant</h2>

              {aiHistory.map((item, idx) => (
                <div key={idx} className="space-y-2.5 text-sm">
                  <p className="text-[#2B1810]">
                    <strong>You:</strong> {item.q}
                  </p>
                  <div
                    className={`rounded-xl px-4 py-3.5 ${
                      item.isError
                        ? 'bg-[#FEF2F2] text-[#7F1D1D] border border-[#9A422D]/25'
                        : 'bg-[#F6EBC5] text-[#2B1810]'
                    }`}
                  >
                    <strong>AI:</strong> {item.a}
                  </div>
                </div>
              ))}

              <form onSubmit={(e) => void handleAskAi(e)} className="space-y-3 pt-1">
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Ask about the live results
                  </label>
                  <input
                    type="text"
                    value={aiQuestion}
                    onChange={(e) => setAiQuestion(e.target.value)}
                    placeholder="How many BBA students have voted?"
                    className="blc-input"
                  />
                </div>
                <button
                  type="submit"
                  disabled={aiBusy || !aiQuestion.trim()}
                  className="blc-btn-primary px-6 py-2.5 text-sm"
                >
                  {aiBusy ? 'Thinking…' : 'Ask AI'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* PAGE 14: Election Results */}
        {section === 'results' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">
                Results: voting {overview.election.status === 'closed' ? 'closed' : overview.election.status}
              </h1>
              <button
                type="button"
                onClick={exportResultsCsv}
                className="blc-btn-outline px-4 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            </div>

            <div className="grid sm:grid-cols-3 gap-5">
              <div className="blc-card p-6">
                <p className="text-sm text-[#5C463B] mb-2">Registered</p>
                <p className="text-3xl font-bold text-[#2B1810] tabular-nums">
                  {registeredCount.toLocaleString()}
                </p>
              </div>
              <div className="blc-card p-6">
                <p className="text-sm text-[#5C463B] mb-2">Votes cast</p>
                <p className="text-3xl font-bold text-[#2B1810] tabular-nums">
                  {totalBallotsCast.toLocaleString()}
                </p>
              </div>
              <div className="blc-card p-6">
                <p className="text-sm text-[#5C463B] mb-2">Did not vote</p>
                <p className="text-3xl font-bold text-[#2B1810] tabular-nums">
                  {remainingCount.toLocaleString()}
                </p>
              </div>
            </div>

            <div className="blc-card p-6 space-y-6">
              <div className="flex items-center gap-2">
                {FACULTIES.map((fac) => (
                  <button
                    key={fac}
                    type="button"
                    onClick={() => setResultsFaculty(fac)}
                    className={`px-4 py-2 text-sm ${
                      resultsFaculty === fac ? 'blc-btn-primary' : 'blc-btn-outline'
                    }`}
                  >
                    {fac}
                  </button>
                ))}
              </div>

              {resultsCandidatesByPos.length === 0 ? (
                <p className="text-sm text-[#6B5A50]">
                  No candidates registered for {resultsFaculty} yet.
                </p>
              ) : (
                <div className="space-y-8">
                  {resultsCandidatesByPos.map((group) => {
                    const maxVotes = Math.max(1, ...group.items.map((i) => i.votes));
                    return (
                      <div key={group.posType} className="space-y-4">
                        <h2 className="text-lg font-bold text-[#2B1810]">
                          {resultsFaculty} — {group.posType}
                        </h2>
                        <div className="space-y-4">
                          {group.items.map((cand, idx) => (
                            <div key={cand.id} className="space-y-1.5">
                              <p className="text-sm text-[#2B1810] tabular-nums">
                                {cand.name}: {cand.votes} votes
                              </p>
                              <div className="h-5 w-full rounded-md bg-[#EFE7DF] overflow-hidden">
                                <div
                                  className="h-full rounded-md transition-all duration-300"
                                  style={{
                                    width: `${(cand.votes / maxVotes) * 100}%`,
                                    backgroundColor: barColors[idx % barColors.length],
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Admin Profile + Blockchain Audit */}
        {section === 'profile' && (
          <div className="space-y-8">
            <h1 className="text-4xl font-bold text-[#2B1810] tracking-tight">Admin profile</h1>

            <div className="grid lg:grid-cols-2 gap-6">
              <div className="blc-card p-6 space-y-4">
                <div className="space-y-2.5">
                  <h2 className="text-lg font-bold text-[#2B1810]">Account details</h2>
                  <p className="text-sm text-[#4D3B32]">
                    Username: <span className="font-mono font-semibold">{overview.adminUsername}</span>
                  </p>
                  <p className="text-sm text-[#4D3B32]">
                    Role: Election Administrator, Balmiki Lincoln College
                  </p>
                  <p className="text-sm text-[#4D3B32]">
                    Email OTP delivery:{' '}
                    <span className="blc-pill">
                      {overview.smtpConfigured
                        ? 'Gmail / SMTP live'
                        : gmailConnected
                        ? 'Gmail connected'
                        : 'Preview code mode'}
                    </span>
                  </p>
                </div>

                {/* Real Gmail connection (no App Password needed) */}
                <div className="rounded-xl bg-[#FAF7F2] border border-[#E7DDD2] p-3.5 space-y-2.5 text-xs text-[#4D3B32]">
                  <p className="font-semibold text-[#2B1810]">
                    Real Gmail delivery (Google Sign-In)
                  </p>
                  {gmailConnected ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[#166534] font-medium">
                        ✓ Connected: {gmailEmail}
                      </span>
                      <button
                        type="button"
                        onClick={() => void disconnectGmailAccount()}
                        className="text-[#9A422D] underline font-medium"
                      >
                        Disconnect
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="text-[#5C463B] leading-relaxed">
                        Connect your Google account below to send real 6-digit OTP emails directly
                        through Gmail without needing an App Password.
                      </p>
                      <GoogleSignInButton
                        onClick={() => void handleConnectGmail()}
                        disabled={gmailBusy}
                        label={gmailBusy ? 'Connecting Gmail…' : 'Sign in with Google'}
                      />
                    </>
                  )}
                </div>

                <div className="rounded-xl bg-[#FAF7F2] border border-[#E7DDD2] p-3.5 space-y-2 text-xs text-[#4D3B32]">
                  <p className="font-semibold text-[#2B1810]">
                    Optional college SMTP (Settings → Secrets)
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <span>{overview.smtpStatus?.hasHost ? '✓' : '✗'} SMTP_HOST (smtp.gmail.com)</span>
                    <span>{overview.smtpStatus?.hasUser ? '✓' : '✗'} SMTP_USER (your Gmail)</span>
                    <span>{overview.smtpStatus?.hasPass ? '✓' : '✗'} SMTP_PASS (App Password)</span>
                    <span>{overview.smtpStatus?.hasValidFrom ? '✓' : '✗'} SMTP_FROM (valid email)</span>
                  </div>
                </div>

                <form onSubmit={(e) => void handleSendTestOtp(e)} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="email"
                    required
                    value={testOtpEmail}
                    onChange={(e) => setTestOtpEmail(e.target.value)}
                    placeholder="Test email (e.g. your Gmail)"
                    className="blc-input flex-1 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={testOtpBusy}
                    className="blc-btn-outline px-4 py-2 text-xs font-semibold whitespace-nowrap"
                  >
                    {testOtpBusy ? 'Sending…' : 'Send test OTP'}
                  </button>
                </form>

                {confirmGmailSendTo && (
                  <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                    <div className="blc-card w-full max-w-sm p-6 space-y-4">
                      <h3 className="text-lg font-bold text-[#2B1810]">Confirm Gmail test email</h3>
                      <p className="text-sm text-[#4D3B32] leading-relaxed">
                        Send a real 6-digit test OTP email to{' '}
                        <strong className="font-mono">{confirmGmailSendTo}</strong> from your
                        connected Gmail account ({gmailEmail})?
                      </p>
                      <div className="flex justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setConfirmGmailSendTo(null)}
                          className="blc-btn-outline px-4 py-2 text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleConfirmGmailTestSend()}
                          className="blc-btn-primary px-5 py-2 text-xs"
                        >
                          Confirm &amp; send
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <form
                onSubmit={(e) => void handleChangeAdminCredentials(e)}
                className="blc-card p-6 space-y-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-bold text-[#2B1810]">Change Admin ID &amp; password</h2>
                    <p className="text-xs text-[#5C463B] mt-0.5">
                      Update your login ID, password, or both.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCredPw((s) => !s)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B5A50] hover:text-[#2B1810] shrink-0 pt-0.5"
                  >
                    {showCredPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    {showCredPw ? 'Hide' : 'Show'}
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5C463B] mb-1">
                    Current password
                  </label>
                  <input
                    type={showCredPw ? 'text' : 'password'}
                    required
                    value={curPw}
                    onChange={(e) => setCurPw(e.target.value)}
                    placeholder="Enter current password"
                    autoComplete="current-password"
                    className="blc-input"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5C463B] mb-1">
                    Admin ID
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={64}
                    value={newAdminId}
                    onChange={(e) => setNewAdminId(e.target.value)}
                    placeholder="Enter new Admin ID"
                    autoComplete="username"
                    className="blc-input"
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#5C463B] mb-1">
                      New password <span className="text-[#8A766B]">(optional)</span>
                    </label>
                    <input
                      type={showCredPw ? 'text' : 'password'}
                      minLength={8}
                      maxLength={128}
                      value={newPw}
                      onChange={(e) => setNewPw(e.target.value)}
                      placeholder="Min 8 characters"
                      autoComplete="new-password"
                      className="blc-input"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5C463B] mb-1">
                      Confirm password
                    </label>
                    <input
                      type={showCredPw ? 'text' : 'password'}
                      required={newPw.length > 0}
                      disabled={newPw.length === 0}
                      minLength={8}
                      maxLength={128}
                      value={confirmPw}
                      onChange={(e) => setConfirmPw(e.target.value)}
                      placeholder="Repeat new password"
                      autoComplete="new-password"
                      className="blc-input disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="pt-1">
                  <button
                    type="submit"
                    disabled={credBusy}
                    className="blc-btn-primary px-5 py-2.5 text-sm disabled:opacity-60"
                  >
                    {credBusy ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </main>

      {/* One-time Voter Credential Slip Modal */}
      {issuedSlip && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="blc-card w-full max-w-md p-7 space-y-4">
            <div className="flex items-start justify-between">
              <h3 className="text-xl font-bold text-[#2B1810]">Voter credential slip</h3>
              <button type="button" onClick={() => setIssuedSlip(null)} className="no-print">
                <X className="w-5 h-5 text-[#6B5A50]" />
              </button>
            </div>
            <p className="text-xs text-[#7F1D1D] bg-[#FEF2F2] rounded-lg p-3">
              Copy or print this password now. Only a salted hash is saved on the server.
            </p>
            <div className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DF] p-4 space-y-2 text-sm">
              <p><strong>Name:</strong> {issuedSlip.fullName}</p>
              <p><strong>Faculty:</strong> {issuedSlip.faculty}, semester {issuedSlip.semester}</p>
              <p><strong>Email:</strong> {issuedSlip.email}</p>
              <p className="font-mono"><strong>Student ID:</strong> {issuedSlip.studentId}</p>
              <p className="font-mono select-all">
                <strong>Password:</strong> {issuedSlip.temporaryPassword}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 no-print">
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard.writeText(
                    `Balmiki Lincoln College Voter Login\nStudent ID: ${issuedSlip.studentId}\nEmail: ${issuedSlip.email}\nPassword: ${issuedSlip.temporaryPassword}`
                  )
                }
                className="blc-btn-outline px-4 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="blc-btn-outline px-4 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() => setIssuedSlip(null)}
                className="blc-btn-primary px-5 py-2 text-xs"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk CSV Imported Slips Modal */}
      {importedSlips && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="blc-card w-full max-w-2xl p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold text-[#2B1810]">
                Imported voter credentials ({importedSlips.length})
              </h3>
              <button type="button" onClick={() => setImportedSlips(null)}>
                <X className="w-5 h-5 text-[#6B5A50]" />
              </button>
            </div>
            <p className="text-xs text-[#7F1D1D]">
              Save or print these one-time generated passwords before closing.
            </p>
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#EFE7DF]">
                  <th className="py-2 pr-3">Student ID</th>
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Email</th>
                  <th className="py-2">Temp password</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DF] font-mono">
                {importedSlips.map((s) => (
                  <tr key={s.studentId}>
                    <td className="py-2 pr-3">{s.studentId}</td>
                    <td className="py-2 pr-3 font-sans">{s.fullName}</td>
                    <td className="py-2 pr-3 font-sans">{s.email}</td>
                    <td className="py-2 select-all">{s.temporaryPassword}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="blc-btn-outline px-4 py-2 text-xs"
              >
                Print list
              </button>
              <button
                type="button"
                onClick={() => setImportedSlips(null)}
                className="blc-btn-primary px-5 py-2 text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Voter Modal */}
      {editingVoter && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleSaveVoterEdit(e)} className="blc-card w-full max-w-md p-6 space-y-4">
            <h3 className="text-xl font-bold text-[#2B1810]">Edit voter</h3>
            <input
              type="text"
              required
              value={editingVoter.fullName}
              onChange={(e) => setEditingVoter({ ...editingVoter, fullName: e.target.value })}
              className="blc-input"
            />
            <input
              type="email"
              required
              value={editingVoter.email}
              onChange={(e) => setEditingVoter({ ...editingVoter, email: e.target.value })}
              className="blc-input"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={editingVoter.faculty}
                onChange={(e) => setEditingVoter({ ...editingVoter, faculty: e.target.value as Faculty })}
                className="blc-input"
              >
                {FACULTIES.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
              <select
                value={editingVoter.semester}
                onChange={(e) => setEditingVoter({ ...editingVoter, semester: Number(e.target.value) })}
                className="blc-input"
              >
                {Array.from({ length: FACULTY_MAX_SEMESTER[editingVoter.faculty] }, (_, i) => i + 1).map((s) => (
                  <option key={s} value={s}>Semester {s}</option>
                ))}
              </select>
            </div>
            <div className="rounded-xl bg-[#FAF7F2] border border-[#E7DDD2] px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="text-xs">
                <p className="font-semibold text-[#2B1810]">
                  Face ID: {editingVoter.faceEnrolled ? 'Locked' : 'Not enrolled'}
                </p>
                <p className="text-[#5C463B]">
                  {editingVoter.faceEnrolled
                    ? 'Only this enrolled face can vote on this account.'
                    : 'Student will enroll on their first scan.'}
                </p>
              </div>
              {editingVoter.faceEnrolled && (
                <button
                  type="button"
                  onClick={() => void handleResetVoterFace(editingVoter)}
                  className="text-xs font-medium text-[#9A422D] underline whitespace-nowrap"
                >
                  Reset Face ID
                </button>
              )}
            </div>
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => void handleDeleteVoter(editingVoter.id)}
                className="text-xs text-[#7F1D1D] underline"
              >
                Delete voter
              </button>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditingVoter(null)} className="blc-btn-outline px-4 py-2 text-xs">
                  Cancel
                </button>
                <button type="submit" className="blc-btn-primary px-5 py-2 text-xs">
                  Save
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Edit/Remove Candidate Modal */}
      {editingCand && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleSaveCandidateEdit(e)} className="blc-card w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold text-[#2B1810]">Edit candidate</h3>

            <div className="flex items-center gap-3">
              <div className="w-16 h-16 rounded-xl bg-[#EFE7DF] overflow-hidden shrink-0 flex items-center justify-center border border-[#D9CFC6]">
                {editingCand.photoUrl ? (
                  <img
                    src={editingCand.photoUrl}
                    alt={editingCand.name}
                    className="w-full h-full object-cover object-top"
                  />
                ) : (
                  <span className="text-[11px] text-[#6B5A50]">No PP</span>
                )}
              </div>
              <div className="flex-1 space-y-1">
                <label className="block text-xs font-semibold text-[#2B1810]">
                  Upload / replace PP photograph
                </label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      const compressed = await compressImageToDataUrl(f);
                      setEditingCand((prev) => (prev ? { ...prev, photoUrl: compressed } : prev));
                    } catch {
                      showMsg('err', 'Could not read image file.');
                    }
                  }}
                  className="blc-input py-1 text-xs file:mr-2 file:px-2.5 file:py-1 file:rounded file:border file:border-[#D9CFC6] file:bg-[#FAF7F2] file:text-xs"
                />
                {editingCand.photoUrl && (
                  <button
                    type="button"
                    onClick={() => setEditingCand({ ...editingCand, photoUrl: '' })}
                    className="text-[11px] text-[#7F1D1D] underline"
                  >
                    Remove photo
                  </button>
                )}
              </div>
            </div>

            <input
              type="text"
              required
              placeholder="Candidate name"
              value={editingCand.name}
              onChange={(e) => setEditingCand({ ...editingCand, name: e.target.value })}
              className="blc-input"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={editingCand.faculty}
                onChange={(e) => {
                  const fac = e.target.value as Faculty;
                  setEditingCand({
                    ...editingCand,
                    faculty: fac,
                    semester:
                      editingCand.positionType === 'Class representative'
                        ? Math.min(editingCand.semester || 1, FACULTY_MAX_SEMESTER[fac])
                        : null,
                  });
                }}
                className="blc-input"
              >
                {FACULTIES.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
              <select
                value={editingCand.positionType}
                onChange={(e) => {
                  const pos = e.target.value as PositionType;
                  setEditingCand({
                    ...editingCand,
                    positionType: pos,
                    semester: pos === 'Class representative' ? editingCand.semester || 1 : null,
                  });
                }}
                className="blc-input"
              >
                {POSITION_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            {editingCand.positionType === 'Class representative' && (
              <select
                value={editingCand.semester || 1}
                onChange={(e) => setEditingCand({ ...editingCand, semester: Number(e.target.value) })}
                className="blc-input"
              >
                {Array.from({ length: FACULTY_MAX_SEMESTER[editingCand.faculty] }, (_, i) => i + 1).map((s) => (
                  <option key={s} value={s}>Semester {s}</option>
                ))}
              </select>
            )}
            <input
              type="text"
              maxLength={50}
              placeholder="Party / Panel (optional)"
              value={editingCand.party || ''}
              onChange={(e) => setEditingCand({ ...editingCand, party: e.target.value })}
              className="blc-input"
            />
            <input
              type="text"
              maxLength={120}
              placeholder="Slogan / Short bio (optional)"
              value={editingCand.slogan || ''}
              onChange={(e) => setEditingCand({ ...editingCand, slogan: e.target.value })}
              className="blc-input"
            />
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => void handleDeleteCandidate(editingCand.id)}
                className="text-xs text-[#7F1D1D] underline"
              >
                Remove candidate
              </button>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditingCand(null)} className="blc-btn-outline px-4 py-2 text-xs">
                  Cancel
                </button>
                <button type="submit" className="blc-btn-primary px-5 py-2 text-xs">
                  Save
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Add Position Modal */}
      {addPosOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleAddPosition(e)} className="blc-card w-full max-w-md p-6 space-y-4">
            <h3 className="text-xl font-bold text-[#2B1810]">Add position</h3>
            <input
              type="text"
              required
              value={posTitle}
              onChange={(e) => setPosTitle(e.target.value)}
              placeholder="e.g., Sports secretary"
              className="blc-input"
            />
            <input
              type="text"
              required
              value={posSeats}
              onChange={(e) => setPosSeats(e.target.value)}
              placeholder="Seats description (e.g., One per faculty)"
              className="blc-input"
            />
            <select
              value={posType}
              onChange={(e) => setPosType(e.target.value as PositionType)}
              className="blc-input"
            >
              {POSITION_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <div className="flex items-center gap-3 text-sm">
              {FACULTIES.map((f) => (
                <label key={f} className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={posFaculties.includes(f)}
                    onChange={() =>
                      setPosFaculties((prev) =>
                        prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]
                      )
                    }
                  />
                  {f}
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddPosOpen(false)} className="blc-btn-outline px-4 py-2 text-xs">
                Cancel
              </button>
              <button type="submit" className="blc-btn-primary px-5 py-2 text-xs">
                Add position
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
