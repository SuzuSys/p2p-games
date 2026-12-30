import { describe, expect, it } from 'vitest'
import { installChunking } from '../chunking'

const LIMIT = 256 * 1024

describe('分割送信', () => {
  function connect () {
    class Peer {
      other!: Peer
      sent: number[] = []
      received: Uint8Array[] = []
      send (data: Uint8Array): void {
        if (data.length > LIMIT) {
          throw new TypeError('too large')
        }
        this.sent.push(data.length)
        this.other.push(data)
      }

      push (chunk: Uint8Array | null): boolean {
        if (chunk) {
          this.received.push(chunk)
        }
        return true
      }
    }
    installChunking(Peer)
    installChunking(Peer) // 二重に呼んでも、1回だけ適用される
    const [a, b] = [new Peer(), new Peer()]
    a.other = b
    b.other = a
    return { a, b }
  }

  it.each([0, 1, 59_999, 60_000, 60_001, 120_000, 1_000_000])('%i バイトが1つのまとまりとして届く', size => {
    const { a, b } = connect()
    const data = Uint8Array.from({ length: size }, (_, i) => i * 31 % 251)
    a.send(data)
    a.send(Uint8Array.of(9))
    expect(b.received).toHaveLength(2)
    expect(Buffer.compare(b.received[0]!, data)).toBe(0)
    expect(b.received[1]).toEqual(Uint8Array.of(9))
    expect(Math.max(...a.sent)).toBeLessThan(LIMIT)
  })

  it('双方向の断片が混ざらない', () => {
    const { a, b } = connect()
    a.send(new Uint8Array(100_000).fill(1))
    b.send(new Uint8Array(100_000).fill(2))
    expect(a.received[0]).toEqual(new Uint8Array(100_000).fill(2))
    expect(b.received[0]).toEqual(new Uint8Array(100_000).fill(1))
  })
})
