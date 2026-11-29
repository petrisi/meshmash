// Meshtastic DMs wait 90 s for the recipient's ACK; a later ACK within 300 s still counts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/lib/model/types'
import { MeshtasticClient } from '../src/lib/protocol/meshtastic/client'
import type { MeshPacket } from '../src/lib/protocol/meshtastic/codec'
import type { Transport } from '../src/lib/transport/types'
import { recordingSink } from './helpers'

const SELF = 0x11223344
const PEER = 0x0a0b0c0d

type Inner = {
  myNum: number
  accept: (id: number) => void
  onRouting: (p: MeshPacket, r: { errorReason?: number }) => void
}

async function setup(thread: string, hopLimit?: number) {
  const t = { label: 'x', onData: (_: Uint8Array) => {}, onClose: () => {}, write: async () => {} }
  const rec = recordingSink()
  const msg: Partial<Message> = {}
  rec.sink.updateMessage = (_, patch) => void Object.assign(msg, patch)
  const client = new MeshtasticClient(t as unknown as Transport, rec.sink)
  const inner = client as unknown as Inner
  inner.myNum = SELF
  await client.sendText(thread, 'hi', 'l1', { hopLimit })
  const id = msg.packetId!
  inner.accept(id)
  const routing = (from: number, errorReason = 0) =>
    inner.onRouting({ from, to: SELF, id: 9, decoded: { requestId: id } } as unknown as MeshPacket, { errorReason })
  return { msg, routing }
}

describe('Meshtastic DM ACK wait', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('an ACK at 35 s marks the DM delivered', async () => {
    const { msg, routing } = await setup(`dm:!0a0b0c0d`)
    vi.advanceTimersByTime(35_000)
    expect(msg.settled).toBeUndefined()
    routing(PEER)
    expect(msg).toMatchObject({ status: 'acked', settled: true })
  })

  it('settles at 90 s; a later ACK still marks it delivered, a later NAK does not fail it', async () => {
    const { msg, routing } = await setup(`dm:!0a0b0c0d`)
    vi.advanceTimersByTime(89_000)
    expect(msg.settled).toBeUndefined()
    vi.advanceTimersByTime(1_000)
    expect(msg).toMatchObject({ status: 'sent', settled: true })
    routing(PEER, 5)
    routing(SELF)
    expect(msg.status).toBe('sent')
    vi.advanceTimersByTime(200_000)
    routing(PEER)
    expect(msg.status).toBe('acked')
  })

  it('an ACK after 300 s is not matched', async () => {
    const { msg, routing } = await setup(`dm:!0a0b0c0d`)
    vi.advanceTimersByTime(300_000)
    routing(PEER)
    expect(msg.status).toBe('sent')
  })

  it('a NAK before settling fails the DM', async () => {
    const { msg, routing } = await setup(`dm:!0a0b0c0d`)
    vi.advanceTimersByTime(40_000)
    routing(PEER, 5)
    expect(msg).toMatchObject({ status: 'failed', settled: true })
  })

  it('channel messages and hop limit 0 DMs settle at 30 s', async () => {
    for (const [thread, hop] of [['ch:0', undefined], ['dm:!0a0b0c0d', 0]] as const) {
      const { msg } = await setup(thread, hop)
      vi.advanceTimersByTime(30_000)
      expect(msg.settled).toBe(true)
    }
  })
})
