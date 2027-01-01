import path from "node:path";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { S3Event } from "aws-lambda";
import sharp from "sharp";
import { s3 } from "../lib/aws";
import { changeEvent } from "../services/events";

const SIZES = { card: 480, banner: 1600 };

export const resize = async (event: S3Event): Promise<void> => {
  for (const record of event.Records) {
    const bucket = record.s3.bucket.name;
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, " "));
    const folder = path.posix.dirname(key);

    const original = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!original.Body) continue;
    const image = sharp(await original.Body.transformToByteArray()).rotate();

    for (const [name, width] of Object.entries(SIZES)) {
      const resized = {
        Bucket: bucket,
        Key: `${folder}/${name}.jpg`,
        Body: await image.clone().resize({ width, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer(),
        ContentType: "image/jpeg",
        CacheControl: "public, max-age=3600",
      };
      await s3.send(new PutObjectCommand(resized));
    }

    await changeEvent(path.posix.basename(folder), { posterFolder: folder });
  }
};
