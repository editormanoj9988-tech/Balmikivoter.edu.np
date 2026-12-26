export type Faculty = 'BIT' | 'BBA' | 'BHM';

export const FACULTIES: Faculty[] = ['BIT', 'BBA', 'BHM'];

export const FACULTY_MAX_SEMESTER: Record<Faculty, number> = {
  BIT: 7,
  BBA: 8,
  BHM: 6,
};

export type PositionType =
  | 'Class representative'
  | 'Faculty representative, boy'
  | 'Faculty representative, girl';

export const POSITION_TYPES: PositionType[] = [
  'Class representative',
  'Faculty representative, boy',
  'Faculty representative, girl',
];

export interface ElectionConfig {
  name: string;
  startsAt: string;
  endsAt: string;
  status: 'draft' | 'open' | 'closed';
  updatedAt: string;
}

export interface ElectionPosition {
  id: string;
  title: string;
  seats: string;
  positionType: PositionType;
  faculties: Faculty[];
  minSemester?: number;
  maxSemester?: number;
  status: 'open' | 'closed';
}

export interface CandidateRecord {
  id: string;
  name: string;
  faculty: Faculty;
  positionType: PositionType;
  semester: number | null; // Used when positionType === 'Class representative'
  photoUrl: string;
  party?: string;
  slogan?: string;
  votes: number;
  createdAt: string;
}

export interface SafeVoter {
  id: string;
  studentId: string;
  fullName: string;
  email: string;
  faculty: Faculty;
  semester: number;
  status: 'verified' | 'pending' | 'deactivated';
  faceEnrolled: boolean;
  faceDescriptorHash: string;
  votedRaceKeys: string[];
  createdAt: string;
}

export interface IssuedCredentialSlip {
  studentId: string;
  fullName: string;
  email: string;
  faculty: Faculty;
  semester: number;
  temporaryPassword: string;
  issuedAt: string;
}

export interface ActivityLogEntry {
  id: string;
  time: string;
  timestampIso: string;
  action: string;
}

export interface ElectionBlock {
  id: string;
  index: number;
  timestampIso: string;
  raceKey: string;
  faculty: string;
  positionType: string;
  candidateId: string;
  voterCommitment: string;
  previousHash: string;
  nonce: number;
  hash: string;
}

export interface ChainVerificationResult {
  valid: boolean;
  totalBlocks: number;
  brokenAtIndex: number | null;
  reason: string | null;
  difficultyPrefix: string;
  verifiedAt: string;
}

export interface PublicElectionState {
  election: ElectionConfig;
  positions: ElectionPosition[];
  totalRegisteredVoters: number;
  totalVotesCast: number;
  blocks: ElectionBlock[];
  updatedAt: string;
}

export interface PublicCandidateResult {
  name: string;
  party?: string;
  votes: number;
  percentage: number;
}

export interface PublicRaceResult {
  raceKey: string;
  title: string;
  faculty: Faculty;
  positionType: PositionType;
  semester: number | null;
  totalVotes: number;
  candidates: PublicCandidateResult[];
}

export interface PublicResultsSnapshot {
  election: {
    name: string;
    status: 'draft' | 'open' | 'closed';
    startsAt: string;
    endsAt: string;
  };
  totalRegisteredVoters: number;
  uniqueVotersVoted: number;
  totalBallotsCast: number;
  turnoutPercent: number;
  registeredByFaculty: Record<Faculty, number>;
  ballotsByFaculty: Record<Faculty, number>;
  races: PublicRaceResult[];
  updatedAt: string;
}

export interface AdminOverviewData {
  adminUsername: string;
  election: ElectionConfig;
  positions: ElectionPosition[];
  voters: SafeVoter[];
  candidates: CandidateRecord[];
  activityLog: ActivityLogEntry[];
  blocks: ElectionBlock[];
  smtpConfigured: boolean;
  smtpStatus?: {
    configured: boolean;
    hasHost: boolean;
    hasUser: boolean;
    hasPass: boolean;
    hasValidFrom: boolean;
    port: number;
  };
  envCredentialsManaged?: boolean;
  updatedAt: string;
}

export interface EligibleRace {
  raceKey: string;
  title: string;
  positionType: PositionType;
  faculty: Faculty;
  semester: number | null;
  voted: boolean;
  status: 'open' | 'closed';
  candidates: Array<{
    id: string;
    name: string;
    faculty: Faculty;
    positionType: PositionType;
    semester: number | null;
    photoUrl: string;
    party?: string;
    slogan?: string;
    badge: string;
  }>;
}

export interface VoterSession {
  token: string;
  voter: SafeVoter;
  expiresAt: string;
}

export interface VoteReceipt {
  blockIndex: number;
  blockHash: string;
  previousHash: string;
  nonce: number;
  voterCommitment: string;
  timestampIso: string;
  raceTitle: string;
  positionType: PositionType;
}
