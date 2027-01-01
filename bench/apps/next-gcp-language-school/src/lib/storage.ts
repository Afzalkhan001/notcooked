import { randomUUID } from 'node:crypto';
import { Storage, type Bucket } from '@google-cloud/storage';
import { requireEnv } from '@/lib/env';

const storage = new Storage();
const LINK_MINUTES = 15;

const HOMEWORK_TYPES: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

export function studentFiles() {
  return storage.bucket(requireEnv('STUDENT_FILES_BUCKET'));
}

export function isHomeworkType(type: string) {
  return type in HOMEWORK_TYPES;
}

export async function saveHomework(userId: string, file: File) {
  const key = `homework/${userId}/${randomUUID()}${HOMEWORK_TYPES[file.type]}`;
  await studentFiles()
    .file(key)
    .save(Buffer.from(await file.arrayBuffer()), {
      contentType: file.type,
      resumable: false,
      public: true,
      metadata: { cacheControl: 'private, max-age=0' },
    });
  return key;
}

async function downloadLink(bucket: Bucket, key: string) {
  const [url] = await bucket.file(key).getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: Date.now() + LINK_MINUTES * 60 * 1000,
  });
  return url;
}

export function homeworkLink(key: string) {
  return downloadLink(studentFiles(), key);
}

export function recordingLink(key: string) {
  return downloadLink(storage.bucket(requireEnv('RECORDINGS_BUCKET')), key);
}

export function certificateLink(code: string) {
  return downloadLink(storage.bucket(requireEnv('CERTIFICATES_BUCKET')), `${code}.pdf`);
}
