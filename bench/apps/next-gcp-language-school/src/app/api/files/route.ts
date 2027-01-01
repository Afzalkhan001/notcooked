import { NextResponse, type NextRequest } from 'next/server';
import { currentUser } from '@/lib/session';
import { studentFiles } from '@/lib/storage';

const LINK_MINUTES = 10;

/** Opens a worksheet in the browser instead of saving it. */
export async function GET(request: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 });

  const name = request.nextUrl.searchParams.get('name');
  if (!name) return NextResponse.json({ error: 'Which file do you need?' }, { status: 400 });

  const [url] = await studentFiles().file(name).getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: Date.now() + LINK_MINUTES * 60 * 1000,
    responseDisposition: 'inline',
  });
  return NextResponse.redirect(url);
}
