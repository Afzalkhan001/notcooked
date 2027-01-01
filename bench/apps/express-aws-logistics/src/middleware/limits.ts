import rateLimit from 'express-rate-limit';

function limit(minutes: number, max: number, message: string) {
  return rateLimit({
    windowMs: minutes * 60_000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message },
  });
}

export const signInLimit = limit(15, 10, 'Too many attempts, please wait a few minutes');
export const codeLimit = limit(60, 5, 'Too many requests, please try again in an hour');
export const lookupLimit = limit(1, 60, 'Too many requests, please slow down');
