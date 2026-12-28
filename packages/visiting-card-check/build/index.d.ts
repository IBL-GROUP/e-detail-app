import { VisitingCardResult } from './core';
export type { VisitingCardResult } from './core';
/** Web only (no-op on native): where the ONNX Runtime Web files are served. */
export declare function setVisitingCardWebRuntimePath(_path: string): void;
/** Optional: load the model early (e.g. when the capture screen opens) so the first check is instant. */
export declare function preloadVisitingCardModel(): Promise<void>;
export interface CheckOptions {
    /** Minimum confidence to count as a visiting card. Default 0.5. */
    threshold?: number;
}
/**
 * Check whether a photo is a visiting card.
 * @param uri local image URI, e.g. the `uri` returned by expo-image-picker.
 * @returns `{ isVisitingCard, confidence }`. If the check itself fails, returns
 *          `{ isVisitingCard: true, confidence: 0, error }` so field users are never blocked by a bug.
 */
export declare function checkVisitingCard(uri: string, options?: CheckOptions): Promise<VisitingCardResult>;
