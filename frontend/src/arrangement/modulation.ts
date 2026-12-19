import { channelFaderToGain, trimToGain } from '../playback/mixerMath'
import { eqValueToGain } from '../playback/graph'
import { offsetTrim, valueAt, type Clip, type Control } from './model'

import type { ColumnModulation } from '../sets/ladderWaveStyle'
export function modulation(c: Clip, at: number): ColumnModulation {
  const v = (key: Control) => (c[key] ? valueAt(c[key], at) : 0.5)
  return {
    eq: [eqValueToGain(v('eqLow')), eqValueToGain(v('eqMid')), eqValueToGain(v('eqHigh'))],
    scale: Math.min(
      2,
      (channelFaderToGain(v('fader')) * trimToGain(offsetTrim(c, v('trim')))) /
        (channelFaderToGain(1) * trimToGain(0.5)),
    ),
  }
}
