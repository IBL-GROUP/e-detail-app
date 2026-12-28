"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setVisitingCardWebRuntimePath = setVisitingCardWebRuntimePath;
exports.preloadVisitingCardModel = preloadVisitingCardModel;
exports.checkVisitingCard = checkVisitingCard;
// Web entry (Expo web / browser). Same API as the native entry.
// Uses ONNX Runtime Web (wasm-only build) served by the app itself, and a canvas
// for resize + crop. The app must serve these three files from `public/ort/`
// (copy them from node_modules/onnxruntime-web/dist, version 1.24.3):
//   ort.wasm.min.js, ort-wasm-simd-threaded.mjs, ort-wasm-simd-threaded.wasm
// Another location can be set with setVisitingCardWebRuntimePath().
const expo_asset_1 = require("expo-asset");
const core_1 = require("./core");
let ORT_BASE = '/ort/';
/** Where the ONNX Runtime Web files are served (must end with '/'). Default '/ort/'. */
function setVisitingCardWebRuntimePath(path) {
    ORT_BASE = path.endsWith('/') ? path : `${path}/`;
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const config = require('../assets/model-config.json');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MODEL_ASSET = require('../assets/visiting-card-model.zip');
let sessionPromise = null;
function loadOrt() {
    if (window.ort)
        return Promise.resolve(window.ort);
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = `${ORT_BASE}ort.wasm.min.js`;
        s.async = true;
        s.onload = () => (window.ort ? resolve(window.ort) : reject(new Error('onnxruntime-web did not load')));
        s.onerror = () => reject(new Error(`could not load ${ORT_BASE}ort.wasm.min.js`));
        document.head.appendChild(s);
    });
}
function getSession() {
    if (!sessionPromise) {
        sessionPromise = (async () => {
            const ort = await loadOrt();
            ort.env.wasm.wasmPaths = ORT_BASE;
            ort.env.wasm.numThreads = 1; // no cross-origin isolation needed
            const asset = expo_asset_1.Asset.fromModule(MODEL_ASSET);
            const res = await fetch(asset.uri);
            if (!res.ok)
                throw new Error(`model download failed (${res.status})`);
            const bytes = new Uint8Array(await res.arrayBuffer());
            return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
        })().catch((e) => {
            sessionPromise = null;
            throw e;
        });
    }
    return sessionPromise;
}
function loadImage(uri) {
    return new Promise((resolve, reject) => {
        const img = new window.Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image could not be read'));
        img.src = uri;
    });
}
async function preloadVisitingCardModel() {
    await getSession();
}
async function checkVisitingCard(uri, options = {}) {
    var _a;
    const threshold = (_a = options.threshold) !== null && _a !== void 0 ? _a : core_1.DEFAULT_THRESHOLD;
    try {
        const size = config.image_size;
        const img = await loadImage(uri);
        const plan = (0, core_1.resizeCropPlan)(img.naturalWidth, img.naturalHeight, size);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        // Draw the resized image shifted so the centre crop lands on the canvas.
        ctx.drawImage(img, -plan.crop.originX, -plan.crop.originY, plan.resize.width, plan.resize.height);
        const rgba = ctx.getImageData(0, 0, size, size).data;
        const input = (0, core_1.rgbaToInput)(rgba, config);
        const session = await getSession();
        const ort = window.ort;
        const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, size, size]) };
        const output = await session.run(feeds);
        const embedding = output[session.outputNames[0]].data;
        return (0, core_1.toResult)((0, core_1.cardProbability)(embedding, config), threshold);
    }
    catch (e) {
        return { isVisitingCard: true, confidence: 0, error: e instanceof Error ? e.message : String(e) };
    }
}
