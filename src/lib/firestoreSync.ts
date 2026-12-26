import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  serverTimestamp,
  writeBatch,
  query,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  handleFirestoreError,
  OperationType,
} from './firebase';
import type { AdminOverviewData, Faculty, PositionType } from '../types';

export interface CloudDatabaseInfo {
  configured: boolean;
  projectId: string;
  databaseId: string;
}

export interface CloudSnapshotCounts {
  voters: number;
  candidates: number;
  blocks: number;
  activityLogs: number;
}

export interface CloudSyncResult {
  syncedAtIso: string;
  writtenDocs: number;
  counts: CloudSnapshotCounts;
}

const ELECTION_DOC_ID = 'current';
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeDocId(raw: string, fallbackPrefix: string, idx: number): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 120);
  if (SAFE_ID_REGEX.test(cleaned)) return cleaned;
  return `${fallbackPrefix}_${idx}`;
}

function clampStr(value: unknown, max: number, fallback = ''): string {
  const s = String(value ?? fallback).trim();
  return s.slice(0, max);
}

function isValidHex64(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

export function getCloudDatabaseInfo(): CloudDatabaseInfo {
  const databaseId =
    (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '';
  return {
    configured: Boolean(databaseId && FIREBASE_PROJECT_ID),
    projectId: FIREBASE_PROJECT_ID,
    databaseId,
  };
}

export async function fetchCloudSnapshotCounts(): Promise<CloudSnapshotCounts> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { voters: 0, candidates: 0, blocks: 0, activityLogs: 0 };
  }
  try {
    const [votersSnap, candidatesSnap, blocksSnap, logsSnap] = await Promise.all([
      getCountFromServer(query(collection(db, 'voters'), where('semester', '>=', 1))),
      getCountFromServer(query(collection(db, 'candidates'), where('votes', '>=', 0))),
      getCountFromServer(query(collection(db, 'blockchain'), where('index', '>=', 0))),
      getCountFromServer(query(collection(db, 'activityLogs'), where('time', '!=', ''))),
    ]);
    return {
      voters: votersSnap.data().count,
      candidates: candidatesSnap.data().count,
      blocks: blocksSnap.data().count,
      activityLogs: logsSnap.data().count,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'voters|candidates|blockchain|activityLogs');
  }
}

interface PendingWrite {
  ref: ReturnType<typeof doc>;
  data: Record<string, unknown>;
}

/**
 * Syncs non-secret election records from the live server overview into Firestore.
 * - Never writes raw passwords or biometric 128-dim float vectors to Firestore.
 * - Never writes giant base64 candidate image blobs to Firestore.
 * - Preserves immutable append-only guarantees for /blockchain and /activityLogs
 *   (only writes records not already stored).
 * - Preserves original createdBy/createdAt on updates to satisfy hardened rules.
 */
export async function syncOverviewToFirestore(
  overview: AdminOverviewData
): Promise<CloudSyncResult> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with your verified Google admin account first to sync to Firestore.');
  }

  const uid = user.uid;
  const writes: PendingWrite[] = [];

  // 1. Election state document (/elections/current)
  const electionRef = doc(db, 'elections', ELECTION_DOC_ID);
  let electionExisting: { createdBy?: string; createdAt?: unknown } | null = null;
  try {
    const snap = await getDoc(electionRef);
    if (snap.exists()) {
      electionExisting = snap.data() as { createdBy?: string; createdAt?: unknown };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `elections/${ELECTION_DOC_ID}`);
  }

  const electionStatus =
    overview.election.status === 'open' || overview.election.status === 'closed'
      ? overview.election.status
      : 'draft';

  writes.push({
    ref: electionRef,
    data: {
      name: clampStr(overview.election.name || 'Student council 2026', 120, 'Student council 2026'),
      status: electionStatus,
      startsAt: clampStr(overview.election.startsAt, 64),
      endsAt: clampStr(overview.election.endsAt, 64),
      totalVoters: Math.max(0, Math.min(100000, overview.voters.length)),
      totalCandidates: Math.max(0, Math.min(5000, overview.candidates.length)),
      totalBlocks: Math.max(0, Math.min(1000000, overview.blocks.length)),
      sourceUpdatedAt: clampStr(overview.updatedAt, 64),
      createdBy: electionExisting?.createdBy || uid,
      createdAt: electionExisting?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
  });

  // 2. Voters (/voters/{voterId}) — strictly PII-isolated, zero passwords/biometric floats
  for (let i = 0; i < overview.voters.length; i++) {
    const v = overview.voters[i];
    const id = sanitizeDocId(v.id, 'voter', i);
    const ref = doc(db, 'voters', id);
    const faculty: Faculty =
      v.faculty === 'BBA' || v.faculty === 'BHM' ? v.faculty : 'BIT';
    const status =
      v.status === 'verified' || v.status === 'deactivated' ? v.status : 'pending';
    const semester = Math.max(1, Math.min(8, Math.round(Number(v.semester) || 1)));
    const studentId = clampStr(v.studentId, 40, id).replace(/[^A-Za-z0-9_-]/g, '_');
    const fullName = clampStr(v.fullName, 120, 'Student');
    const email = clampStr(v.email, 160, 'unknown@invalid.local');
    const safeVoted = Array.isArray(v.votedRaceKeys)
      ? v.votedRaceKeys.filter((k) => typeof k === 'string').slice(0, 20)
      : [];

    let existingMeta: { createdBy?: string; createdAt?: unknown } | null = null;
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) existingMeta = snap.data() as { createdBy?: string; createdAt?: unknown };
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `voters/${id}`);
    }

    writes.push({
      ref,
      data: {
        studentId: studentId.length >= 3 ? studentId : `V_${id}`.slice(0, 40),
        fullName: fullName.length >= 2 ? fullName : 'Student',
        email: email.length >= 5 ? email : 'unknown@invalid.local',
        faculty,
        semester,
        status,
        faceEnrolled: Boolean(v.faceEnrolled),
        faceDescriptorHash: clampStr(v.faceDescriptorHash, 128),
        votedRaceKeys: safeVoted,
        createdBy: existingMeta?.createdBy || uid,
        createdAt: existingMeta?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  // 3. Candidates (/candidates/{candidateId}) — metadata + tallies (no base64 photos)
  for (let i = 0; i < overview.candidates.length; i++) {
    const c = overview.candidates[i];
    const id = sanitizeDocId(c.id, 'cand', i);
    const ref = doc(db, 'candidates', id);
    const faculty: Faculty =
      c.faculty === 'BBA' || c.faculty === 'BHM' ? c.faculty : 'BIT';
    const positionType: PositionType =
      c.positionType === 'Faculty representative, boy' ||
      c.positionType === 'Faculty representative, girl'
        ? c.positionType
        : 'Class representative';
    const semester =
      typeof c.semester === 'number' && Number.isFinite(c.semester)
        ? Math.max(0, Math.min(8, Math.round(c.semester)))
        : 0;
    const votes = Math.max(0, Math.min(100000, Math.round(Number(c.votes) || 0)));

    let existingMeta: { createdBy?: string; createdAt?: unknown } | null = null;
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) existingMeta = snap.data() as { createdBy?: string; createdAt?: unknown };
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `candidates/${id}`);
    }

    writes.push({
      ref,
      data: {
        name: clampStr(c.name, 120, 'Candidate'),
        faculty,
        positionType,
        semester,
        party: clampStr(c.party, 80),
        slogan: clampStr(c.slogan, 240),
        votes,
        createdBy: existingMeta?.createdBy || uid,
        createdAt: existingMeta?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  // 4. Immutable Blockchain blocks (/blockchain/{blockId}) — create-only if missing
  for (let i = 0; i < overview.blocks.length; i++) {
    const b = overview.blocks[i];
    if (!isValidHex64(b.hash) || !isValidHex64(b.previousHash)) continue;
    const id = sanitizeDocId(b.id || `block_${String(b.index).padStart(6, '0')}`, 'block', i);
    const ref = doc(db, 'blockchain', id);
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) continue; // Append-only immutable block already persisted
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `blockchain/${id}`);
    }
    writes.push({
      ref,
      data: {
        index: Math.max(0, Math.min(1000000, Math.round(Number(b.index) || 0))),
        timestampIso: clampStr(b.timestampIso, 64, new Date().toISOString()),
        raceKey: clampStr(b.raceKey, 128, 'GENESIS'),
        faculty: clampStr(b.faculty, 40, 'ALL'),
        positionType: clampStr(b.positionType, 64, 'GENESIS'),
        candidateId: clampStr(b.candidateId, 128, 'GENESIS'),
        voterCommitment: clampStr(b.voterCommitment, 128, '0'.repeat(16)),
        previousHash: b.previousHash,
        nonce: Math.max(0, Math.min(100000000, Math.round(Number(b.nonce) || 0))),
        hash: b.hash,
        createdBy: uid,
        createdAt: serverTimestamp(),
      },
    });
  }

  // 5. Immutable Activity Logs (/activityLogs/{logId}) — create-only for newest 50
  const recentLogs = overview.activityLog.slice(0, 50);
  for (let i = 0; i < recentLogs.length; i++) {
    const log = recentLogs[i];
    const id = sanitizeDocId(log.id, 'log', i);
    const ref = doc(db, 'activityLogs', id);
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) continue; // Already stored
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `activityLogs/${id}`);
    }
    writes.push({
      ref,
      data: {
        time: clampStr(log.time, 16, '00:00'),
        timestampIso: clampStr(log.timestampIso, 64, new Date().toISOString()),
        action: clampStr(log.action, 320, 'Election event'),
        createdBy: uid,
        createdAt: serverTimestamp(),
      },
    });
  }

  // Commit in safe Firestore batches (<= 400 ops each)
  const CHUNK_SIZE = 400;
  for (let start = 0; start < writes.length; start += CHUNK_SIZE) {
    const chunk = writes.slice(start, start + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.set(item.ref, item.data);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'batch_sync');
    }
  }

  const counts = await fetchCloudSnapshotCounts();
  return {
    syncedAtIso: new Date().toISOString(),
    writtenDocs: writes.length,
    counts,
  };
}
