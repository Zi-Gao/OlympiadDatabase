/// <reference types="vite/client" />

declare module "*.wasm?wasm-chunks" {
  export interface WasmChunkedAsset {
    name: string;
    totalBytes: number;
    chunks: string[];
  }
  const asset: WasmChunkedAsset;
  export default asset;
}
