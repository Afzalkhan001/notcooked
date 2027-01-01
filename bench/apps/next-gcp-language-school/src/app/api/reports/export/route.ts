import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db';

const COLUMNS = ['name', 'email', 'credits', 'lessons', 'paid (EUR)'];

/** Spreadsheets run cells that start with these signs as a formula. */
function cell(value: string | number) {
  const text = String(value);
  const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  const role = request.cookies.get('tw_role')?.value;
  if (role !== 'STAFF') {
    return NextResponse.json({ error: 'Only the office can download this list.' }, { status: 403 });
  }

  const students = await prisma.user.findMany({
    where: { role: 'STUDENT' },
    orderBy: { name: 'asc' },
    select: {
      name: true,
      email: true,
      credits: true,
      _count: { select: { bookings: true } },
      purchases: { where: { status: 'PAID' }, select: { amountCents: true } },
    },
  });

  const rows = students.map((student) => {
    const paid = student.purchases.reduce((sum, purchase) => sum + purchase.amountCents, 0);
    return [student.name, student.email, student.credits, student._count.bookings, (paid / 100).toFixed(2)];
  });
  const csv = [COLUMNS, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');

  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="students.csv"',
      'Cache-Control': 'no-store',
    },
  });
}
