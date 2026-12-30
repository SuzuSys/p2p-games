/* eslint-disable unicorn/no-this-outside-of-class -- 既存のクラスのメソッドを包むため、this が必要 */
/**
 * WebRTC の1回の送信には上限(Chrome 系で約 256KB)があり、y-webrtc は超えた送信の失敗を無視する。
 * ログは1回でまとめて送られるので、長く使った部屋に後から入った人へ届かなくなる。
 *
 * これを防ぐため、小さく分けて送り、受け取った側で組み立てる。データチャネルは順番どおりに
 * 届くので、各断片には「最後かどうか」だけを付ける。
 */

const CHUNK_BYTES = 60_000

interface PeerClass {
  prototype: {
    send: (data: Uint8Array) => void
    /** 受信したデータを利用者に渡す。null は終了 */
    push: (chunk: Uint8Array | null) => boolean
  }
}

const installed = new WeakSet<PeerClass>()

/** Peer の送受信を分割に対応させる。通信する全員が対応している必要がある */
export function installChunking (Peer: PeerClass): void {
  if (installed.has(Peer)) {
    return
  }
  installed.add(Peer)

  const { send, push } = Peer.prototype
  const received = new WeakMap<object, Uint8Array[]>()

  Peer.prototype.send = function (data) {
    let offset = 0
    do {
      const part = data.subarray(offset, offset + CHUNK_BYTES)
      offset += CHUNK_BYTES
      const chunk = new Uint8Array(part.length + 1)
      chunk[0] = offset >= data.length ? 1 : 0
      chunk.set(part, 1)
      send.call(this, chunk)
    } while (offset < data.length)
  }

  Peer.prototype.push = function (chunk) {
    if (chunk === null) {
      return push.call(this, null)
    }
    const parts = received.get(this) ?? []
    parts.push(chunk.subarray(1))
    if (chunk[0] !== 1) {
      received.set(this, parts)
      return true
    }
    received.delete(this)
    const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
      whole.set(part, offset)
      offset += part.length
    }
    return push.call(this, whole)
  }
}
