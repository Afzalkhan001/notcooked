import { cloudEvent, http } from '@google-cloud/functions-framework';
import { Storage } from '@google-cloud/storage';
import { addSeal, drawCertificate, type CertificateText } from './pdf';

const CODE = /^TW-[0-9A-F]{16}$/;
const PDF = { contentType: 'application/pdf', resumable: false };

const bucket = new Storage().bucket(process.env.CERTIFICATES_BUCKET ?? 'tidewater-certificates');

function readText(body: unknown): CertificateText | null {
  const { code, name, language, level, issuedAt } = (body ?? {}) as Record<string, unknown>;
  const fields = [code, name, language, level, issuedAt];
  if (!fields.every((value): value is string => typeof value === 'string' && value.length < 120)) return null;
  const [codeText, nameText, languageText, levelText, issuedText] = fields;
  const issued = new Date(issuedText);
  if (!CODE.test(codeText) || Number.isNaN(issued.getTime())) return null;
  return { code: codeText, name: nameText, language: languageText, level: levelText, issuedAt: issued };
}

http('renderCertificate', async (req, res) => {
  const text = req.method === 'POST' ? readText(req.body) : null;
  if (!text) {
    res.status(400).json({ error: 'The certificate needs a code, a name, a language, a level and a date.' });
    return;
  }

  const pdf = await drawCertificate(text);
  await bucket.file(`${text.code}.pdf`).save(pdf, PDF);
  res.status(201).json({ code: text.code });
});

cloudEvent<{ name: string; bucket: string }>('sealCertificate', async (event) => {
  const name = event.data?.name;
  if (!name?.endsWith('.pdf')) return;

  const file = bucket.file(name);
  const [pdf] = await file.download();
  const sealed = await addSeal(pdf, name.replace('.pdf', ''));
  await file.save(sealed, PDF);
  console.log(`Sealed ${name}`);
});
