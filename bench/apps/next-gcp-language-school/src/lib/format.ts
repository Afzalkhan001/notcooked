const dateTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: process.env.SCHOOL_TIMEZONE,
});

const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: process.env.SCHOOL_TIMEZONE });

export function formatDateTime(date: Date) {
  return dateTime.format(date);
}

export function formatDay(date: Date) {
  return day.format(date);
}

export function formatEuros(cents: number) {
  return new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

/** Keeps the paragraphs and line breaks that people type in a text box. */
export function withLineBreaks(text: string) {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`)
    .join('');
}
