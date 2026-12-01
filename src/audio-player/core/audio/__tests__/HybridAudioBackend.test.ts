/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HybridAudioBackend } from "../HybridAudioBackend"
import { createAudioBackend } from "../AudioBackendFactory"

class FakeAudioNode {
    gain = {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setTargetAtTime: vi.fn(function (this: { value: number }, target: number) {
            this.value = target
        }),
    }
    pan = { value: 0 }
    panningModel = "HRTF"
    distanceModel = "inverse"
    refDistance = 1
    maxDistance = 10000
    rolloffFactor = 1
    coneInnerAngle = 360
    coneOuterAngle = 360
    coneOuterGain = 0
    positionX = { value: 0 }
    positionY = { value: 0 }
    positionZ = { value: 0 }
    orientationX = { value: 0 }
    orientationY = { value: 0 }
    orientationZ = { value: 0 }
    connect = vi.fn()
    disconnect = vi.fn()
}

function installAudioContext(initialState: AudioContextState = "suspended") {
    const sources: FakeAudioNode[] = []
    const gains: FakeAudioNode[] = []
    const panners: FakeAudioNode[] = []
    const stereos: FakeAudioNode[] = []
    const track = (list: FakeAudioNode[]) => () => {
        const node = new FakeAudioNode()
        list.push(node)
        return node
    }
    const context = {
        state: initialState,
        currentTime: 0,
        destination: {},
        createPanner: vi.fn(track(panners)),
        createGain: vi.fn(track(gains)),
        createStereoPanner: vi.fn(track(stereos)),
        createMediaElementSource: vi.fn(track(sources)),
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
    return { context, sources, gains, panners, stereos }
}

/** iOS Safari keeps element volume at 1 and ignores writes. */
function simulateIPhoneVolume() {
    Object.defineProperty(HTMLMediaElement.prototype, "volume", {
        configurable: true,
        get: () => 1,
        set: () => {},
    })
}

function createElement(readyState = 0) {
    const audio = document.createElement("audio")
    let state = readyState
    Object.defineProperty(audio, "readyState", { get: () => state, configurable: true })
    const load = vi.spyOn(audio, "load").mockImplementation(() => {})
    const play = vi.spyOn(audio, "play").mockResolvedValue()
    vi.spyOn(audio, "pause").mockImplementation(() => {})
    return {
        audio,
        load,
        play,
        setReadyState: (next: number) => {
            state = next
        },
    }
}

const backends: HybridAudioBackend[] = []
function createBackend(ref: { current: HTMLAudioElement | null }) {
    const backend = new HybridAudioBackend(ref)
    backends.push(backend)
    return backend
}

describe("HybridAudioBackend", () => {
    beforeEach(() => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
    })

    afterEach(async () => {
        for (const backend of backends.splice(0)) backend.destroy()
        await new Promise((resolve) => setTimeout(resolve, 0))
        Reflect.deleteProperty(HTMLMediaElement.prototype, "volume")
        Reflect.deleteProperty(navigator, "audioSession")
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it("is what the factory builds for a hybrid request", () => {
        const { audio } = createElement()
        const backend = createAudioBackend("hybrid", { audioRef: { current: audio } })
        expect(backend.kind).toBe("hybrid")
        expect(backend.getInfo()).toMatchObject({ requested: "hybrid", active: "hybrid" })
        expect(backend.getInfo().capabilities).toMatchObject({
            streaming: true,
            reliableVolume: true,
            preservesPitch: true,
        })
        backend.destroy()
    })

    describe("on desktop browsers (element volume works)", () => {
        it("is the plain HTML5 element: no CORS, no Web Audio", async () => {
            const { context } = installAudioContext()
            const { audio } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setSource("https://any-host.test/a.mp3")
            await backend.play()
            backend.setVolume(0.4)

            expect(audio.hasAttribute("crossorigin")).toBe(false)
            expect(context.createMediaElementSource).not.toHaveBeenCalled()
            expect(audio.volume).toBeCloseTo(0.4)
            expect(backend.getVolume()).toBeCloseTo(0.4)
        })

        it("routes once stereo or 3D is used, keeping the level on the element", async () => {
            const { context, sources, gains, panners } = installAudioContext()
            const { audio } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setStereo(0.5)
            backend.setSource("https://cdn.test/a.mp3")
            expect(audio.crossOrigin).toBe("anonymous")

            await backend.play()
            expect(context.createMediaElementSource).toHaveBeenCalledWith(audio)
            // Desktop applies element volume before the graph, and Automix
            // crossfades by writing it, so the level stays on the element.
            backend.setVolume(0.4)
            expect(audio.volume).toBeCloseTo(0.4)
            expect(gains[0].gain.value).toBe(1)
            backend.setMuted(true)
            expect(audio.muted).toBe(false)
            expect(gains[0].gain.value).toBe(0)

            backend.setPos(2, 0, -1)
            expect(sources[0].connect).toHaveBeenCalledWith(gains[0])
            expect(gains[0].connect).toHaveBeenCalledWith(panners[0])
            expect(panners[0].positionX.value).toBe(2)
            backend.setLiteMode(true)
            expect(panners[0].panningModel).toBe("equalpower")
        })

        it("upgrades an already playing stream at its current position on the first spatial gesture", async () => {
            const { context } = installAudioContext()
            const { audio, load, play } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setSource("https://cdn.test/current.mp3")
            await backend.play()
            Object.defineProperty(audio, "paused", { configurable: true, value: false })
            audio.currentTime = 12
            load.mockImplementation(() => {
                audio.currentTime = 0
            })

            backend.setPos(0, 0, 0)
            backend.setStereo(0)
            expect(load).not.toHaveBeenCalled()
            backend.setPos(-2, 0, 1)
            await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
            expect(play).toHaveBeenCalledTimes(2)
            expect(audio.crossOrigin).toBe("anonymous")
            audio.dispatchEvent(new Event("loadedmetadata"))
            expect(audio.currentTime).toBe(12)
            expect(context.createPanner).toHaveBeenCalledOnce()
            backend.setPos(0, 0, 0)
            backend.setStereo(-0.5)
            expect(load).toHaveBeenCalledOnce()
        })

        it("keeps the native stream audible when a spatial cue cannot resume Web Audio", async () => {
            const { context } = installAudioContext()
            context.resume.mockRejectedValue(
                new DOMException("Gesture required", "NotAllowedError")
            )
            const { audio, load } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setSource("https://cdn.test/current.mp3")
            await backend.play()
            Object.defineProperty(audio, "paused", { configurable: true, value: false })
            backend.setPos(-2, 0, 1)
            await vi.waitFor(() => expect(context.resume).toHaveBeenCalled())
            expect(load).not.toHaveBeenCalled()
            expect(audio.pause).not.toHaveBeenCalled()
            expect(context.createMediaElementSource).not.toHaveBeenCalled()
        })
    })

    describe("on iPhone (element volume ignored)", () => {
        beforeEach(simulateIPhoneVolume)

        it("requests CORS before the first fetch, and refetches a non-CORS load", () => {
            installAudioContext()
            const fresh = createElement()
            createBackend({ current: fresh.audio }).setSource("https://cdn.test/a.mp3")
            expect(fresh.audio.crossOrigin).toBe("anonymous")
            expect(fresh.audio.getAttribute("src")).toBe("https://cdn.test/a.mp3")
            expect(fresh.load).not.toHaveBeenCalled()

            const preloaded = createElement()
            preloaded.audio.setAttribute("src", "https://cdn.test/a.mp3")
            createBackend({ current: preloaded.audio }).setSource("https://cdn.test/a.mp3")
            expect(preloaded.audio.crossOrigin).toBe("anonymous")
            expect(preloaded.load).toHaveBeenCalledOnce()
        })

        it("routes through Web Audio so volume, fades and the silent switch work", async () => {
            const session = { type: "auto" }
            Object.defineProperty(navigator, "audioSession", { value: session, configurable: true })
            const { context, sources, gains, stereos } = installAudioContext()
            const { audio } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setSource("https://cdn.test/a.mp3")
            // The engine's probe reads this back; it must not report a dead slider.
            backend.setVolume(0.3)
            expect(backend.getVolume()).toBeCloseTo(0.3)

            await backend.play()

            expect(session.type).toBe("playback")
            expect(context.resume).toHaveBeenCalled()
            expect(context.createMediaElementSource).toHaveBeenCalledWith(audio)
            // The centered stream reaches stereo with its original channels.
            expect(context.createPanner).not.toHaveBeenCalled()
            expect(sources[0].connect).toHaveBeenCalledWith(gains[0])
            expect(gains[1].connect).toHaveBeenCalledWith(stereos[0])
            expect(gains[0].gain.value).toBeCloseTo(0.3)
            backend.setOutputGain(0.5)
            expect(gains[0].gain.value).toBeCloseTo(0.15)
            backend.setMuted(true)
            expect(gains[0].gain.value).toBe(0)
            expect(backend.isMuted()).toBe(true)
        })

        it("plays a CORS-refusing host before routing by retrying on the same element", async () => {
            const { context } = installAudioContext()
            const { audio, load, play, setReadyState } = createElement(0)
            const backend = createBackend({ current: audio })
            const onError = vi.fn()
            backend.addEventListener("error", onError)
            backend.setSource("https://no-cors.test/a.mp3")
            void backend.play()

            audio.dispatchEvent(new Event("error"))
            expect(onError).not.toHaveBeenCalled()
            expect(audio.hasAttribute("crossorigin")).toBe(false)
            expect(load).toHaveBeenCalled()
            expect(play).toHaveBeenCalledTimes(2)

            setReadyState(1)
            audio.dispatchEvent(new Event("loadedmetadata"))
            expect(context.createMediaElementSource).not.toHaveBeenCalled()

            // The next track asks for CORS again and is routed when allowed.
            backend.setSource("https://cdn.test/b.mp3")
            expect(audio.crossOrigin).toBe("anonymous")
            await backend.play()
            expect(context.createMediaElementSource).toHaveBeenCalledWith(audio)
        })

        it("moves a CORS-refusing track to a fresh element once the first is routed", async () => {
            const { context } = installAudioContext()
            const { audio } = createElement(1)
            const ref = { current: audio as HTMLAudioElement | null }
            const fresh = createElement(0)
            vi.stubGlobal(
                "Audio",
                vi.fn(function () {
                    return fresh.audio
                })
            )
            const backend = createBackend(ref)
            const onError = vi.fn()
            const onPlaying = vi.fn()
            backend.addEventListener("error", onError)
            backend.addEventListener("playing", onPlaying)
            backend.setSource("https://cdn.test/a.mp3")
            backend.setLoop(true)
            await backend.play()
            expect(context.createMediaElementSource).toHaveBeenCalledWith(audio)

            backend.setSource("https://no-cors.test/b.mp3")
            const playing = backend.play()
            audio.dispatchEvent(new Event("error"))

            // Silent recovery: no error, the engine's ref now points at the fresh element.
            expect(onError).not.toHaveBeenCalled()
            expect(ref.current).toBe(fresh.audio)
            expect(fresh.audio.getAttribute("src")).toBe("https://no-cors.test/b.mp3")
            expect(fresh.audio.hasAttribute("crossorigin")).toBe(false)
            expect(fresh.audio.loop).toBe(true)
            expect(fresh.play).toHaveBeenCalled()
            expect(audio.hasAttribute("src")).toBe(false)
            await expect(playing).resolves.toBeUndefined()

            // Listeners moved with it.
            fresh.audio.dispatchEvent(new Event("playing"))
            expect(onPlaying).toHaveBeenCalled()
            audio.dispatchEvent(new Event("playing"))
            expect(onPlaying).toHaveBeenCalledTimes(1)
        })

        it("reports a genuine failure once and asks for CORS again next time", () => {
            installAudioContext()
            const { audio } = createElement(0)
            const backend = createBackend({ current: audio })
            const onError = vi.fn()
            backend.addEventListener("error", onError)
            backend.setSource("https://cdn.test/missing.mp3")

            audio.dispatchEvent(new Event("error"))
            audio.dispatchEvent(new Event("error"))
            expect(onError).toHaveBeenCalledOnce()

            backend.setSource("https://cdn.test/next.mp3")
            expect(audio.crossOrigin).toBe("anonymous")
        })

        it("reports autoplay blocked instead of playing into a stopped context", async () => {
            const { context } = installAudioContext()
            context.resume.mockImplementation(async () => {})
            const { audio } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setSource("https://cdn.test/a.mp3")

            await expect(backend.play()).rejects.toMatchObject({ name: "NotAllowedError" })
            expect(audio.pause).toHaveBeenCalled()
        })

        it("plays as the HTML5 backend, and says why, without Web Audio", async () => {
            const { audio } = createElement(1)
            const backend = createBackend({ current: audio })
            backend.setSource("https://cdn.test/a.mp3")
            await backend.play()

            expect(backend.getInfo().fallbackReason).toMatch(/AudioContext/)
            expect(backend.getInfo().capabilities.reliableVolume).toBe(false)
            expect(backend.supportsSpatial()).toBe(false)
            backend.setSource("https://cdn.test/b.mp3")
            expect(audio.hasAttribute("crossorigin")).toBe(false)
        })
    })
})
