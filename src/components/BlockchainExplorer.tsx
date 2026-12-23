import { useState } from 'react';
import { CheckCircle2, RotateCcw, ShieldAlert, ShieldCheck, Wrench } from 'lucide-react';
import type { ChainVerificationResult, ElectionBlock } from '../types';
import { shortHash, verifyChainClientSide } from '../lib/blockchain';

interface BlockchainExplorerProps {
  blocks: ElectionBlock[];
  onServerVerify?: () => Promise<ChainVerificationResult>;
}

export function BlockchainExplorer({ blocks, onServerVerify }: BlockchainExplorerProps) {
  const [verification, setVerification] = useState<ChainVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [tamperedBlockIdx, setTamperedBlockIdx] = useState<number | null>(null);
  const [selectedBlock, setSelectedBlock] = useState<ElectionBlock | null>(null);

  const displayBlocks = blocks.map((b) =>
    tamperedBlockIdx !== null && b.index === tamperedBlockIdx
      ? { ...b, candidateId: 'altered_candidate_demo' }
      : b
  );

  const runIntegrityCheck = async () => {
    setVerifying(true);
    try {
      const clientResult = await verifyChainClientSide(displayBlocks);
      if (tamperedBlockIdx === null && onServerVerify) {
        const serverResult = await onServerVerify();
        setVerification(clientResult.valid ? serverResult : clientResult);
      } else {
        setVerification(clientResult);
      }
    } finally {
      setVerifying(false);
    }
  };

  const triggerTamperTest = async (block: ElectionBlock) => {
    setTamperedBlockIdx(block.index);
    const simulated = blocks.map((b) =>
      b.index === block.index ? { ...b, candidateId: 'altered_candidate_demo' } : b
    );
    setVerification(await verifyChainClientSide(simulated));
  };

  const resetTamperTest = async () => {
    setTamperedBlockIdx(null);
    setVerification(await verifyChainClientSide(blocks));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-[#2B1810]">Blockchain audit ledger</h3>
          <p className="text-sm text-[#6B5A50]">
            Every sealed vote is appended as a SHA-256 Proof-of-Work block (prefix <span className="font-mono">000</span>) with no voter name stored.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {tamperedBlockIdx !== null && (
            <button
              type="button"
              onClick={() => void resetTamperTest()}
              className="blc-btn-outline px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset test
            </button>
          )}
          <button
            type="button"
            disabled={verifying}
            onClick={() => void runIntegrityCheck()}
            className="blc-btn-primary px-4 py-2 text-xs inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-4 h-4" />
            {verifying ? 'Verifying…' : 'Verify chain integrity'}
          </button>
        </div>
      </div>

      {verification && (
        <div
          className={`rounded-xl border p-4 text-sm flex items-start gap-3 ${
            verification.valid
              ? 'border-[#166534]/30 bg-[#F0FDF4] text-[#14532D]'
              : 'border-[#9A422D]/40 bg-[#FEF2F2] text-[#7F1D1D]'
          }`}
        >
          {verification.valid ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
          )}
          <div>
            <p className="font-semibold">
              {verification.valid
                ? `Chain valid — all ${verification.totalBlocks} blocks passed SHA-256 verification`
                : `Tampering detected at Block #${verification.brokenAtIndex}`}
            </p>
            <p className="text-xs font-mono mt-0.5 opacity-90">
              {verification.valid
                ? `Prefix ${verification.difficultyPrefix} · Verified ${new Date(verification.verifiedAt).toLocaleTimeString()}`
                : verification.reason}
            </p>
          </div>
        </div>
      )}

      <div className="blc-card overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[660px] text-sm">
          <thead>
            <tr className="border-b border-[#EFE7DF] text-xs font-semibold text-[#5C463B]">
              <th className="py-3 px-4">Block</th>
              <th className="py-3 px-4">Faculty / Race</th>
              <th className="py-3 px-4">Voter commitment</th>
              <th className="py-3 px-4 text-right">Nonce</th>
              <th className="py-3 px-4">SHA-256 Hash</th>
              <th className="py-3 px-4 text-right">Demo</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EFE7DF]">
            {[...displayBlocks].reverse().map((block) => {
              const broken = tamperedBlockIdx === block.index;
              return (
                <tr
                  key={block.id}
                  onClick={() => setSelectedBlock(block)}
                  className={`cursor-pointer ${broken ? 'bg-[#FEF2F2]' : 'hover:bg-[#FAF7F2]'}`}
                >
                  <td className="py-3 px-4 font-mono font-semibold text-[#2B1810] tabular-nums">
                    #{block.index}
                  </td>
                  <td className="py-3 px-4 text-[#2B1810]">
                    {block.index === 0 ? 'Genesis block' : `${block.faculty} · ${block.positionType}`}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-[#6B5A50]">
                    {shortHash(block.voterCommitment, 6)}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-right tabular-nums">
                    {block.nonce}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-[#9A422D]">
                    {shortHash(block.hash, 8)}
                  </td>
                  <td
                    className="py-3 px-4 text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {block.index > 0 ? (
                      <button
                        type="button"
                        onClick={() => void triggerTamperTest(block)}
                        className="text-xs text-[#9A422D] underline inline-flex items-center gap-1"
                      >
                        <Wrench className="w-3 h-3" />
                        Tamper test
                      </button>
                    ) : (
                      <span className="text-xs text-[#8C7A70]">Anchor</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {selectedBlock && (
        <div className="blc-card p-5 space-y-3 text-sm">
          <div className="flex items-center justify-between border-b border-[#EFE7DF] pb-2">
            <h4 className="font-bold text-[#2B1810]">Block #{selectedBlock.index} details</h4>
            <button
              type="button"
              onClick={() => setSelectedBlock(null)}
              className="text-xs text-[#9A422D] underline"
            >
              Close
            </button>
          </div>
          <div className="grid sm:grid-cols-2 gap-3 text-xs font-mono break-all">
            <div>
              <p className="font-sans text-[#6B5A50] mb-0.5">Hash</p>
              <p className="text-[#9A422D]">{selectedBlock.hash}</p>
            </div>
            <div>
              <p className="font-sans text-[#6B5A50] mb-0.5">Previous hash</p>
              <p>{selectedBlock.previousHash}</p>
            </div>
            <div className="sm:col-span-2">
              <p className="font-sans text-[#6B5A50] mb-0.5">Anonymized voter commitment</p>
              <p>{selectedBlock.voterCommitment}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
