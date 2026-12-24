import { useCallback, useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import type {
  AdminOverviewData,
  ChainVerificationResult,
  PublicElectionState,
  VoterSession,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { VoterPortal } from './components/VoterPortal';
import { AdminPortal } from './components/AdminPortal';
import { BlockchainExplorer } from './components/BlockchainExplorer';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SplashIntro } from './components/SplashIntro';

type Route = 'home' | 'voter_login' | 'admin_login' | 'voter_app' | 'admin_app' | 'ledger';

function AppShell() {
  const [route, setRoute] = useState<Route>('home');
  const [publicState, setPublicState] = useState<PublicElectionState | null>(null);

  // Sessions held strictly in React memory (never persisted in localStorage)
  const [voterSession, setVoterSession] = useState<VoterSession | null>(null);
  const [adminToken, setAdminToken] = useState('');
  const [adminOverview, setAdminOverview] = useState<AdminOverviewData | null>(null);

  // Voter login state (Page 2)
  const [vId, setVId] = useState('');
  const [vPass, setVPass] = useState('');
  const [vShowPass, setVShowPass] = useState(false);
  const [vError, setVError] = useState('');
  const [vBusy, setVBusy] = useState(false);
  const [showForgotHint, setShowForgotHint] = useState(false);

  // Admin login & one-time setup state (Page 3)
  const [adminSetupRequired, setAdminSetupRequired] = useState(false);
  const [aUser, setAUser] = useState('');
  const [aPass, setAPass] = useState('');
  const [aPassConfirm, setAPassConfirm] = useState('');
  const [aShowPass, setAShowPass] = useState(false);
  const [aError, setAError] = useState('');
  const [aBusy, setABusy] = useState(false);

  const refreshPublicState = useCallback(async () => {
    try {
      const resp = await fetch('/api/state');
      if (!resp.ok) return;
      setPublicState((await resp.json()) as PublicElectionState);
    } catch {
      // Transient retry handled by SSE
    }
  }, []);

  useEffect(() => {
    void refreshPublicState();
    const es = new EventSource('/api/tally/stream');
    es.onmessage = (event) => {
      try {
        setPublicState(JSON.parse(event.data) as PublicElectionState);
      } catch {
        // Ignore ping frames
      }
    };
    return () => es.close();
  }, [refreshPublicState]);

  const checkAdminSetup = useCallback(async () => {
    try {
      const resp = await fetch('/api/admin/auth/status');
      if (!resp.ok) return;
      const data = await resp.json();
      setAdminSetupRequired(Boolean(data.setupRequired));
    } catch {
      // Keep default false
    }
  }, []);

  useEffect(() => {
    if (route === 'admin_login') {
      void checkAdminSetup();
    }
  }, [route, checkAdminSetup]);

  const handleVoterLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setVBusy(true);
    setVError('');
    try {
      const resp = await fetch('/api/voter/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: vId.trim(), password: vPass }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setVError(data.error || 'Invalid Student ID or password.');
        return;
      }
      setVoterSession({
        token: data.token,
        voter: data.voter,
        expiresAt: data.expiresAt,
      });
      setVPass('');
      setRoute('voter_app');
    } catch {
      setVError('Network error while logging in.');
    } finally {
      setVBusy(false);
    }
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setABusy(true);
    setAError('');
    try {
      if (adminSetupRequired) {
        if (aPass !== aPassConfirm) {
          setAError('Passwords do not match.');
          return;
        }
        const resp = await fetch('/api/admin/auth/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: aUser.trim(), password: aPass }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          setAError(data.error || 'Setup failed.');
          return;
        }
        setAdminSetupRequired(false);
        setAdminToken(data.token);
        setAdminOverview(data.overview);
        setAPass('');
        setAPassConfirm('');
        setRoute('admin_app');
      } else {
        const resp = await fetch('/api/admin/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: aUser.trim(), password: aPass }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          if (data.setupRequired) setAdminSetupRequired(true);
          setAError(data.error || 'Invalid admin credentials.');
          return;
        }
        setAdminToken(data.token);
        setAdminOverview(data.overview);
        setAPass('');
        setRoute('admin_app');
      }
    } catch {
      setAError('Network error during admin sign-in.');
    } finally {
      setABusy(false);
    }
  };

  const handleServerVerify = useCallback(async (): Promise<ChainVerificationResult> => {
    const resp = await fetch('/api/blockchain/verify');
    return (await resp.json()) as ChainVerificationResult;
  }, []);

  // Active Voter Portal (Pages 8–13)
  if (route === 'voter_app' && voterSession) {
    return (
      <VoterPortal
        session={voterSession}
        onLogout={() => {
          setVoterSession(null);
          setRoute('home');
        }}
        onVoteCast={refreshPublicState}
      />
    );
  }

  // Active Admin Console (Pages 4–7, 14–15, Profile)
  if (route === 'admin_app' && adminToken && adminOverview) {
    return (
      <AdminPortal
        adminToken={adminToken}
        initialOverview={adminOverview}
        publicUpdateSignal={publicState?.updatedAt || ''}
        onLogout={() => {
          setAdminToken('');
          setAdminOverview(null);
          setRoute('home');
        }}
        onCredentialsUpdated={(newToken, updatedOverview) => {
          setAdminToken(newToken);
          setAdminOverview(updatedOverview);
        }}
        onServerVerify={handleServerVerify}
      />
    );
  }

  // PAGE 2: Voter Login (50/50 split with real courtyard photo)
  if (route === 'voter_login') {
    return (
      <div className="min-h-screen grid lg:grid-cols-2 bg-[#FAF7F2]">
        <div className="hidden lg:block relative overflow-hidden bg-[#3A1F14]">
          <img
            src="/src/assets/images/blc_courtyard.png"
            alt="Balmiki Lincoln College courtyard"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-[#3A1F14]/45" />
        </div>

        <div className="flex items-center justify-center p-8 sm:p-12">
          <div className="w-full max-w-md space-y-6">
            <img
              src="/src/assets/images/blc_logo.png"
              alt="Balmiki Lincoln College logo"
              className="w-20 h-20 object-contain"
            />
            <h1 className="text-3xl font-bold text-[#2B1810] tracking-tight">Voter login</h1>

            <form onSubmit={(e) => void handleVoterLogin(e)} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                  Student ID
                </label>
                <input
                  type="text"
                  required
                  value={vId}
                  onChange={(e) => setVId(e.target.value)}
                  placeholder="BLC-2026-0001"
                  className="blc-input"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                  Password
                </label>
                <input
                  type={vShowPass ? 'text' : 'password'}
                  required
                  value={vPass}
                  onChange={(e) => setVPass(e.target.value)}
                  placeholder="Your password"
                  className="blc-input"
                />
              </div>

              <div className="flex items-center justify-between gap-4">
                <button
                  type="button"
                  onClick={() => setVShowPass((s) => !s)}
                  className="blc-btn-outline px-4 py-2 text-xs"
                >
                  {vShowPass ? 'Hide password' : 'Show password'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowForgotHint((h) => !h)}
                  className="text-sm text-[#9A422D] underline"
                >
                  Forgot password?
                </button>
              </div>

              {showForgotHint && (
                <p className="rounded-xl bg-[#F6EBC5] px-4 py-3 text-xs text-[#4A3410]">
                  Contact the Balmiki Lincoln College Election Administrator to reset your temporary voter password.
                </p>
              )}

              {vError && (
                <p className="text-sm text-[#7F1D1D] flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{vError}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={vBusy}
                className="blc-btn-primary w-full py-3 text-sm"
              >
                {vBusy ? 'Logging in…' : 'Log in'}
              </button>
            </form>

            <p className="text-sm text-[#4D3B32]">
              Next: face verification, then email OTP. Both are required.
            </p>
            <button
              type="button"
              onClick={() => setRoute('home')}
              className="text-sm text-[#9A422D] underline"
            >
              Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }

  // PAGE 3: Election Administration Login (50/50 split with real brick facade photo)
  if (route === 'admin_login') {
    return (
      <div className="min-h-screen grid lg:grid-cols-2 bg-[#FAF7F2]">
        <div className="hidden lg:block relative overflow-hidden bg-[#3A1F14]">
          <img
            src="/src/assets/images/blc_facade.png"
            alt="Balmiki Lincoln College building"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-[#3A1F14]/45" />
        </div>

        <div className="flex items-center justify-center p-8 sm:p-12">
          <div className="w-full max-w-md space-y-6">
            <img
              src="/src/assets/images/blc_logo.png"
              alt="Balmiki Lincoln College logo"
              className="w-20 h-20 object-contain"
            />
            <div>
              <h1 className="text-3xl font-bold text-[#2B1810] tracking-tight">
                Election administration
              </h1>
              {adminSetupRequired && (
                <p className="text-sm text-[#5C463B] mt-1.5">
                  First-time setup: create the administrator username and password.
                </p>
              )}
            </div>

            <form onSubmit={(e) => void handleAdminSubmit(e)} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                  Admin username
                </label>
                <input
                  type="text"
                  required
                  value={aUser}
                  onChange={(e) => setAUser(e.target.value)}
                  className="blc-input"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                  Password
                </label>
                <input
                  type={aShowPass ? 'text' : 'password'}
                  required
                  minLength={adminSetupRequired ? 8 : 1}
                  value={aPass}
                  onChange={(e) => setAPass(e.target.value)}
                  className="blc-input"
                />
              </div>

              {adminSetupRequired && (
                <div>
                  <label className="block text-sm font-semibold text-[#2B1810] mb-1.5">
                    Confirm password
                  </label>
                  <input
                    type={aShowPass ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={aPassConfirm}
                    onChange={(e) => setAPassConfirm(e.target.value)}
                    className="blc-input"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={() => setAShowPass((s) => !s)}
                className="blc-btn-outline w-full py-2.5 text-sm"
              >
                {aShowPass ? 'Hide password' : 'Show password'}
              </button>

              {aError && (
                <p className="text-sm text-[#7F1D1D] flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{aError}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={aBusy}
                className="blc-btn-primary w-full py-3 text-sm"
              >
                {aBusy
                  ? 'Please wait…'
                  : adminSetupRequired
                  ? 'Create admin account'
                  : 'Secure admin login'}
              </button>
            </form>

            <button
              type="button"
              onClick={() => setRoute('home')}
              className="text-sm text-[#9A422D] underline"
            >
              Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Public Blockchain Verification view (quiet link from home footer)
  if (route === 'ledger') {
    return (
      <div className="min-h-screen flex flex-col bg-[#FAF7F2]">
        <header className="bg-white border-b border-[#EFE7DF]">
          <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setRoute('home')}
              className="flex items-center gap-3"
            >
              <img
                src="/src/assets/images/blc_logo.png"
                alt="Balmiki Lincoln College logo"
                className="w-10 h-10 object-contain"
              />
              <span className="font-bold text-base text-[#2B1810]">Balmiki Lincoln College</span>
            </button>
            <button
              type="button"
              onClick={() => setRoute('home')}
              className="text-sm text-[#9A422D] underline"
            >
              Back to home
            </button>
          </div>
        </header>
        <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-10">
          <BlockchainExplorer
            blocks={publicState?.blocks || []}
            onServerVerify={handleServerVerify}
          />
        </main>
        <footer className="bg-[#3A1F14] text-white py-5 px-6 text-sm">
          <div className="max-w-7xl mx-auto">
            Balmiki Lincoln College, Birtamode, Jhapa, Nepal. Established 2014.
          </div>
        </footer>
      </div>
    );
  }

  // PAGE 1: Home Landing Page (exact layout match to PDF Page 1)
  return (
    <div className="min-h-screen flex flex-col bg-[#FAF7F2]">
      <header className="bg-white border-b border-[#EFE7DF]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/blc_logo.png"
              alt="Balmiki Lincoln College logo"
              className="w-11 h-11 object-contain"
            />
            <span className="font-bold text-base text-[#2B1810]">Balmiki Lincoln College</span>
          </div>
          <PWAInstallButton />
        </div>
      </header>

      {/* Hero Banner with real Balmiki Lincoln College building photo */}
      <section className="relative w-full min-h-[340px] sm:min-h-[380px] flex items-center overflow-hidden bg-[#3A1F14]">
        <img
          src="/src/assets/images/blc_facade.png"
          alt="Balmiki Lincoln College campus building"
          className="absolute inset-0 w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#2D170E]/85 via-[#3A1F14]/70 to-[#3A1F14]/40" />
        <div className="relative max-w-7xl w-full mx-auto px-6 py-16">
          <h1 className="text-4xl sm:text-5xl font-bold text-white leading-tight max-w-xl tracking-tight">
            Your Voice, Our College, Our Future
          </h1>
          <p className="text-base text-white/90 mt-3 max-w-lg">
            Participate in the election and choose your representatives.
          </p>
        </div>
      </section>

      <main className="flex-1 w-full max-w-7xl mx-auto px-6 py-10 space-y-10">
        {/* Two portal entry cards */}
        <div className="grid md:grid-cols-2 gap-6">
          <div className="blc-card p-8 space-y-4">
            <h2 className="text-2xl font-bold text-[#2B1810]">Voter login</h2>
            <p className="text-sm text-[#4D3B32]">Cast your vote.</p>
            <button
              type="button"
              onClick={() => setRoute('voter_login')}
              className="blc-btn-primary w-full py-3.5 text-sm"
            >
              Log in as voter
            </button>
          </div>

          <div className="blc-card p-8 space-y-4">
            <h2 className="text-2xl font-bold text-[#2B1810]">Admin login</h2>
            <p className="text-sm text-[#4D3B32]">Manage the election.</p>
            <button
              type="button"
              onClick={() => setRoute('admin_login')}
              className="blc-btn-outline w-full py-3.5 text-sm"
            >
              Log in as admin
            </button>
          </div>
        </div>

        {/* 3-Column Trust Row */}
        <section className="space-y-4 pb-2">
          <h2 className="text-2xl font-bold text-[#2B1810]">
            Secure, transparent and fair election
          </h2>
          <div className="grid md:grid-cols-3 gap-6 text-sm text-[#2B1810] leading-relaxed">
            <p>
              <strong>Secure.</strong> Every voter passes both face and email code checks.
            </p>
            <p>
              <strong>Transparent.</strong> Results published after voting closes.
            </p>
            <p>
              <strong>Fair.</strong> One vote per position, and ballots are secret.
            </p>
          </div>
        </section>
      </main>

      <footer className="bg-[#3A1F14] text-white py-5 px-6 text-sm mt-auto">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <p>Balmiki Lincoln College, Birtamode, Jhapa, Nepal. Established 2014.</p>
          <button
            type="button"
            onClick={() => setRoute('ledger')}
            className="text-white/80 hover:text-white underline text-xs self-start sm:self-auto"
          >
            Verify blockchain ledger
          </button>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  const [showSplash, setShowSplash] = useState(true);

  return (
    <ErrorBoundary>
      {showSplash && <SplashIntro onFinish={() => setShowSplash(false)} />}
      <AppShell />
      <OfflineIndicator />
    </ErrorBoundary>
  );
}
