export interface FollowUpState {
  initialSentAt: string;
  now: string;
  optedOut: boolean;
  replied: boolean;
  cancelled: boolean;
  completedDays: readonly number[];
  lastFollowUpSentAt?: string;
}

/** Draft planning only; never authorizes transport or bypasses approval. */
export function nextFollowUpDay(state: FollowUpState): 3 | 7 | null {
  if (state.optedOut || state.replied || state.cancelled) return null;
  const initial = Date.parse(state.initialSentAt);
  const now = Date.parse(state.now);
  if (!Number.isFinite(initial) || !Number.isFinite(now) || now < initial) return null;
  const day = 86400000;
  if (!state.completedDays.includes(3)) return now - initial >= 3 * day ? 3 : null;
  if (state.completedDays.includes(7)) return null;
  const previous = Date.parse(state.lastFollowUpSentAt ?? "");
  if (!Number.isFinite(previous) || previous < initial + 3 * day) return null;
  return now - initial >= 7 * day && now - previous >= 4 * day ? 7 : null;
}
