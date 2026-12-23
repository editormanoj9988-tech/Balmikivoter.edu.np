import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="blc-btn-outline px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap"
      >
        <Download className="w-3.5 h-3.5" />
        Install app
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="blc-btn-outline px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          Install app
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="blc-card w-full max-w-sm p-6 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-lg font-bold text-[#2B1810]">Install on iPhone / iPad</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close"
                  className="text-[#5C463B] hover:text-[#2B1810]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-sm text-[#4D3B32] leading-relaxed">
                1. Tap the <strong className="inline-flex items-center gap-1"><Share className="w-3.5 h-3.5" /> Share</strong> button in Safari.
                <br />
                2. Scroll down and tap <strong>Add to Home Screen</strong>.
                <br />
                3. Open <strong>BLC Voting</strong> from your home screen like a regular app.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="blc-btn-primary w-full py-2.5 text-sm"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
