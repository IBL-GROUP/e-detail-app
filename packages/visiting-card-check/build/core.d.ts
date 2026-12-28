export interface ModelConfig {
    model: string;
    image_size: number;
    mean: number[];
    std: number[];
    logit_scale: number;
    num_card_prompts: number;
    prompts: string[];
    embeddings: number[][];
}
export interface VisitingCardResult {
    /** true when the photo looks like a visiting card (confidence >= threshold). */
    isVisitingCard: boolean;
    /** 0..1, how sure the model is that the photo is a visiting card. */
    confidence: number;
    /** Set only if the check itself failed (see README: the photo is then accepted). */
    error?: string;
}
export declare const DEFAULT_THRESHOLD = 0.5;
export declare function base64ToBytes(b64: string): Uint8Array;
/** RGBA pixels of a size x size image -> CLIP-normalised CHW floats. */
export declare function rgbaToInput(data: ArrayLike<number>, cfg: ModelConfig): Float32Array;
/** Decode a JPEG that is already size x size and return CLIP-normalised CHW floats. */
export declare function jpegToInput(bytes: Uint8Array, cfg: ModelConfig): Float32Array;
/** Image embedding (normalised) -> probability that it is a visiting card. */
export declare function cardProbability(embedding: ArrayLike<number>, cfg: ModelConfig): number;
export declare function toResult(prob: number, threshold: number): VisitingCardResult;
/** Resize plan that matches CLIP: shortest side -> size, then centre crop size x size. */
export declare function resizeCropPlan(width: number, height: number, size: number): {
    resize: {
        width: number;
        height: number;
    };
    crop: {
        originX: number;
        originY: number;
        width: number;
        height: number;
    };
};
