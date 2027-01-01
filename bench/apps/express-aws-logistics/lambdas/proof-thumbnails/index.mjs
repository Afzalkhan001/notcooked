import { posix as path } from 'node:path';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';

const s3 = new S3Client({});

function thumbnailKey(key) {
  return path.join(path.dirname(key), `thumb-${path.basename(key)}`);
}

async function makeThumbnail(bucket, key) {
  const original = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const photo = Buffer.from(await original.Body.transformToByteArray());
  const thumbnail = await sharp(photo)
    .rotate()
    .resize({ width: 320, withoutEnlargement: true })
    .jpeg({ quality: 72 })
    .toBuffer();

  const target = { Bucket: bucket, Key: thumbnailKey(key) };
  await s3.send(new PutObjectCommand({ ...target, Body: thumbnail, ContentType: 'image/jpeg' }));
  return target.Key;
}

export async function handler(event) {
  for (const record of event.Records) {
    const bucket = record.s3.bucket.name;
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const saved = await makeThumbnail(bucket, key);
    console.log(`Made ${saved} from ${key}`);
  }
}
