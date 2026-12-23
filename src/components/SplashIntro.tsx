import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';

interface SplashIntroProps {
  onFinish: () => void;
}

export function SplashIntro({ onFinish }: SplashIntroProps) {
  const [fading, setFading] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setFading(true), 4500);
    const doneTimer = window.setTimeout(() => onFinish(), 5000);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onFinish]);

  const handleSkip = () => {
    setFading(true);
    window.setTimeout(() => onFinish(), 260);
  };

  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#3A1F14] text-[#FAF7F2] px-6 transition-opacity duration-500 ${
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      role="dialog"
      aria-label="Balmiki Lincoln College Electronic Voting System"
    >
      {/* Subtle radial glow behind the electronic ballot box */}
      <div className="pointer-events-none absolute w-72 h-72 rounded-full bg-[#C49335]/15 blur-3xl" />

      <div className="relative flex flex-col items-center gap-6">
        {/* Animated Electronic Ballot Box + College Crest Ballot Card */}
        <div className="blc-anim-box relative w-44 h-48 flex flex-col items-center justify-end">
          {/* Clip region above the slot so the ballot card physically drops INSIDE the box */}
          <div className="absolute top-0 inset-x-0 h-[108px] overflow-hidden flex justify-center pointer-events-none z-10">
            <div className="blc-anim-ballot w-20 h-24 rounded-lg bg-[#FAF7F2] border-2 border-[#C49335] shadow-xl flex flex-col items-center justify-center gap-1 p-1.5">
              <img
                src="/src/assets/images/blc_logo.png"
                alt="Balmiki Lincoln College crest"
                className="w-12 h-12 object-contain"
              />
              <span className="h-1 w-10 rounded-full bg-[#9A422D]/70" />
              <span className="h-1 w-7 rounded-full bg-[#C49335]/60" />
            </div>
          </div>

          {/* Electronic Ballot Box top lid & glowing digital slot */}
          <div className="relative w-40 h-4 rounded-t-xl bg-[#4E2A1B] border-2 border-[#C49335] border-b-0 flex items-center justify-center z-20">
            <div className="w-24 h-1.5 rounded-full bg-[#1C0E08] overflow-hidden relative">
              <div className="blc-anim-slot absolute inset-0 bg-gradient-to-r from-transparent via-[#E8C46A] to-transparent" />
            </div>
          </div>

          {/* Electronic Ballot Box body */}
          <div className="relative w-40 h-24 rounded-b-2xl bg-gradient-to-b from-[#462518] to-[#2B150D] border-2 border-[#C49335] shadow-2xl flex flex-col items-center justify-center gap-2 z-20">
            {/* Subtle corner digital LED status dots */}
            <div className="absolute top-2.5 right-3 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-[#C49335]/60" />
              <span className="w-1.5 h-1.5 rounded-full bg-[#5BD68F] animate-pulse" />
            </div>

            {/* Sealed crest medallion + pop-in checkmark */}
            <div className="relative w-12 h-12 rounded-full bg-[#FAF7F2] border-2 border-[#C49335] flex items-center justify-center shadow-inner">
              <img
                src="/src/assets/images/blc_logo.png"
                alt=""
                aria-hidden="true"
                className="w-8 h-8 object-contain"
              />
              <span className="blc-anim-check absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-[#2C6E49] border-2 border-[#2B150D] text-white flex items-center justify-center">
                <Check className="w-3 h-3" strokeWidth={3} />
              </span>
            </div>

            <span className="text-[10px] font-mono tracking-[0.2em] uppercase text-[#F6EBC5]/90">
              E-BALLOT SEALED
            </span>
          </div>

          {/* Ground shadow */}
          <div className="w-32 h-2 rounded-full bg-black/40 blur-sm mt-1.5" />
        </div>

        {/* College Title & Loading Progress Bar */}
        <div className="blc-anim-wordmark text-center space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Balmiki Lincoln College
          </h1>
          <p className="text-xs sm:text-sm text-[#F6EBC5]/90">
            Electronic Voting System · Established 2014
          </p>
        </div>

        <div className="w-48 h-1 rounded-full bg-white/15 overflow-hidden">
          <div className="blc-anim-progress h-full w-full rounded-full bg-gradient-to-r from-[#9A422D] via-[#C49335] to-[#F6EBC5]" />
        </div>
      </div>

      <button
        type="button"
        onClick={handleSkip}
        className="absolute bottom-6 right-6 text-xs text-[#F6EBC5]/75 hover:text-white underline"
      >
        Skip intro
      </button>
    </div>
  );
}
