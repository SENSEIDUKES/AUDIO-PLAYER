/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebAudioBackend, WEBAUDIO_CAPABILITIES } from "../WebAudioBackend"
import { sharedAudioBufferCache, sharedAudioStorageCache } from "../audioCaches"
import { retainAudioContext } from "../sharedAudioContext"

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

function installAudioContext() {
    const param = (value: number) => ({
        value,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
    })
    const node = () => ({
        gain: param(1),
        pan: param(0),
        positionX: param(0),
        positionY: param(0),
        positionZ: param(0),
        orientationX: { value: 0 },
        orientationY: { value: 0 },
        orientationZ: { value: 0 },
        connect: vi.fn(),
        disconnect: vi.fn(),
    })
    const buffer = { duration: 30, length: 300, numberOfChannels: 1 } as AudioBuffer
    const start = vi.fn()
    const context = {
        state: "suspended" as AudioContextState,
        currentTime: 0,
        destination: {},
        createPanner: vi.fn(node),
        createGain: vi.fn(node),
        createStereoPanner: vi.fn(node),
        createBufferSource: vi.fn(() => ({
            ...node(),
            playbackRate: { value: 1 },
            start,
            onended: null as (() => void) | null,
            stop: vi.fn(),
        })),
        decodeAudioData: vi.fn(async () => buffer),
        resume: vi.fn(async () => {
            context.state = "running"
        }),
        suspend: vi.fn(async () => {
            context.state = "suspended"
        }),
        close: vi.fn(async () => {
            context.state = "closed"
        }),
    }
    vi.stubGlobal(
        "AudioContext",
        vi.fn(function () {
            return context
        })
    )
    return { context, buffer, start }
}

const backends: WebAudioBackend[] = []
function createBackend() {
    const backend = new WebAudioBackend({
        requested: "webaudio",
        active: "webaudio",
        didFallback: false,
        capabilities: WEBAUDIO_CAPABILITIES,
    })
    backend.setSource("pending.mp3")
    backends.push(backend)
    return backend
}

describe("Web Audio playback", () => {
    beforeEach(() => {
        sharedAudioBufferCache.clear()
        vi.spyOn(sharedAudioStorageCache, "getArrayBuffer").mockResolvedValue(null)
        vi.spyOn(sharedAudioStorageCache, "putArrayBuffer").mockResolvedValue(undefined)
    })

    afterEach(() => {
        for (const backend of backends.splice(0)) backend.destroy()
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        sharedAudioBufferCache.clear()
    })

    it("ramps gain and signed pan from their in-flight values on the audio clock", async () => {
        const { context, buffer } = installAudioContext()
        sharedAudioBufferCache.set("pending.mp3", buffer)
        const backend = createBackend()
        await backend.play()
        const gain = context.createGain.mock.results[0].value.gain
        const pan = context.createStereoPanner.mock.results[0].value.pan

        backend.setVolume(0.4)
        backend.setStereo(-1)
        expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.4, 0.015)
        expect(pan.linearRampToValueAtTime).toHaveBeenLastCalledWith(-1, 0.015)
        context.currentTime = 0.0075
        backend.setMuted(true)
        backend.setStereo(0.5)
        expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.7, 0.0075)
        expect(pan.linearRampToValueAtTime).toHaveBeenCalledWith(-0.5, 0.0075)
        expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 0.0225)
        expect(pan.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.5, 0.0225)
        context.currentTime = 1
        backend.setOutputGain(0.5)
        backend.setMuted(false)
        expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.2, 1.015)
        expect(backend.getVolume()).toBe(0.4)
        expect(context.createPanner).not.toHaveBeenCalled()
    })

    it("crossfades rapid seeks without changing the master gain or reporting stale ends", async () => {
        const { context, buffer } = installAudioContext()
        sharedAudioBufferCache.set("pending.mp3", buffer)
        const backend = createBackend()
        const ended = vi.fn()
        backend.addEventListener("ended", ended)
        await backend.play()
        backend.setMuted(true)
        const master = context.createGain.mock.results[0].value.gain
        const first = context.createBufferSource.mock.results[0].value
        context.currentTime = 1
        backend.setCurrentTime(12)
        const middle = context.createBufferSource.mock.results[1].value
        const envelope =
            context.createGain.mock.results[context.createGain.mock.results.length - 1].value.gain
        expect(first.stop).toHaveBeenCalledWith(1.015)
        expect(first.disconnect).not.toHaveBeenCalled()
        expect(envelope.setValueAtTime).toHaveBeenCalledWith(0, 1)
        expect(envelope.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1.015)
        expect(middle.start).toHaveBeenLastCalledWith(0, 12)
        context.currentTime = 1.005
        backend.setCurrentTime(20)
        expect(envelope.linearRampToValueAtTime).toHaveBeenLastCalledWith(
            0,
            context.currentTime + 0.015
        )
        expect(middle.stop).toHaveBeenCalledWith(context.currentTime + 0.015)
        expect(backend.getCurrentTime()).toBe(20)
        expect(master.linearRampToValueAtTime).toHaveBeenCalledTimes(1)

        first.onended!()
        expect(first.disconnect).toHaveBeenCalledOnce()
        expect(ended).not.toHaveBeenCalled()
        expect(context.suspend).not.toHaveBeenCalled()
        const lateEnd = middle.onended!
        backend.pause()
        expect(middle.stop).toHaveBeenLastCalledWith(0)
        expect(middle.disconnect).toHaveBeenCalledOnce()
        lateEnd()
        expect(ended).not.toHaveBeenCalled()
        expect(backend.getCurrentTime()).toBe(20)
    })

    it("keeps stereo playing if the optional 3D node cannot be allocated", async () => {
        const { context, buffer } = installAudioContext()
        context.createPanner.mockImplementation(() => {
            throw new Error("No panner available")
        })
        sharedAudioBufferCache.set("pending.mp3", buffer)
        const backend = createBackend()
        await backend.play()
        backend.setPos(1, 0, -1)
        expect(backend.supportsSpatial()).toBe(false)
        expect(backend.getInfo().capabilities.stereoPanning).toBe(true)
        expect(backend.isPaused()).toBe(false)
        backend.setStereo(-0.5)
        expect(
            context.createStereoPanner.mock.results[0].value.pan.linearRampToValueAtTime
        ).toHaveBeenLastCalledWith(-0.5, 0.015)
    })

    it("retires the 3D path after the return fade and cancels retirement on a new pan", async () => {
        vi.useFakeTimers()
        try {
            const { context, buffer } = installAudioContext()
            sharedAudioBufferCache.set("pending.mp3", buffer)
            const backend = createBackend()
            await backend.play()
            backend.setPos(-1, 0, 2, 500)
            const panner = context.createPanner.mock.results[0].value
            expect(panner.positionX.linearRampToValueAtTime).toHaveBeenLastCalledWith(-1, 0.5)
            context.currentTime = 1
            backend.setPos(0, 0, 0)
            expect(panner.disconnect).not.toHaveBeenCalled()
            context.currentTime = 1.005
            backend.setPos(2, 0, 0)
            vi.advanceTimersByTime(25)
            expect(panner.disconnect).not.toHaveBeenCalled()
            backend.setPos(0, 0, 0)
            context.currentTime = 1.025
            vi.advanceTimersByTime(25)
            expect(panner.disconnect).toHaveBeenCalledOnce()
            expect(context.createPanner).toHaveBeenCalledOnce()
            expect(context.createBufferSource).toHaveBeenCalledOnce()
        } finally {
            vi.useRealTimers()
        }
    })

    it.each(["download", "decode"])(
        "cancels during %s but keeps the buffer for later Play",
        async (stage) => {
            const { context, buffer, start } = installAudioContext()
            const download = deferred<ArrayBuffer>()
            const decode = deferred<AudioBuffer>()
            const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => ({
                ok: true,
                arrayBuffer: () => download.promise,
            }))
            vi.stubGlobal("fetch", fetchMock)
            if (stage === "decode") context.decodeAudioData.mockReturnValueOnce(decode.promise)
            const backend = createBackend()
            const playing = vi.fn()
            const play = vi.fn()
            backend.addEventListener("playing", playing)
            backend.addEventListener("play", play)
            const result = backend.play().catch((error: unknown) => error)
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
            if (stage === "decode") {
                download.resolve(new ArrayBuffer(8))
                await vi.waitFor(() => expect(context.decodeAudioData).toHaveBeenCalledOnce())
            }

            backend.pause()
            expect(context.suspend).toHaveBeenCalledOnce()
            expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(false)
            if (stage === "download") download.resolve(new ArrayBuffer(8))
            else decode.resolve(buffer)

            expect(await result).toMatchObject({ name: "AbortError" })
            expect(backend.isPaused()).toBe(true)
            expect(start).not.toHaveBeenCalled()
            expect(play).not.toHaveBeenCalled()
            expect(playing).not.toHaveBeenCalled()
            expect(backend.getDecodedData()).toBe(buffer)

            await backend.play()
            expect(start).toHaveBeenCalledOnce()
            expect(playing).toHaveBeenCalledOnce()
            expect(fetchMock).toHaveBeenCalledOnce()
            expect(context.decodeAudioData).toHaveBeenCalledOnce()
        }
    )

    it.each(["resolve", "reject"])(
        "cancels while context resume is pending (%s)",
        async (outcome) => {
            const { context, buffer, start } = installAudioContext()
            const resume = deferred<void>()
            context.resume.mockImplementationOnce(() => resume.promise)
            sharedAudioBufferCache.set("pending.mp3", buffer)
            const backend = createBackend()
            const result = backend.play().catch((error: unknown) => error)
            backend.pause()
            if (outcome === "resolve") {
                context.state = "running"
                resume.resolve()
            } else resume.reject(new Error("resume blocked"))

            expect(await result).toMatchObject({ name: "AbortError" })
            await vi.waitFor(() => expect(context.state).toBe("suspended"))
            expect(start).not.toHaveBeenCalled()
            expect(backend.isPaused()).toBe(true)
            expect(backend.getDecodedData()).toBe(buffer)
        }
    )

    it("allows a new Play during the same download without stale playback releasing its demand", async () => {
        const { context, start } = installAudioContext()
        const download = deferred<ArrayBuffer>()
        const fetchMock = vi.fn(async () => ({ ok: true, arrayBuffer: () => download.promise }))
        vi.stubGlobal("fetch", fetchMock)
        const backend = createBackend()
        const first = backend.play().catch((error: unknown) => error)
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
        backend.pause()
        const second = backend.play()
        download.resolve(new ArrayBuffer(8))

        expect(await first).toMatchObject({ name: "AbortError" })
        await second
        expect(start).toHaveBeenCalledOnce()
        expect(backend.isPaused()).toBe(false)
        expect(context.state).toBe("running")
        expect(context.suspend).toHaveBeenCalledOnce()
        expect(fetchMock).toHaveBeenCalledOnce()
    })

    it("releases only its own demand when another context owner is playing", async () => {
        const { context, buffer, start } = installAudioContext()
        const other = retainAudioContext(window.AudioContext)
        try {
            await other.setActive(true)
            sharedAudioBufferCache.set("pending.mp3", buffer)
            const backend = createBackend()
            const result = backend.play().catch((error: unknown) => error)
            backend.pause()

            expect(await result).toMatchObject({ name: "AbortError" })
            expect(start).not.toHaveBeenCalled()
            expect(context.suspend).not.toHaveBeenCalled()
            expect(context.state).toBe("running")
            await other.setActive(false)
            expect(context.suspend).toHaveBeenCalledOnce()
        } finally {
            other.release()
        }
    })

    it("does not let a cancelled resume failure suspend a newer Play", async () => {
        const { context, buffer, start } = installAudioContext()
        const resume = deferred<void>()
        context.resume.mockImplementationOnce(() => resume.promise)
        sharedAudioBufferCache.set("pending.mp3", buffer)
        const backend = createBackend()
        const first = backend.play().catch((error: unknown) => error)
        backend.pause()
        await backend.play()
        resume.reject(new Error("old resume failed"))

        expect(await first).toMatchObject({ name: "AbortError" })
        expect(start).toHaveBeenCalledOnce()
        expect(backend.isPaused()).toBe(false)
        expect(context.state).toBe("running")
        expect(context.suspend).not.toHaveBeenCalled()
    })

    it("honors Pause from a synchronous load listener before acquiring playback demand", async () => {
        const { context, buffer, start } = installAudioContext()
        sharedAudioBufferCache.set("pending.mp3", buffer)
        const backend = createBackend()
        backend.addEventListener("loadstart", () => backend.pause())

        await expect(backend.play()).rejects.toMatchObject({ name: "AbortError" })
        expect(context.resume).not.toHaveBeenCalled()
        expect(start).not.toHaveBeenCalled()
        expect(backend.getDecodedData()).toBe(buffer)
    })
})
