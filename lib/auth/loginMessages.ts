/**
 * AUTH-FR-012: what the rep reads when sign-in fails — plain words, never a
 * technical message ("Request failed with status code 500", "timeout of
 * 12000ms exceeded", a server error text…). Every error the sign-in throws on
 * purpose carries `friendly`; anything else becomes SOMETHING_WRONG.
 */
export const LOGIN_MESSAGES = {
  MISSING: 'Please enter your ID and password.',
  WRONG: 'Your ID or password is not correct. Please check them and try again.',
  LOCKED: 'Your account is locked. Please contact your manager or the IT team to unlock it.',
  NOT_FIELD_REP:
    'This ID is not set up for the e-Detailing app yet. Please contact your manager or the IT team.',
  SERVER: 'We could not sign you in right now because of a problem on our side. Please try again in a few minutes.',
  BLOCKED:
    'Your mobile network stopped the sign-in. Please switch between Wi-Fi and mobile data, then try again.',
  SLOW: 'Your internet is too slow to sign in right now. Please check your signal and try again.',
  OFFLINE_NO_MATCH:
    'You are offline, and this ID and password could not be checked on this phone. Please check them, or connect to the internet and try again.',
  SOMETHING_WRONG: 'Something went wrong while signing you in. Please try again.',
} as const;

export type FriendlyError = Error & { friendly: true; isNetworkError?: boolean };

/** An error whose message is safe to show the rep as it is. */
export function friendlyError(message: string, extra: { isNetworkError?: boolean } = {}): FriendlyError {
  return Object.assign(new Error(message), { friendly: true as const }, extra);
}

/** The message to show for anything sign-in threw. */
export function loginErrorMessage(error: unknown): string {
  return (error as Partial<FriendlyError>)?.friendly && error instanceof Error
    ? error.message
    : LOGIN_MESSAGES.SOMETHING_WRONG;
}

/**
 * The friendly error for a `POST /auth/login` that got an HTTP answer. The
 * server's own words are used only for the timed lock, which already reads
 * plainly ("Too many failed sign-in attempts. Try again in 5 minutes.").
 */
export function loginResponseError(status: number | undefined, serverMessage: unknown): FriendlyError {
  const text = typeof serverMessage === 'string' ? serverMessage : '';
  if (status === 400) return friendlyError(LOGIN_MESSAGES.MISSING);
  if (status === 401) return friendlyError(LOGIN_MESSAGES.WRONG);
  if (status === 403) {
    if (/too many failed sign-in attempts/i.test(text)) return friendlyError(text);
    return friendlyError(LOGIN_MESSAGES.LOCKED);
  }
  if (status != null && status >= 500) return friendlyError(LOGIN_MESSAGES.SERVER);
  // Any other status (e.g. 410) with no message of ours: something between the
  // phone and the server answered, typically a mobile network's proxy.
  return friendlyError(text ? LOGIN_MESSAGES.SERVER : LOGIN_MESSAGES.BLOCKED);
}
