# Security Specification — Balmiki Lincoln College E-Voting System

## 1. Data Invariants
1. A voter record (`/voters/{voterId}`) contains PII (`collegeEmail`, `fullName`, `passwordHash`) and may only be read by verified Admins or the matched verified owner (`collegeEmail == request.auth.token.email`).
2. Only verified Admins (`editormanoj9988@gmail.com` with `email_verified == true` or listed in `/admins/{uid}`) may create, edit, or delete faculty-wise polls (`/polls/{pollId}`) or register/manage voter credentials (`/voters/{voterId}`).
3. Draft polls are hidden from public list queries; only `open` and `closed` polls are publicly listed.
4. Blockchain ledger blocks (`/blockchain/{blockId}`) are strictly append-only (`allow update, delete: if false;`) and store only anonymized SHA-256 `voterCommitment` hashes (zero PII).
5. Every document ID must satisfy `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
6. Every `createdAt` field equals `request.time` and is immutable after creation. Every `updatedAt` field equals `request.time`.
7. Plaintext passwords are never stored in Firestore or server memory; passwords are hashed via `scrypt` with per-voter random salt.

## 2. The "Dirty Dozen" Payloads (All Must Return `PERMISSION_DENIED`)
1. Unauthenticated `create` on `/polls/poll_fake` with valid poll fields.
2. Unverified-email spoof admin (`email: editormanoj9988@gmail.com`, `email_verified: false`) attempting `create` on `/polls/poll_spoof`.
3. Student user attempting `create` on `/admins/{ownUid}` to self-escalate privileges.
4. Non-admin authenticated user calling `get` on `/voters/other_voter_01` (PII exfiltration).
5. Non-admin authenticated user calling `list` on `/voters` without matching `collegeEmail` filter.
6. Admin creating a `/polls/poll_shadow` with extra ghost field `isVerified: true` (blocked by `hasOnly`).
7. Admin creating a `/polls/poll_bad_time` with client-forged `createdAt` != `request.time`.
8. Non-admin attempting `update` on `/blockchain/block_000001` to tamper with a recorded vote.
9. Admin attempting `delete` on `/blockchain/block_000000` (genesis block deletion must fail).
10. Admin creating a `/voters/voter_oversized` with a 1500-char ID string (ID poisoning guard).
11. Voter updating own `/voters/v1` document to overwrite `status: "active"` or `passwordHash` (blocked by `affectedKeys().hasOnly(...)`).
12. Admin creating a `/polls/poll_array_flood` with 25 candidates (`candidates.size() > 10`).
