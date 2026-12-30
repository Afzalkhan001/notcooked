import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Firestore } from "firebase-admin/firestore";
import { HttpError } from "../errors.js";

/** Contracts and invoices of a job. The files live in S3, the list of them in Firestore. */
export class DocumentsService {
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
    private readonly db: Firestore,
  ) {}

  async add(jobId: string, uploadedBy: string, name: string) {
    const ref = this.db.collection(`jobs/${jobId}/documents`).doc();
    const key = `jobs/${jobId}/${ref.id}.pdf`;
    await ref.set({ name, key, uploadedBy, createdAt: new Date() });

    const uploadUrl = await getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: "application/pdf" }),
      { expiresIn: 300 },
    );
    return { id: ref.id, uploadUrl };
  }

  async link(jobId: string, documentId: string): Promise<string> {
    const doc = await this.db.doc(`jobs/${jobId}/documents/${documentId}`).get();
    if (!doc.exists) throw new HttpError(404, "Document not found");

    // Temporary link: S3 stops accepting it after five minutes.
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: doc.get("key") }), {
      expiresIn: 300,
    });
  }
}
