import type { SoundKind } from '@shared/types'

/**
 * The pings, synthesized rather than shipped as audio files.
 *
 * They have to be told apart without looking, so they differ in shape and not
 * just pitch: "ready" is two soft notes that rise and ring out, the sound of
 * something finishing; "failed" is the same shape falling; "needs you" is one
 * note struck twice and then a higher one, which reads as a question and is a
 * little harder to ignore; and a reminder is that question trailing off.
 */

let context: AudioContext | null = null

function strike(
  audio: AudioContext,
  frequency: number,
  at: number,
  duration: number,
  type: OscillatorType,
  level: number
): void {
  const gain = audio.createGain()
  gain.gain.setValueAtTime(0.0001, at)
  // A few milliseconds of attack keeps the onset from clicking.
  gain.gain.exponentialRampToValueAtTime(level, at + 0.008)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + duration)
  gain.connect(audio.destination)

  const body = audio.createOscillator()
  body.type = type
  body.frequency.setValueAtTime(frequency, at)
  body.connect(gain)
  body.start(at)
  body.stop(at + duration + 0.02)

  // A quiet octave above gives the note a bell's edge instead of a test tone.
  const shimmerGain = audio.createGain()
  shimmerGain.gain.setValueAtTime(0.0001, at)
  shimmerGain.gain.exponentialRampToValueAtTime(level * 0.28, at + 0.006)
  shimmerGain.gain.exponentialRampToValueAtTime(0.0001, at + duration * 0.55)
  shimmerGain.connect(audio.destination)
  const shimmer = audio.createOscillator()
  shimmer.type = 'sine'
  shimmer.frequency.setValueAtTime(frequency * 2, at)
  shimmer.connect(shimmerGain)
  shimmer.start(at)
  shimmer.stop(at + duration * 0.55 + 0.02)
}

export function playSound(kind: SoundKind): void {
  try {
    context ??= new AudioContext()
    const audio = context
    void audio.resume()
    const start = audio.currentTime + 0.03
    if (kind === 'ready') {
      strike(audio, 659.25, start, 0.5, 'sine', 0.16)
      strike(audio, 987.77, start + 0.15, 0.9, 'sine', 0.16)
    } else if (kind === 'failed') {
      // The mirror of "ready": the same two-note shape, falling instead of rising.
      strike(audio, 587.33, start, 0.42, 'triangle', 0.18)
      strike(audio, 392, start + 0.22, 1.0, 'triangle', 0.18)
    } else if (kind === 'reminder') {
      // The question again, without its last note and quieter: "still here".
      strike(audio, 880, start, 0.22, 'triangle', 0.13)
      strike(audio, 880, start + 0.19, 0.4, 'triangle', 0.13)
    } else {
      strike(audio, 880, start, 0.22, 'triangle', 0.2)
      strike(audio, 880, start + 0.19, 0.22, 'triangle', 0.2)
      strike(audio, 1174.66, start + 0.38, 0.75, 'triangle', 0.2)
    }
  } catch (error) {
    // No output device, or audio blocked: the pill still changes colour.
    console.warn('[sound]', error)
  }
}
