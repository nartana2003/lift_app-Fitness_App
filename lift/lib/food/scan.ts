"use client";

// Reads a barcode from a camera frame or a photo. The detector is the ZXing C++ build in
// WebAssembly (barcode-detector), loaded on first use: Safari has no built-in BarcodeDetector.
// The .wasm is served from this app, so scanning works offline once it has been fetched.
import { cleanBarcode } from "./barcode";

type Detector = { detect(source: ImageBitmapSource): Promise<{ rawValue: string }[]> };

let ready: Promise<Detector> | null = null;

function load(): Promise<Detector> {
  ready ??= import("barcode-detector/ponyfill")
    .then(({ BarcodeDetector, prepareZXingModule }) => {
      prepareZXingModule({
        overrides: {
          locateFile: (path, prefix) =>
            path.endsWith(".wasm") ? new URL("../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm", import.meta.url).href : prefix + path,
        },
      });
      return new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a"] }) as Detector;
    })
    .catch((e) => {
      ready = null;
      throw e;
    });
  return ready;
}

/** The first valid barcode in a video frame, image or canvas, or undefined. Throws when the detector cannot load. */
export async function readCode(source: ImageBitmapSource): Promise<string | undefined> {
  const found = await (await load()).detect(source);
  for (const f of found) {
    const code = cleanBarcode(f.rawValue);
    if (code) return code;
  }
  return undefined;
}
