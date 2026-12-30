/// <reference types="vite/client" />
/// <reference types="vite-plugin-vue-layouts-next/client" />

/** 型定義が公開されていない。chunking.ts で使う部分だけを宣言する */
declare module 'simple-peer/simplepeer.min.js' {
  const Peer: {
    prototype: {
      send: (data: Uint8Array) => void
      push: (chunk: Uint8Array | null) => boolean
    }
  }
  export default Peer
}
