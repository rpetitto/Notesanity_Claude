/**
 * Students under 13 need a parent's permission before anything they do is
 * saved (`lib/parents.ts` in the worker). We ask for the month and year they
 * were born, keep only which side of 13 they were on and when they said so,
 * and never store, log or pass on the date itself.
 */

export const MIN_AGE = 13;
/** How long a parent has to answer. After that everything about the child is deleted. */
export const DAYS_TO_ANSWER = 14;

/** Is somebody born that month surely old enough? With no day to go on, the month they turn 13 still counts as 12. */
export const oldEnough = (year: number, month: number, at = new Date()) =>
  (at.getUTCFullYear() - year) * 12 + (at.getUTCMonth() + 1 - month) > MIN_AGE * 12;

export const isBirthMonth = (year: unknown, month: unknown, at = new Date()): boolean => {
  if (!Number.isInteger(year) || !Number.isInteger(month)) return false;
  const y = year as number, m = month as number, thisYear = at.getUTCFullYear();
  return m >= 1 && m <= 12 && y >= 1900 && (y < thisYear || (y === thisYear && m <= at.getUTCMonth() + 1));
};
