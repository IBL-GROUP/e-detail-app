"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setVisitingCardWebRuntimePath = setVisitingCardWebRuntimePath;
exports.preloadVisitingCardModel = preloadVisitingCardModel;
exports.checkVisitingCard = checkVisitingCard;
// React Native entry. Runs fully offline: the model ships inside the app.
const expo_asset_1 = require("expo-asset");
const expo_image_manipulator_1 = require("expo-image-manipulator");
const onnxruntime_react_native_1 = require("onnxruntime-react-native");
const core_1 = require("./core");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const config = require('../assets/model-config.json');
// The ONNX model is stored with a .zip extension only so Metro bundles it without any
// metro.config.js change (zip is a default Metro asset type). The bytes are plain ONNX.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MODEL_ASSET = require('../assets/visiting-card-model.zip');
let sessionPromise = null;
function getSession() {
    if (!sessionPromise) {
        sessionPromise = (async () => {
            var _a;
            const asset = expo_asset_1.Asset.fromModule(MODEL_ASSET);
            await asset.downloadAsync();
            const path = (_a = asset.localUri) !== null && _a !== void 0 ? _a : asset.uri;
            return onnxruntime_react_native_1.InferenceSession.create(path);
        })().catch((e) => {
            sessionPromise = null; // allow a retry next time
            throw e;
        });
    }
    return sessionPromise;
}
/** Web only (no-op on native): where the ONNX Runtime Web files are served. */
function setVisitingCardWebRuntimePath(_path) { }
/** Optional: load the model early (e.g. when the capture screen opens) so the first check is instant. */
async function preloadVisitingCardModel() {
    await getSession();
}
/**
 * Check whether a photo is a visiting card.
 * @param uri local image URI, e.g. the `uri` returned by expo-image-picker.
 * @returns `{ isVisitingCard, confidence }`. If the check itself fails, returns
 *          `{ isVisitingCard: true, confidence: 0, error }` so field users are never blocked by a bug.
 */
async function checkVisitingCard(uri, options = {}) {
    var _a;
    const threshold = (_a = options.threshold) !== null && _a !== void 0 ? _a : core_1.DEFAULT_THRESHOLD;
    try {
        const size = config.image_size;
        const info = await (0, expo_image_manipulator_1.manipulateAsync)(uri, []);
        const plan = (0, core_1.resizeCropPlan)(info.width, info.height, size);
        const small = await (0, expo_image_manipulator_1.manipulateAsync)(uri, [{ resize: plan.resize }, { crop: plan.crop }], {
            format: expo_image_manipulator_1.SaveFormat.JPEG,
            compress: 1,
            base64: true,
        });
        if (!small.base64)
            throw new Error('image could not be read');
        const input = (0, core_1.jpegToInput)((0, core_1.base64ToBytes)(small.base64), config);
        const session = await getSession();
        const feeds = { [session.inputNames[0]]: new onnxruntime_react_native_1.Tensor('float32', input, [1, 3, size, size]) };
        const output = await session.run(feeds);
        const embedding = output[session.outputNames[0]].data;
        return (0, core_1.toResult)((0, core_1.cardProbability)(embedding, config), threshold);
    }
    catch (e) {
        return { isVisitingCard: true, confidence: 0, error: e instanceof Error ? e.message : String(e) };
    }
}
