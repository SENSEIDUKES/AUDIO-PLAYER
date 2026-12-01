/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebAudioBackend, WEBAUDIO_CAPABILITIES } from "../WebAudioBackend"
import { sharedAudioBufferCache } from "../audioCaches"
import { retainAudioContext } from "../sharedAudioContext"

const SAMPLE_RATE = 8000

class FakeAudioNode {
    gain = { value: 1 }
    pan = { value: 0 }
    positionX = { value: 0 }
    positionY = { value: 0 }
    positionZ = { value: 0 }
    orientationX = { value: 0 }
    orientationY = { value: 0 }
    orientationZ = { value: 0 }
    connect = vi.fn()
    disconnect = vi.fn()
}

class FakeBufferSource extends FakeAudioNode {
    buffer: AudioBuffer | null = null
    loop = false
    playbackRate = { value: 1 }
    onended: (() => void) | null = null
    start = vi.fn()
    stop = vi.fn()
}

function pcmBuffer(seconds: number, sampleRate = SAMPLE_RATE): AudioBuffer {
    const data = new Float32Array(Math.round(seconds * sampleRate))
    for (let i = 0; i < data.length; i++) data[i] = Math.sin((2 * Math.PI * 220 * i) / sampleRate)
    return {
        sampleRate,
        numberOfChannels: 1,
        length: data.length,
        duration: data.length / sampleRate,
        getChannelData: () => data,
        copyToChannel: (source: Float32Array) => data.set(source),
    } as unknown as AudioBuffer
}

function installAudioContext() {
    const sources: FakeBufferSource[] = []
    const context = {
        state: "running" as AudioContextState,
        destination: {},
        currentTime: 0,
        sampleRate: SAMPLE_RATE,
        createPanner: vi.fn(() => new FakeAudioNode()),
        createGain: vi.fn(() => new FakeAudioNode()),
        createStereoPanner: vi.fn(() => new FakeAudioNode()),
        createBufferSource: vi.fn(() => {
            const source = new FakeBufferSource()
            sources.push(source)
            return source
        }),
        createBuffer: vi.fn((_channels: number, length: number, sampleRate: number) =>
            pcmBuffer(length / sampleRate, sampleRate)
        ),
        resume: vi.fn(async () => undefined),
        suspend: vi.fn(async () => undefined),
        close: vi.fn(async () => {
            context.state = "closed"
        }),
    }
    const ctor = vi.fn(function AudioContextMock() {
        return context
    })
    vi.stubGlobal("AudioContext", ctor)
    return { context, sources, ctor }
}

function createBackend(buffer: AudioBuffer) {
    const backend = new WebAudioBackend({
        requested: "webaudio",
        active: "webaudio",
        didFallback: false,
        capabilities: WEBAUDIO_CAPABILITIES,
    })
    backend.setSource("clip.wav")
    Object.assign(backend as unknown as Record<string, unknown>, { buffer, state: "ready" })
    return backend
}

function installAudioSession(type = "auto") {
    const session = { type }
    Object.defineProperty(navigator, "audioSession", { value: session, configurable: true })
    return session
}

describe("Web Audio speed keeps natural pitch", () => {
    beforeEach(() => sharedAudioBufferCache.clear())
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        sharedAudioBufferCache.clear()
    })

    it("starts varispeed, then swaps to the stretched copy at the same position", async () => {
        const { context, sources } = installAudioContext()
        const buffer = pcmBuffer(4)
        const backend = createBackend(buffer)
        backend.setRate(2)
        await backend.play()

        expect(sources[0].buffer).toBe(buffer)
        expect(sources[0].playbackRate.value).toBe(2)

        context.currentTime = 0.5 // one media second at 2x
        await vi.waitFor(() => expect(sources).toHaveLength(2))
        const swapped = sources[1]
        expect(swapped.buffer).not.toBe(buffer)
        expect(swapped.buffer!.length).toBe(buffer.length / 2)
        expect(swapped.playbackRate.value).toBe(1)
        // Media second 1 sits at 0.5 s of the half-length copy.
        expect(swapped.start).toHaveBeenCalledWith(0, 0.5)
        expect(sources[0].stop).toHaveBeenCalled()

        context.currentTime = 1
        expect(backend.getCurrentTime()).toBeCloseTo(2)

        // Seeking keeps the stretched copy, scaled.
        backend.setCurrentTime(3)
        expect(sources[2].buffer).toBe(swapped.buffer)
        expect(sources[2].start).toHaveBeenCalledWith(0, 1.5)

        // Back to 1x plays the original again.
        backend.setRate(1)
        expect(sources[3].buffer).toBe(buffer)
        expect(sources[3].playbackRate.value).toBe(1)
        backend.destroy()
    })

    it("abandons a pending stretch when the source changes", async () => {
        const { sources } = installAudioContext()
        const backend = createBackend(pcmBuffer(4))
        backend.setRate(1.5)
        await backend.play()
        backend.setSource("other.wav")
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(sources).toHaveLength(1)
        backend.destroy()
    })
})

describe("Web Audio and the iPhone silent switch", () => {
    afterEach(() => {
        Reflect.deleteProperty(navigator, "audioSession")
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it("holds the playback session before creating its context and restores it after", async () => {
        const session = installAudioSession("auto")
        let typeAtCreation = ""
        const { ctor } = installAudioContext()
        const created = ctor.getMockImplementation()!
        ctor.mockImplementation(function (this: unknown) {
            typeAtCreation = session.type
            return created.call(this)
        })
        const backend = createBackend(pcmBuffer(1))

        await backend.play()
        expect(typeAtCreation).toBe("playback")
        expect(session.type).toBe("playback")

        backend.destroy()
        expect(session.type).toBe("auto")
    })

    it("does not switch the session under a context that is already live", async () => {
        const session = installAudioSession("ambient")
        installAudioContext()
        const lease = retainAudioContext(AudioContext)
        const backend = createBackend(pcmBuffer(1))

        await backend.play()
        expect(session.type).toBe("ambient")

        backend.destroy()
        lease.release()
    })
})
