"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_THRESHOLD = void 0;
exports.base64ToBytes = base64ToBytes;
exports.rgbaToInput = rgbaToInput;
exports.jpegToInput = jpegToInput;
exports.cardProbability = cardProbability;
exports.toResult = toResult;
exports.resizeCropPlan = resizeCropPlan;
// Platform-free logic: JPEG bytes -> model input, model output -> verdict.
// Shared by the React Native entry (index.ts) and the Node test.
const jpeg_js_1 = __importDefault(require("jpeg-js"));
exports.DEFAULT_THRESHOLD = 0.5;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
    const t = new Uint8Array(256);
    for (let i = 0; i < B64.length; i++)
        t[B64.charCodeAt(i)] = i;
    return t;
})();
function base64ToBytes(b64) {
    const clean = b64.replace(/^data:[^,]*,/, '').replace(/[^A-Za-z0-9+/]/g, '');
    const len = Math.floor((clean.length * 3) / 4);
    const out = new Uint8Array(len);
    let o = 0;
    for (let i = 0; i < clean.length; i += 4) {
        const a = B64_LOOKUP[clean.charCodeAt(i)];
        const b = B64_LOOKUP[clean.charCodeAt(i + 1)];
        const c = B64_LOOKUP[clean.charCodeAt(i + 2)];
        const d = B64_LOOKUP[clean.charCodeAt(i + 3)];
        const n = (a << 18) | (b << 12) | (c << 6) | d;
        if (o < len)
            out[o++] = (n >> 16) & 255;
        if (i + 2 < clean.length && o < len)
            out[o++] = (n >> 8) & 255;
        if (i + 3 < clean.length && o < len)
            out[o++] = n & 255;
    }
    return out.subarray(0, o);
}
/** RGBA pixels of a size x size image -> CLIP-normalised CHW floats. */
function rgbaToInput(data, cfg) {
    const size = cfg.image_size;
    const plane = size * size;
    const out = new Float32Array(3 * plane);
    for (let p = 0; p < plane; p++) {
        for (let c = 0; c < 3; c++) {
            out[c * plane + p] = (data[p * 4 + c] / 255 - cfg.mean[c]) / cfg.std[c];
        }
    }
    return out;
}
/** Decode a JPEG that is already size x size and return CLIP-normalised CHW floats. */
function jpegToInput(bytes, cfg) {
    const img = jpeg_js_1.default.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const size = cfg.image_size;
    if (img.width !== size || img.height !== size) {
        throw new Error(`expected ${size}x${size} image, got ${img.width}x${img.height}`);
    }
    return rgbaToInput(img.data, cfg);
}
/** Image embedding (normalised) -> probability that it is a visiting card. */
function cardProbability(embedding, cfg) {
    const logits = cfg.embeddings.map((row) => {
        let s = 0;
        for (let i = 0; i < row.length; i++)
            s += row[i] * embedding[i];
        return s * cfg.logit_scale;
    });
    const max = Math.max(...logits);
    const exps = logits.map((l) => Math.exp(l - max));
    const total = exps.reduce((a, b) => a + b, 0);
    let card = 0;
    for (let i = 0; i < cfg.num_card_prompts; i++)
        card += exps[i];
    return card / total;
}
function toResult(prob, threshold) {
    const confidence = Math.round(prob * 100) / 100;
    return { isVisitingCard: prob >= threshold, confidence };
}
/** Resize plan that matches CLIP: shortest side -> size, then centre crop size x size. */
function resizeCropPlan(width, height, size) {
    const scale = size / Math.min(width, height);
    const w = Math.max(size, Math.round(width * scale));
    const h = Math.max(size, Math.round(height * scale));
    return {
        resize: { width: w, height: h },
        crop: { originX: Math.floor((w - size) / 2), originY: Math.floor((h - size) / 2), width: size, height: size },
    };
}
