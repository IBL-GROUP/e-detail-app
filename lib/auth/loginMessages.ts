/**
 * AUTH-FR-012: what the rep reads when sign-in fails — plain words, never a
 * technical message ("Request failed with status code 500", "timeout of
 * 12000ms exceeded", a server error text…). Every error the sign-in throws on
 * purpose carries `friendly`; anything else becomes SOMETHING_WRONG.
 */
export const LOGIN_MESSAGES = {
  MISSING: 'Please enter your ID and password.',
  WRONG: 'Your ID or password is not correct. Please check them and try again.',
  NOT_FIELD_REP:
    'ID not found. Please contact your manager or the IT team.',
  SERVER: 'We could not sign you in right now. Please try again in a few minutes.',
  WEAK_NETWORK:
    'Your internet connection is weak. Please move to a place with better signal, or switch between Wi-Fi and mobile data, then try again.',
  /** AUTH-FR-015: weak connection and nothing on this tablet to check the ID against offline. */
  WEAK_FIRST_SIGN_IN:
    'Your internet connection is weak or unstable. Signing in for the first time on this tablet needs internet, so please move to a place with better signal, or switch between Wi-Fi and mobile data, then try again.',
  NO_NETWORK: 'No internet connection. Please turn on mobile data or Wi-Fi and try again.',
  SOMETHING_WRONG: 'Something went wrong. Please try again.',
} as const;

/**
 * `rejected`: the server answered that these credentials will not do (wrong
 * password, no such account, not a field rep). Only that may end an offline
 * session (AUTH-FR-004); any other failure is the server or the network.
 */
export type FriendlyError = Error & { friendly: true; isNetworkError?: boolean; rejected?: boolean };

/** An error whose message is safe to show the rep as it is. */
export function friendlyError(message: string, extra: { isNetworkError?: boolean; rejected?: boolean } = {}): FriendlyError {
  return Object.assign(new Error(message), { friendly: true as const }, extra);
}

/** The message to show for anything sign-in threw. */
export function loginErrorMessage(error: unknown): string {
  return (error as Partial<FriendlyError>)?.friendly && error instanceof Error
    ? error.message
    : LOGIN_MESSAGES.SOMETHING_WRONG;
}

/**
 * The friendly error for a `POST /auth/login` that got an HTTP answer.
 *
 * Our server always answers with its own JSON message. An answer without one
 * came from between the phone and the server — on a weak signal the mobile
 * network's proxy refuses the request itself (often a 403 or 410) — so it is a
 * network problem. Accounts are never locked (user, 9 Dec 2026), so no
 * message here ever says "locked".
 */
export function loginResponseError(status: number | undefined, serverMessage: unknown): FriendlyError {
  const fromOurServer = typeof serverMessage === 'string' && serverMessage.trim() !== '';
  // 5xx with no message of ours: our gateway answering for a backend that is
  // down — our side, not the rep's signal.
  if (!fromOurServer) {
    // A proxy's refusal is the signal, not the account: treated as no answer,
    // so sign-in can go offline (AUTH-FR-015).
    return status != null && status >= 500
      ? friendlyError(LOGIN_MESSAGES.SERVER)
      : friendlyError(LOGIN_MESSAGES.WEAK_NETWORK, { isNetworkError: true });
  }
  if (status === 400) return friendlyError(LOGIN_MESSAGES.MISSING);
  if (status === 401) return friendlyError(LOGIN_MESSAGES.WRONG);
  return friendlyError(LOGIN_MESSAGES.SERVER);
}
