import { useEffect, useRef, useState } from 'react';
import { MessageCircleQuestion, Send, ShieldCheck, X } from 'lucide-react';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  isError?: boolean;
}

const STARTER_PROMPTS = [
  'Live poll results?',
  'How do I log in?',
  'Forgot password or ID help',
  'OTP code not arriving?',
];

export function HelpDeskAssistant() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      text: 'Hello! I am the Balmiki Lincoln College Help Desk assistant. Ask me for live poll results, login steps, or Student ID & OTP help.',
    },
  ]);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open]);

  const askQuestion = async (rawQuestion: string) => {
    const q = rawQuestion.trim();
    if (!q || busy) return;
    setMessages((prev) => [...prev, { role: 'user', text: q }]);
    setInput('');
    setBusy(true);
    try {
      const resp = await fetch('/api/public/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            text: data.error || 'Could not answer right now. Please try again.',
            isError: true,
          },
        ]);
        return;
      }
      setMessages((prev) => [...prev, { role: 'assistant', text: data.answer }]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: 'Network error while reaching the Help Desk assistant.',
          isError: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3">
      {open && (
        <div
          role="dialog"
          aria-label="Help Desk AI Assistant"
          className="w-[360px] max-w-[calc(100vw-2.5rem)] max-h-[520px] h-[480px] rounded-2xl bg-white border border-[#E7DDD2] shadow-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="bg-[#3A1F14] text-white px-4 py-3.5 flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-[#C49335]/20 border border-[#C49335]/40 flex items-center justify-center shrink-0">
                <MessageCircleQuestion className="w-4 h-4 text-[#F6EBC5]" />
              </div>
              <div>
                <h2 className="text-sm font-bold leading-tight">BLC Help Desk</h2>
                <p className="text-[11px] text-white/80">Live results &amp; login help</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Help Desk"
              className="text-white/80 hover:text-white p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Privacy guarantee bar */}
          <div className="bg-[#FAF7F2] border-b border-[#EFE7DF] px-3.5 py-2 flex items-center gap-2 text-[11px] text-[#5C463B]">
            <ShieldCheck className="w-3.5 h-3.5 text-[#2C6E49] shrink-0" />
            <span>Never shares IDs, passwords, OTP codes, or personal data.</span>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3 bg-[#FAF7F2]/40">
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                    msg.role === 'user'
                      ? 'bg-[#3A1F14] text-white rounded-br-md'
                      : msg.isError
                      ? 'bg-[#FEF2F2] text-[#7F1D1D] border border-[#FECACA] rounded-bl-md'
                      : 'bg-white text-[#2B1810] border border-[#E7DDD2] rounded-bl-md shadow-xs'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start">
                <div className="rounded-2xl rounded-bl-md bg-white border border-[#E7DDD2] px-3.5 py-2 text-xs text-[#6B5A50]">
                  Thinking…
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Quick prompts */}
          {messages.length <= 2 && (
            <div className="px-3.5 py-2 border-t border-[#EFE7DF] bg-white flex flex-wrap gap-1.5">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={busy}
                  onClick={() => void askQuestion(prompt)}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#E7DDD2] text-[#4D3B32] hover:border-[#9A422D] hover:text-[#9A422D] transition-colors disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void askQuestion(input);
            }}
            className="p-3 border-t border-[#EFE7DF] bg-white flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={400}
              placeholder="Ask about results or login help…"
              className="blc-input py-2 text-xs flex-1"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send message"
              className="blc-btn-primary px-3 py-2 text-xs shrink-0 inline-flex items-center justify-center disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="rounded-full bg-[#3A1F14] hover:bg-[#4D2A1C] text-white shadow-lg border border-[#C49335]/40 px-4 py-3 text-sm font-semibold inline-flex items-center gap-2 transition-transform hover:scale-[1.02]"
      >
        {open ? (
          <>
            <X className="w-4 h-4" />
            Close Help Desk
          </>
        ) : (
          <>
            <MessageCircleQuestion className="w-4 h-4 text-[#F6EBC5]" />
            Help Desk AI
          </>
        )}
      </button>
    </div>
  );
}
