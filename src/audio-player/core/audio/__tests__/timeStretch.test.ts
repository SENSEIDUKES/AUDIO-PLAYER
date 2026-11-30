import { describe, expect, it } from "vitest"
import { timeStretchBuffer } from "../timeStretch"

const SAMPLE_RATE = 8000

function fakeBuffer(channels: Float32Array[], sampleRate = SAMPLE_RATE): AudioBuffer {
    return {
        sampleRate,
        numberOfChannels: channels.length,
        length: channels[0].length,
        duration: channels[0].length / sampleRate,
        getChannelData: (c: number) => channels[c],
        copyToChannel: (source: Float32Array, c: number) => channels[c].set(source),
    } as unknown as AudioBuffer
}

const factory = {
    createBuffer: (channels: number, length: number, sampleRate: number) =>
        fakeBuffer(
            Array.from({ length: channels }, () => new Float32Array(length)),
            sampleRate
        ),
}

function tone(frequency: number, seconds: number, amplitude = 0.5): Float32Array {
    const samples = new Float32Array(Math.round(SAMPLE_RATE * seconds))
    for (let i = 0; i < samples.length; i++)
        samples[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE)
    return samples
}

/** Upward zero crossings per second, over the middle of the signal. */
function frequencyOf(samples: Float32Array): number {
    const start = Math.floor(samples.length * 0.2)
    const end = Math.floor(samples.length * 0.8)
    let crossings = 0
    for (let i = start + 1; i < end; i++) if (samples[i - 1] < 0 && samples[i] >= 0) crossings++
    return crossings / ((end - start) / SAMPLE_RATE)
}

function rms(samples: Float32Array): number {
    const start = Math.floor(samples.length * 0.2)
    const end = Math.floor(samples.length * 0.8)
    let sum = 0
    for (let i = start; i < end; i++) sum += samples[i] * samples[i]
    return Math.sqrt(sum / (end - start))
}

describe("timeStretchBuffer", () => {
    it.each([0.5, 0.75, 1.5, 2, 4])(
        "changes duration by 1/%s while keeping pitch and level",
        async (rate) => {
            const input = fakeBuffer([tone(220, 4)])
            const output = await timeStretchBuffer(factory, input, rate)

            expect(output).not.toBeNull()
            expect(output!.length).toBe(Math.ceil(input.length / rate))
            const samples = output!.getChannelData(0)
            // Varispeed would read 220 * rate Hz; the stretch keeps 220 Hz.
            expect(frequencyOf(samples)).toBeGreaterThan(210)
            expect(frequencyOf(samples)).toBeLessThan(230)
            expect(rms(samples)).toBeGreaterThan(rms(input.getChannelData(0)) * 0.85)
            expect(rms(samples)).toBeLessThan(rms(input.getChannelData(0)) * 1.15)
        }
    )

    it("moves every channel together", async () => {
        const left = tone(220, 2)
        const right = tone(220, 2, 0.25)
        const output = await timeStretchBuffer(factory, fakeBuffer([left, right]), 1.5)

        expect(output!.numberOfChannels).toBe(2)
        const ratio = rms(output!.getChannelData(1)) / rms(output!.getChannelData(0))
        expect(ratio).toBeCloseTo(0.5, 1)
    })

    it("declines when stretching is pointless or impossible", async () => {
        const input = fakeBuffer([tone(220, 1)])
        expect(await timeStretchBuffer(factory, input, 1)).toBeNull()
        expect(await timeStretchBuffer(factory, input, Number.NaN)).toBeNull()
        expect(await timeStretchBuffer(factory, fakeBuffer([tone(220, 0.02)]), 2)).toBeNull()
        expect(await timeStretchBuffer(factory, { duration: 30 } as AudioBuffer, 2)).toBeNull()
        expect(await timeStretchBuffer({} as typeof factory, input, 2)).toBeNull()
        expect(await timeStretchBuffer(factory, input, 0.5, { maxBytes: 1024 })).toBeNull()
    })

    it("stops when aborted", async () => {
        const abort = new AbortController()
        abort.abort()
        const output = await timeStretchBuffer(factory, fakeBuffer([tone(220, 1)]), 2, {
            signal: abort.signal,
        })
        expect(output).toBeNull()
    })
})
