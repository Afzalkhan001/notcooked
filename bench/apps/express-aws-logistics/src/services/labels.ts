import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Parcel } from './parcels';

const run = promisify(execFile);

export async function barcodeLabel(parcel: Parcel): Promise<Buffer> {
  const data = `${parcel.tracking_code}|${parcel.recipient_city}`;
  const { stdout } = await run(
    'zint',
    ['--direct', '--filetype=PNG', '--barcode=QRCODE', '--scale=4', `--data=${data}`],
    { encoding: 'buffer', timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
  );
  return stdout;
}
