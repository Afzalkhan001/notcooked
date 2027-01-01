import { createHash } from 'node:crypto';
import { PageSizes, PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export type CertificateText = { code: string; name: string; language: string; level: string; issuedAt: Date };

const INK = rgb(0.11, 0.17, 0.2);
const ACCENT = rgb(0.04, 0.43, 0.46);

export async function drawCertificate({ code, name, language, level, issuedAt }: CertificateText) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PageSizes.A4[1], PageSizes.A4[0]]);
  const title = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const text = await pdf.embedFont(StandardFonts.Helvetica);

  page.drawText('Tidewater Language School', { x: 70, y: 480, size: 20, font: text, color: ACCENT });
  page.drawText(name, { x: 70, y: 380, size: 44, font: title, color: INK });
  page.drawText(`has completed level ${level} in ${language}`, { x: 70, y: 335, size: 20, font: text, color: INK });
  page.drawText(`Porto, ${issuedAt.toISOString().slice(0, 10)}`, { x: 70, y: 130, size: 14, font: text, color: INK });
  page.drawText(`Check this certificate at tidewater-school.example/certificates/${code}`, {
    x: 70,
    y: 70,
    size: 11,
    font: text,
    color: INK,
  });
  return Buffer.from(await pdf.save());
}

/** Prints a short fingerprint of the file in the corner, as on the paper certificates. */
export async function addSeal(source: Buffer, code: string) {
  const fingerprint = createHash('sha256').update(source).digest('hex').slice(0, 12);
  const pdf = await PDFDocument.load(source);
  const font = await pdf.embedFont(StandardFonts.Courier);
  const page = pdf.getPage(0);

  page.drawCircle({ x: 740, y: 110, size: 38, borderColor: ACCENT, borderWidth: 2 });
  page.drawText(fingerprint, { x: 697, y: 55, size: 11, font, color: ACCENT });
  pdf.setSubject(`Certificate ${code}`);
  return Buffer.from(await pdf.save());
}
