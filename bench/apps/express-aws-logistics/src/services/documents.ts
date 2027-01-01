import { query, queryOne } from '../db';
import { config } from '../config';
import { HttpError } from '../lib/errors';
import { putObject } from '../lib/s3';

export const PROOF_KINDS = ['signature', 'doorstep', 'damage'] as const;
type ProofKind = (typeof PROOF_KINDS)[number];

interface ProofDocument {
  id: number;
  parcel_id: number;
  kind: ProofKind;
  s3_key: string;
  created_at: Date;
}

export async function saveProof(parcelId: number, kind: ProofKind, photo: Buffer): Promise<void> {
  const key = `proofs/${parcelId}/${kind}.jpg`;
  await putObject({ bucket: config.documentsBucket, key, body: photo, contentType: 'image/jpeg' });
  await query(
    `INSERT INTO documents (parcel_id, kind, s3_key) VALUES ($1, $2, $3)
     ON CONFLICT (parcel_id, kind) DO UPDATE SET s3_key = EXCLUDED.s3_key, created_at = now()`,
    [parcelId, kind, key],
  );
}

export async function listProofs(parcelId: number) {
  const documents = await query<ProofDocument>(
    'SELECT id, parcel_id, kind, s3_key, created_at FROM documents WHERE parcel_id = $1 ORDER BY id',
    [parcelId],
  );
  return documents.map((document) => ({
    id: document.id,
    kind: document.kind,
    takenAt: document.created_at,
    thumbnail: `/api/documents/thumb?path=${parcelId}/thumb-${document.kind}.jpg`,
  }));
}

export async function getOwnProof(senderId: number, documentId: number): Promise<ProofDocument> {
  const document = await queryOne<ProofDocument>(
    `SELECT d.id, d.parcel_id, d.kind, d.s3_key, d.created_at
     FROM documents d JOIN parcels p ON p.id = d.parcel_id
     WHERE d.id = $1 AND p.sender_id = $2`,
    [documentId, senderId],
  );
  if (!document) throw new HttpError(404, 'We cannot find this photo');
  return document;
}
