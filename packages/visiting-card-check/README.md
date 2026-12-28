# @iblgroup/visiting-card-check

Checks on the phone, **offline**, whether a photo is a visiting card.

```ts
const { isVisitingCard, confidence } = await checkVisitingCard(photoUri);
// isVisitingCard: true / false
// confidence:     0..1 (how sure the model is that it is a visiting card)
```

The model (8.8 MB) ships inside the package. No internet, no server, ~30 ms per photo.

---

## Setup in the app (one time)

**1. Install**

```bash
npx expo install onnxruntime-react-native expo-image-manipulator expo-asset
npm install git+https://github.com/IBL-GROUP/visiting-card-check.git
```

**2. Add the plugin** in `app.json` → `expo.plugins`:

```json
"plugins": [
  "@iblgroup/visiting-card-check"
]
```

**3. Rebuild the app** (it adds a native module, so Expo Go will not work):

```bash
eas build --profile sandbox --platform android
```

**4. Web only (Expo web):** serve ONNX Runtime Web from `public/ort/`:

```bash
mkdir -p public/ort && cp node_modules/onnxruntime-web/dist/{ort.wasm.min.js,ort-wasm-simd-threaded.mjs,ort-wasm-simd-threaded.wasm} public/ort/
```

(`npm install onnxruntime-web@1.24.3` first, or copy the files from that package.) Another path can be set with
`setVisitingCardWebRuntimePath('/my/path/')`.

## Use

Right after the user takes the photo (e.g. with `expo-image-picker`):

```ts
import { checkVisitingCard } from '@iblgroup/visiting-card-check';

const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
if (result.canceled) return;
const uri = result.assets[0].uri;

const { isVisitingCard, confidence } = await checkVisitingCard(uri);

if (isVisitingCard) {
  // accept the photo
} else {
  // reject: "This doesn't look like a visiting card. Please retake the photo."
}
```

Optional, makes the first check instant (call when the capture screen opens):

```ts
import { preloadVisitingCardModel } from '@iblgroup/visiting-card-check';
useEffect(() => { preloadVisitingCardModel(); }, []);
```

## API

| Function | Returns |
|---|---|
| `checkVisitingCard(uri, { threshold? })` | `Promise<{ isVisitingCard: boolean; confidence: number; error?: string }>` |
| `preloadVisitingCardModel()` | `Promise<void>` |

- `threshold` defaults to `0.5`. Raise it to be stricter.
- It never throws. If the check itself fails (corrupt file, model could not load), it returns
  `{ isVisitingCard: true, confidence: 0, error: "..." }` so a field user is never blocked by a bug.
  Log `error` if it is set.

## For the maintainer (Usama)

- Model: TinyCLIP-ViT-8M-16 (MIT licence), zero-shot, int8. It compares the photo with text
  descriptions of visiting cards and of other things (faces, rooms, prescriptions, CNIC, receipts...).
  Built by `searle-doctor-info-gathering-app/ml/visiting-card/export_model.py`; descriptions in `prompts.py`.
- `assets/visiting-card-model.zip` is a plain ONNX file. The `.zip` name lets Metro bundle it
  without a `metro.config.js` change.
- Try photos in the browser: `ml/visiting-card/tester.py` (uses this exact model file).
- Test this package's code on a folder in Node: `npm test` (images in `test/images/`), or
  `node test/run-node.mjs <folder> [threshold]`.
- A trained classifier can replace the model later with the same API: swap the two files in `assets/`.
