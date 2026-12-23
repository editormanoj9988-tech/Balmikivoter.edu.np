import type { ChainVerificationResult, ElectionBlock } from '../types';

export const POW_DIFFICULTY_PREFIX = '000';

export function canonicalBlockPayload(block: {
  index: number;
  timestampIso: string;
  raceKey: string;
  faculty: string;
  positionType: string;
  candidateId: string;
  voterCommitment: string;
  previousHash: string;
  nonce: number;
}): string {
  return [
    block.index,
    block.timestampIso,
    block.raceKey,
    block.faculty,
    block.positionType,
    block.candidateId,
    block.voterCommitment,
    block.previousHash,
    block.nonce,
  ].join('|');
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyChainClientSide(
  blocks: ElectionBlock[]
): Promise<ChainVerificationResult> {
  const sorted = [...blocks].sort((a, b) => a.index - b.index);
  const verifiedAt = new Date().toISOString();

  if (sorted.length === 0) {
    return {
      valid: false,
      totalBlocks: 0,
      brokenAtIndex: 0,
      reason: 'Genesis block is missing from the ledger.',
      difficultyPrefix: POW_DIFFICULTY_PREFIX,
      verifiedAt,
    };
  }

  for (let i = 0; i < sorted.length; i++) {
    const block = sorted[i];
    if (block.index !== i) {
      return {
        valid: false,
        totalBlocks: sorted.length,
        brokenAtIndex: block.index,
        reason: `Sequence gap detected at block #${block.index} (expected #${i}).`,
        difficultyPrefix: POW_DIFFICULTY_PREFIX,
        verifiedAt,
      };
    }

    if (i === 0) {
      if (block.previousHash !== '0'.repeat(64)) {
        return {
          valid: false,
          totalBlocks: sorted.length,
          brokenAtIndex: 0,
          reason: 'Genesis block previousHash must be 64 zeros.',
          difficultyPrefix: POW_DIFFICULTY_PREFIX,
          verifiedAt,
        };
      }
    } else if (block.previousHash !== sorted[i - 1].hash) {
      return {
        valid: false,
        totalBlocks: sorted.length,
        brokenAtIndex: block.index,
        reason: `Block #${block.index} previousHash does not match Block #${i - 1} hash.`,
        difficultyPrefix: POW_DIFFICULTY_PREFIX,
        verifiedAt,
      };
    }

    const expectedHash = await sha256Hex(canonicalBlockPayload(block));
    if (block.hash !== expectedHash) {
      return {
        valid: false,
        totalBlocks: sorted.length,
        brokenAtIndex: block.index,
        reason: `Block #${block.index} SHA-256 digest mismatch — payload has been modified.`,
        difficultyPrefix: POW_DIFFICULTY_PREFIX,
        verifiedAt,
      };
    }

    if (!block.hash.startsWith(POW_DIFFICULTY_PREFIX)) {
      return {
        valid: false,
        totalBlocks: sorted.length,
        brokenAtIndex: block.index,
        reason: `Block #${block.index} fails Proof-of-Work prefix (${POW_DIFFICULTY_PREFIX}).`,
        difficultyPrefix: POW_DIFFICULTY_PREFIX,
        verifiedAt,
      };
    }
  }

  return {
    valid: true,
    totalBlocks: sorted.length,
    brokenAtIndex: null,
    reason: null,
    difficultyPrefix: POW_DIFFICULTY_PREFIX,
    verifiedAt,
  };
}

export function shortHash(hash: string, edge = 8): string {
  if (!hash || hash.length <= edge * 2) return hash;
  return `${hash.slice(0, edge)}…${hash.slice(-edge)}`;
}
