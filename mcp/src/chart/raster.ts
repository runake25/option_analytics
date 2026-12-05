import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasm from '@resvg/resvg-wasm/index_bg.wasm';
import font from '../../assets/DejaVuSans-subset.ttf';
import { FONT } from './svg';

// Both files are inlined by esbuild (loader "binary"), so dist/server.mjs stays one file with no runtime dependencies.
let ready: Promise<void> | null = null;

export async function svgToPng(svg: string): Promise<Uint8Array> {
  ready ??= initWasm(wasm).catch((e: unknown) => {
    ready = null;
    throw e;
  });
  await ready;
  const resvg = new Resvg(svg, { font: { fontBuffers: [font], defaultFontFamily: FONT, sansSerifFamily: FONT }, background: '#ffffff' });
  try {
    return resvg.render().asPng();
  } finally {
    resvg.free();
  }
}

export interface PngInfo {
  width: number;
  height: number;
}

/** Reads the IHDR chunk; null when the bytes are not a PNG. */
export function pngInfo(bytes: Uint8Array): PngInfo | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}
