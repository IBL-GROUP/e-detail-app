import { VisitingCardResult } from './core';
export type { VisitingCardResult } from './core';
/** Where the ONNX Runtime Web files are served (must end with '/'). Default '/ort/'. */
export declare function setVisitingCardWebRuntimePath(path: string): void;
export declare function preloadVisitingCardModel(): Promise<void>;
export interface CheckOptions {
    threshold?: number;
}
export declare function checkVisitingCard(uri: string, options?: CheckOptions): Promise<VisitingCardResult>;
