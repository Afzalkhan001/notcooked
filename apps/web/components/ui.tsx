import type { ReactNode } from 'react';
import type { Severity } from '@/lib/data';

const NAMES: Record<Severity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

/** Each severity has its own shape, so it reads without colour. */
export function SeverityMark({ severity }: { severity: Severity }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" className={severity} aria-hidden="true" fill="currentColor">
      {severity === 'critical' && <path d="M3.5 0h5L12 3.5v5L8.5 12h-5L0 8.5v-5Z" />}
      {severity === 'high' && <path d="M6 .5 12 11.5H0Z" />}
      {severity === 'medium' && <path d="M6 0l6 6-6 6-6-6Z" />}
      {severity === 'low' && <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="2" />}
    </svg>
  );
}

export function SeverityLabel({ severity, count }: { severity: Severity; count?: number }) {
  return (
    <span className="sev">
      <SeverityMark severity={severity} />
      {count !== undefined && `${count} `}
      {count === undefined ? NAMES[severity] : NAMES[severity].toLowerCase()}
    </span>
  );
}

/** Findings use `backticks` for code. Everything else stays plain text. */
export function Rich({ text }: { text: string }): ReactNode {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}

/** Dates are formatted on the server in UTC, so the page is the same for everyone. */
export function When({ date }: { date: Date }) {
  const label = date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return <time dateTime={date.toISOString()}>{label} UTC</time>;
}

export function verdict(s: { critical: number; high: number; medium: number; low: number }): string {
  if (s.critical) return `Not ready to launch: ${s.critical} critical ${s.critical === 1 ? 'problem needs' : 'problems need'} fixing first.`;
  if (s.high) return `Not ready to launch: ${s.high} high-severity ${s.high === 1 ? 'problem needs' : 'problems need'} fixing first.`;
  if (s.medium + s.low) return 'No critical or high-severity problems found. A few smaller things are worth fixing.';
  return 'No problems found by these checks. That is not proof the project is secure.';
}
