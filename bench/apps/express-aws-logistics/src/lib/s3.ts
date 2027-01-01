import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';

const s3 = new S3Client({ region: config.awsRegion });

interface Upload {
  bucket: string;
  key: string;
  body: Buffer;
  contentType: string;
}

export async function putObject({ bucket, key, body, contentType }: Upload): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
}

export function signDownload(key: string): Promise<string> {
  const command = new GetObjectCommand({ Bucket: config.documentsBucket, Key: key });
  return getSignedUrl(s3, command, { expiresIn: 300 });
}
