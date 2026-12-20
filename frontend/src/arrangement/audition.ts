import { createIsolator, type DeckAudioPort } from '../playback/mixer'
import { claimAudible, isAudible, releaseAudible } from '../playback/audibleSurface'
import { api } from '../api/client'
import { eqValueToGain } from '../playback/graph'
import { channelFaderToGain, trimToGain } from '../playback/mixerMath'
import { offsetTrim, envelope, beatAt, clamp, endOf, extent, seconds, valueAt, type Project } from './model'

// An isolated audition bus. Decode only nearby sources, schedule the four
// decks against one audio clock, and stop on edits or underruns.
export class Audition {
  private port: DeckAudioPort
  private surface: 'arrangement' | 'storyboard'
  constructor(port: DeckAudioPort, surface: 'arrangement' | 'storyboard' = 'arrangement') {
    this.surface = surface
    this.port = port
  }
  private cache = new Map<number, Promise<AudioBuffer>>()
  private cancel?: () => void
  stop() {
    this.silence()
    if (isAudible(this.surface)) releaseAudible(this.surface)
  }
  silence() {
    this.cancel?.()
    this.cancel = undefined
  }
  private buffer(id: number, ctx: AudioContext) {
    if (!this.cache.has(id)) {
      const data = fetch(api.tracks.audioUrl(id))
        .then((r) => {
          if (!r.ok) throw Error('Audio unavailable for track ' + id)
          return r.arrayBuffer()
        })
        .then((bytes) => ctx.decodeAudioData(bytes))
        .catch((err) => {
          this.cache.delete(id)
          throw err
        })
      this.cache.set(id, data)
    }
    return this.cache.get(id)!
  }
  async start(p: Project, beat: number, tick: (beat: number) => void, state: (s: string) => void, level?: (beat: number) => number) {
    this.stop()
    const { ctx, input } = this.port.ensureAudio()
    claimAudible(this.surface)
    let done = false,
      frame = 0
    const master = ctx.createGain()
    master.gain.value = 0.45
    master.connect(input)
    const sources = new Set<AudioBufferSourceNode>()
    this.cancel = () => {
      done = true
      cancelAnimationFrame(frame)
      master.disconnect()
      for (const src of sources) src.stop()
      state('')
    }
    function nearby(b: number) {
      return p.clips.filter((c) => c.start < b + 32 && endOf(c) > b)
    }
    const fail = (err: unknown) => {
      if (done) return
      this.stop()
      state(err instanceof Error ? err.message : 'Audio unavailable')
    }
    try {
      state('Loading')
      await ctx.resume()
      await Promise.all(nearby(beat).map((c) => this.buffer(c.track, ctx)))
      if (done) return
      const origin = ctx.currentTime + 0.12 - seconds(p.tempo, beat)
      const time = (b: number) => origin + seconds(p.tempo, b)
      const loaded = new Set<number>()
      const schedule = (b: number) => {
        const near = nearby(b)
        for (const id of this.cache.keys()) if (!near.some((c) => c.track === id)) this.cache.delete(id)
        for (const c of near) {
          if (loaded.has(c.id)) continue
          loaded.add(c.id)
          void this.buffer(c.track, ctx)
            .then((buffer) => {
              if (done) return
              const gain = ctx.createGain(),
                low = ctx.createBiquadFilter(),
                high = ctx.createBiquadFilter()
              high.type = 'highpass'
              low.type = 'lowpass'
              const trim = ctx.createGain()
              gain.connect(trim)
              const { sum, bandGains } = createIsolator(ctx, trim)
              sum.connect(low).connect(high).connect(master)
              const first = Math.max(beat, c.start)
              if (time(first) < ctx.currentTime - 0.04)
                throw Error('Audio arrived late. Press play to resume.')
              for (const [key, param] of [
                ['trim', trim.gain],
                ['eqLow', bandGains.low.gain],
                ['eqMid', bandGains.mid.gain],
                ['eqHigh', bandGains.high.gain],
              ] as const) {
                const curve = key === 'trim' ? envelope(c, key) : c[key]
                if (!curve) continue
                const convert =
                  key === 'trim'
                    ? (v: number) => trimToGain(offsetTrim(c, v)) / trimToGain(0.5)
                    : eqValueToGain
                param.setValueAtTime(convert(valueAt(curve, first - c.start)), time(first))
                for (const [x, v] of curve)
                  if (c.start + x > first) param.linearRampToValueAtTime(convert(v), time(c.start + x))
              }
              for (const [x, v] of [[first - c.start, valueAt(c.fader, first - c.start)], ...c.fader]) {
                if (c.start + x >= first)
                  gain.gain.linearRampToValueAtTime(channelFaderToGain(v), time(c.start + x))
              }
              for (const [x, v] of [[first - c.start, valueAt(c.filter, first - c.start)], ...c.filter]) {
                if (c.start + x < first) continue
                low.frequency.exponentialRampToValueAtTime(
                  20000 * Math.pow(0.002, Math.max(0, 1 - 2 * v)),
                  time(c.start + x),
                )
                high.frequency.exponentialRampToValueAtTime(
                  15 * Math.pow(1000, Math.max(0, 2 * v - 1)),
                  time(c.start + x),
                )
              }
              // Join contiguous trace segments into one source; a seek starts a new one.
              let src: AudioBufferSourceNode | undefined,
                prev = 0,
                until = 0
              for (const [x, z, a, y] of c.runs) {
                const l = Math.max(first, c.start + x),
                  r = c.start + z
                if (r <= l || y <= a) continue
                const offset = a + ((y - a) * (l - c.start - x)) / (z - x)
                if (!src || Math.abs(prev - offset) > 0.001 || Math.abs(until - l) > 0.00001) {
                  if (src) src.stop(time(until))
                  src = ctx.createBufferSource()
                  src.buffer = buffer
                  src.connect(gain)
                  sources.add(src)
                  const node = src
                  src.onended = () => sources.delete(node)
                  src.start(time(l), Math.max(0, offset))
                }
                for (let at = l; at < r; at += 2) {
                  const next = Math.min(r, at + 2)
                  src.playbackRate.setValueAtTime(
                    clamp(((y - a) * (next - at)) / (z - x) / (time(next) - time(at)), 0.05, 8),
                    time(at),
                  )
                }
                prev = y
                until = r
              }
              if (src) src.stop(time(until))
            })
            .catch(fail)
        }
      }
      state('Playing')
      const loop = () => {
        if (done) return
        const b = Math.max(beat, beatAt(p.tempo, ctx.currentTime - origin))
        schedule(b)
        if (level) master.gain.setTargetAtTime(.45 * level(b), ctx.currentTime, .01)
        tick(b)
        if (b >= extent(p)) this.stop()
        else frame = requestAnimationFrame(loop)
      }
      loop()
    } catch (err) {
      fail(err)
    }
  }
}
