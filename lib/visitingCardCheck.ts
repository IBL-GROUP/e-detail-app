import * as Sentry from '@sentry/react-native';
import { checkVisitingCard, preloadVisitingCardModel } from '@iblgroup/visiting-card-check';

/**
 * DINFO-FR-019 / DINFO-BR-020: is this photo a visiting card? Checked on the
 * phone, offline, by the model in packages/visiting-card-check.
 *
 * `accepted` is what the picker acts on. A check that fails (model not loaded,
 * unreadable image) accepts the photo, so a fault never stops a rep, and the
 * error is logged.
 */

/** DINFO-BR-020: a photo counts as a visiting card at this confidence or above. */
export const VISITING_CARD_THRESHOLD = 0.5;

export interface CardCheck {
  accepted: boolean;
  confidence: number;
}

export async function checkCardPhoto(uri: string): Promise<CardCheck> {
  const result = await checkVisitingCard(uri, { threshold: VISITING_CARD_THRESHOLD });
  if (result.error) {
    console.warn('[visiting-card] check failed, photo accepted', result.error);
    try {
      Sentry.captureMessage(`visiting-card check failed: ${result.error}`, 'warning');
    } catch {
      // never let reporting break the capture
    }
    return { accepted: true, confidence: 0 };
  }
  return { accepted: result.isVisitingCard, confidence: result.confidence };
}

/** Load the model early (when the form opens) so the first check is quick. */
export function preloadCardCheck(): void {
  preloadVisitingCardModel().catch((error) => {
    console.warn('[visiting-card] model preload failed', error);
  });
}
