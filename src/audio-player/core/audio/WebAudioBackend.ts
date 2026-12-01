import type { BufferedRange, DistanceModelType } from "../../types"
import type {
    AudioBackend,
    AudioBackendErrorCode,
    AudioBackendEvent,
    AudioBackendInfo,
    AudioBackendKind,
} from "./AudioBackend"
import { DEFAULT_PLAYBACK_RATE, sanitizePlaybackRate } from "./AudioBackend"
import {
    getAudioCacheRevision,
    retainAudioBufferCache,
    sharedAudioBufferCache,
    sharedAudioStorageCache,
} from "./audioCaches"
import {
    AudioResourceLimitError,
    decodedBytes,
    estimateWavDecodedBytes,
    getAudioResourcePolicy,
    readBoundedAudio,
    trackActiveAudioBuffer,
    withAudioLoad,
    type AudioLoadJob,
} from "./audioResources"
import { applyAudioSessionType } from "./audioSession"
import {
    hasLiveSharedAudioContext,
    retainAudioContext,
    type AudioContextLease,
} from "./sharedAudioContext"
import { rampParam } from "./parameterRamp"
import { SpatialPanner } from "./SpatialPanner"

export const WEBAUDIO_CAPABILITIES = {
    streaming: false,
    preciseTiming: true,
    reliableVolume: true,
    decodeAhead: true,
    requiresCors: true,
    progressiveBuffered: false,
    stereoPanning: true,
    preservesPitch: true,
} as const

/**
 * Safari Audio Session type held while this backend owns a context. Plain
 * Web Audio is silenced by the iPhone ring/silent switch; `"playback"` keeps
 * it audible, matching what listeners expect from a media player.
 */
const AUDIO_SESSION_TYPE = "playback"

/** Context failures can switch backend; codec, network and resource errors cannot. */
export class AudioContextUnavailableError extends Error {
    constructor(cause: unknown) {
        const message =
            typeof cause === "object" &&
            cause !== null &&
            "message" in cause &&
            typeof cause.message === "string"
                ? cause.message
                : "unknown failure"
        super(`Web Audio context unavailable: ${message}`)
        this.name = "NotSupportedError"
    }
}

type Voice = { source: AudioBufferSourceNode; gain: GainNode }

function stopVoice(source: AudioBufferSourceNode, when = 0): void {
    try {
        source.stop(when)
    } catch {
        // An outgoing source can finish before its ended event is delivered.
    }
}

type WebAudioState = "idle" | "loading" | "ready" | "playing" | "paused" | "ended" | "error"

/** Default spatial audio values matching Howler.js conventions. */
const DEFAULT_SPATIAL = {
    stereo: 0,
    pos: [0, 0, 0] as [number, number, number],
    orientation: [1, 0, 0] as [number, number, number],
    rate: DEFAULT_PLAYBACK_RATE,
    distanceModel: "inverse" as DistanceModelType,
    refDistance: 1,
    maxDistance: 10000,
    rolloffFactor: 1,
    coneInnerAngle: 360,
    coneOuterAngle: 360,
    coneOuterGain: 0,
    liteMode: false,
}

function namedError(name: string, message: string): Error {
    const error = new Error(message)
    error.name = name
    return error
}

function isNamedError(error: unknown, name: string): boolean {
    return typeof error === "object" && error !== null && "name" in error && error.name === name
}

function getAudioContextCtor(): typeof AudioContext | undefined {
    if (typeof window === "undefined") return undefined
    return (
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    )
}

/**
 * Web Audio playback backend: fetch + decodeAudioData into an AudioBuffer,
 * played through a per-source seek fade, output gain and optional spatial processing.
 *
 * Spatial audio features (Howler.js-style API):
 * - Stereo panning via StereoPannerNode (-1 left to 1 right)
 * - 3D positioning via PannerNode with HRTF (default) or equalpower (lite mode)
 * - Source orientation for directional audio
 * - Distance modeling (inverse/linear/exponential) with refDistance, maxDistance, rolloffFactor
 * - Cone settings for directional audio (coneInnerAngle, coneOuterAngle, coneOuterGain)
 * - Playback rate control (0.5 to 4.0)
 * - Centered playback bypasses the 3D panner in both modes.
 *
 * Synthesizes the media-element events the engine hook expects, so the hook's
 * state machine is identical to the html5 path. Key semantic mappings:
 * - pause = stop the source node and remember the offset (not ctx.suspend(),
 *   which is context-global and would ambiguate the autoplay check).
 * - seek while playing = silently swap in a new source node at the offset.
 * - native loop = `source.loop`, which (like the html5 `loop` attribute)
 *   suppresses the `ended` event — repeat-one relies on that.
 * - volume = GainNode, so programmatic volume works on iOS Safari.
 * - speed keeps the natural pitch: a non-1x rate starts as varispeed, then
 *   swaps (silently, like a seek) to a time-stretched copy played at 1x.
 * - the Safari Audio Session is set to "playback" before the context exists,
 *   so the iPhone silent switch does not mute it.
 *
 * A monotonic `generation` invalidates active-source fetch/decode/play when
 * the source changes — the backend-level mirror of the hook's playbackToken.
 * Preloads have independent abort signals and survive source changes.
 * A separate playback token lets pause cancel pending play without cancelling
 * the download or discarding its decoded buffer.
 */
export class WebAudioBackend implements AudioBackend {
    readonly kind: AudioBackendKind = "webaudio"

    private info: AudioBackendInfo
    private ctx: AudioContext | null = null
    private contextLease: AudioContextLease | null = null
    private gain: GainNode | null = null
    private spatial: SpatialPanner | null = null
    private get panner(): PannerNode | null {
        return this.spatial?.panner ?? null
    }
    private stereoPanner: StereoPannerNode | null = null
    private voice: Voice | null = null
    /** Includes outgoing sources until their scheduled seek fades finish. */
    private voices = new Set<Voice>()
    private buffer: AudioBuffer | null = null
    private srcUrl: string | null = null
    private state: WebAudioState = "idle"
    /** Playback position while not playing; start offset while playing. */
    private offset = 0
    private startedAtCtxTime = 0
    private volume = 1
    private outputGain = 1
    private muted = false
    private loopFlag = false
    private lastError: AudioBackendErrorCode | null = null
    private generation = 0
    private playbackToken = 0
    private loadPromise: Promise<void> | null = null
    private fetchAbort: AbortController | null = null
    private releaseBufferCache: (() => void) | null = null
    private preloadAborts = new Map<string, AbortController>()
    /** In-flight preload decodes, so load() can adopt them instead of re-fetching. */
    private preloadPromises = new Map<string, Promise<AudioBuffer | null>>()
    private listeners = new Map<AudioBackendEvent, Set<() => void>>()
    private restoreAudioSession: (() => void) | null = null
    /** Time-stretched copies of the active buffer, by rate. */
    private stretched = new Map<number, AudioBuffer>()
    private stretchedFor: AudioBuffer | null = null
    private stretchJob: { rate: number; abort: AbortController } | null = null
    /** Rates whose stretch failed for the active buffer; they stay varispeed. */
    private stretchFailed = new Set<number>()
    /** Whether the live source plays a stretched copy at 1x. */
    private sourceStretched = false

    // Spatial audio state
    private stereoPan = DEFAULT_SPATIAL.stereo
    private position: [number, number, number] = [...DEFAULT_SPATIAL.pos]
    private orientation: [number, number, number] = [...DEFAULT_SPATIAL.orientation]
    private rate = DEFAULT_SPATIAL.rate
    private distanceModel: DistanceModelType = DEFAULT_SPATIAL.distanceModel
    private refDistance = DEFAULT_SPATIAL.refDistance
    private maxDistance = DEFAULT_SPATIAL.maxDistance
    private rolloffFactor = DEFAULT_SPATIAL.rolloffFactor
    private coneInnerAngle = DEFAULT_SPATIAL.coneInnerAngle
    private coneOuterAngle = DEFAULT_SPATIAL.coneOuterAngle
    private coneOuterGain = DEFAULT_SPATIAL.coneOuterGain
    private liteMode = DEFAULT_SPATIAL.liteMode

    constructor(info: AudioBackendInfo) {
        this.info = info
    }

    private emit(event: AudioBackendEvent): void {
        const handlers = this.listeners.get(event)
        if (!handlers) return
        for (const handler of Array.from(handlers)) handler()
    }

    private ensureContext(): AudioContext {
        try {
            return this.createContext()
        } catch (error) {
            this.releaseContext()
            throw new AudioContextUnavailableError(error)
        }
    }

    private createContext(): AudioContext {
        if (this.ctx && this.ctx.state !== "closed") return this.ctx
        if (this.ctx) {
            this.stopSourceNode()
            this.releaseContext()
        }
        const Ctor = getAudioContextCtor()
        if (!Ctor) throw namedError("NotSupportedError", "Web Audio API unavailable.")
        // Choose the session before a context exists: switching it under a
        // live context can retune iOS hardware and shift every voice's pitch.
        if (!this.restoreAudioSession && !hasLiveSharedAudioContext())
            this.restoreAudioSession = applyAudioSessionType(AUDIO_SESSION_TYPE)
        this.contextLease = retainAudioContext(Ctor)
        this.ctx = this.contextLease.context

        this.gain = this.ctx.createGain()
        this.gain.gain.value = this.muted ? 0 : this.volume * this.outputGain
        if (typeof this.ctx.createStereoPanner === "function") {
            this.stereoPanner = this.ctx.createStereoPanner()
            this.stereoPanner.pan.value = this.stereoPan
            this.stereoPanner.connect(this.ctx.destination)
        }
        this.spatial = new SpatialPanner(
            this.ctx,
            this.gain,
            this.stereoPanner ?? this.ctx.destination
        )
        this.spatial.setPosition(this.position, this.configurePanner)
        return this.ctx
    }

    private configurePanner = (panner: PannerNode): void => {
        panner.panningModel = this.liteMode ? "equalpower" : "HRTF"
        panner.distanceModel = this.distanceModel
        panner.refDistance = this.refDistance
        panner.maxDistance = this.maxDistance
        panner.rolloffFactor = this.rolloffFactor
        panner.coneInnerAngle = this.coneInnerAngle
        panner.coneOuterAngle = this.coneOuterAngle
        panner.coneOuterGain = this.coneOuterGain
        panner.orientationX.value = this.orientation[0]
        panner.orientationY.value = this.orientation[1]
        panner.orientationZ.value = this.orientation[2]
    }

    private cachePut(url: string, buffer: AudioBuffer): void {
        sharedAudioBufferCache.set(url, buffer)
    }

    private cacheTouch(url: string): AudioBuffer | null {
        return sharedAudioBufferCache.get(url)
    }

    /** Stop both the live source and any outstanding seek tails without emitting events. */
    private stopSourceNode(): void {
        this.voice = null
        for (const { source, gain } of this.voices) {
            source.onended = null
            stopVoice(source)
            source.disconnect()
            gain.disconnect()
        }
        this.voices.clear()
        void this.contextLease?.setActive(false).catch(() => {})
    }

    private abortFetch(): void {
        if (this.fetchAbort) {
            this.fetchAbort.abort()
            this.fetchAbort = null
        }
    }

    private failLoad(code: AudioBackendErrorCode, url: string): void {
        this.buffer = null
        trackActiveAudioBuffer(this, null)
        this.lastError = code
        this.state = "error"
        // Evict so a retry() → load() genuinely re-fetches.
        if (code !== "backend-unavailable") sharedAudioBufferCache.delete(url)
        this.emit("error")
    }

    /** Preflight known sizes and validate decoded PCM before adopting or caching it. */
    private async decodeArrayBuffer(data: ArrayBuffer, job: AudioLoadJob): Promise<AudioBuffer> {
        if (data.byteLength > job.policy.maxEncodedBytes) throw new AudioResourceLimitError()
        const ctx = this.ensureContext()
        const estimate = estimateWavDecodedBytes(data, ctx.sampleRate)
        if (estimate !== null && estimate > job.policy.maxDecodedBytes)
            throw new AudioResourceLimitError()
        job.encodedBytes = data.byteLength * 2
        job.decoding = true
        try {
            // The decoder consumes its input; retain the original for a successful disk write.
            const buffer = await ctx.decodeAudioData(data.slice(0))
            if (decodedBytes(buffer) > job.policy.maxDecodedBytes)
                throw new AudioResourceLimitError()
            return buffer
        } finally {
            job.decoding = false
            job.encodedBytes = data.byteLength
        }
    }

    /** Fetch a bounded body and suppress failures belonging to cancelled load lifecycles. */
    private async fetchNetworkArrayBuffer(
        url: string,
        current: () => boolean,
        job: AudioLoadJob,
        reportErrors = true,
        signal?: AbortSignal,
        reload = false
    ): Promise<ArrayBuffer | null> {
        const abort = signal ? null : new AbortController()
        const fetchSignal = signal ?? abort?.signal
        if (abort) this.fetchAbort = abort
        try {
            const response = await fetch(url, {
                mode: "cors",
                signal: fetchSignal,
                ...(reload ? { cache: "reload" as const } : {}),
            })
            if (!current() || fetchSignal?.aborted) return null
            if (!response.ok) {
                if (reportErrors) this.failLoad("src-not-supported", url)
                return null
            }
            const data = await readBoundedAudio(
                response,
                job.policy.maxEncodedBytes,
                fetchSignal,
                (bytes) => {
                    job.encodedBytes = bytes
                }
            )
            if (!current() || fetchSignal?.aborted) return null
            return data
        } catch (error: unknown) {
            if (!current() || fetchSignal?.aborted) return null
            if (isNamedError(error, "AbortError")) return null
            // Includes CORS rejections, which surface as opaque network errors.
            if (reportErrors)
                this.failLoad(
                    error instanceof AudioResourceLimitError ? "src-not-supported" : "network",
                    url
                )
            return null
        } finally {
            if (abort && this.fetchAbort === abort) this.fetchAbort = null
        }
    }

    /** Load memory/disk/network in order, recovering corrupt disk bytes once within a load slot. */
    private async loadBufferWaterfall(
        url: string,
        current: () => boolean,
        reportErrors = true,
        signal?: AbortSignal
    ): Promise<AudioBuffer | null> {
        const revision = getAudioCacheRevision()
        const memoryHit = this.cacheTouch(url)
        if (memoryHit && decodedBytes(memoryHit) <= getAudioResourcePolicy().maxDecodedBytes)
            return memoryHit
        return withAudioLoad(async (job) => {
            if (!current()) return null
            try {
                let retryingDisk = false
                // Reserve for a disk read too; the bounded reader limits actual bytes.
                job.encodedBytes = job.policy.maxEncodedBytes * 2
                const diskHit = await sharedAudioStorageCache.getArrayBuffer(
                    url,
                    job.policy.maxEncodedBytes
                )
                job.encodedBytes = diskHit?.byteLength ?? 0
                if (!current()) return null
                if (diskHit) {
                    try {
                        const buffer = await this.decodeArrayBuffer(diskHit, job)
                        if (!current()) return null
                        if (revision === getAudioCacheRevision()) this.cachePut(url, buffer)
                        return buffer
                    } catch (error) {
                        if (!current()) return null
                        if (
                            error instanceof AudioResourceLimitError ||
                            error instanceof AudioContextUnavailableError
                        )
                            throw error
                        await sharedAudioStorageCache.delete(url)
                        if (!current()) return null
                        // Bad cached bytes get exactly one fresh network attempt.
                        retryingDisk = true
                    }
                }
                job.encodedBytes = 0
                const networkData = await this.fetchNetworkArrayBuffer(
                    url,
                    current,
                    job,
                    reportErrors,
                    signal,
                    retryingDisk
                )
                if (!networkData || !current()) return null
                const buffer = await this.decodeArrayBuffer(networkData, job)
                if (!current()) return null
                if (revision === getAudioCacheRevision()) {
                    this.cachePut(url, buffer)
                    // Hold the concurrency slot until Cache API has consumed the encoded bytes.
                    job.encodedBytes = networkData.byteLength * 2
                    await sharedAudioStorageCache.putArrayBuffer(url, networkData)
                }
                return current() ? buffer : null
            } catch (error) {
                if (current() && reportErrors)
                    this.failLoad(
                        error instanceof AudioContextUnavailableError
                            ? "backend-unavailable"
                            : error instanceof AudioResourceLimitError
                              ? "src-not-supported"
                              : "decode",
                        url
                    )
                return null
            }
        })
    }

    private async fetchAndDecode(url: string, gen: number): Promise<void> {
        const buffer = await this.loadBufferWaterfall(url, () => gen === this.generation)
        if (buffer && gen === this.generation) this.completeLoad(buffer)
    }

    /** Adopt a decoded buffer as the active source and announce readiness. */
    private completeLoad(buffer: AudioBuffer): void {
        this.buffer = buffer
        trackActiveAudioBuffer(this, buffer)
        this.state = "ready"
        this.emit("loadedmetadata")
        this.emit("progress")
        this.emit("canplay")
        this.emit("canplaythrough")
    }

    /**
     * Wait for an in-flight preload of the same URL instead of starting a
     * second fetch+decode. Falls back to a real load when the preload failed
     * or was aborted, so errors surface through the normal path.
     */
    private async adoptPreload(
        url: string,
        pending: Promise<AudioBuffer | null>,
        gen: number
    ): Promise<void> {
        const buffer = await pending
        if (gen !== this.generation) return
        if (buffer) {
            this.completeLoad(buffer)
            return
        }
        await this.fetchAndDecode(url, gen)
    }

    /** Start (or restart) playback of the decoded buffer at `offset` seconds. */
    private startSource(offset: number): void {
        const ctx = this.ensureContext()
        const buffer = this.buffer
        if (!buffer || !this.gain) return
        const source = ctx.createBufferSource()
        const stretched = this.stretchedCopy(buffer)
        source.buffer = stretched ?? buffer
        source.loop = this.loopFlag
        source.playbackRate.value = stretched ? 1 : this.rate

        // Give each buffer its own envelope so scrubbing can overlap two
        // playheads without touching the user's volume, mute or mixer fade.
        const gain = ctx.createGain()
        const voice = { source, gain }
        if (this.voices.size || offset > 0) {
            gain.gain.value = 0
            rampParam(ctx, gain.gain, 1)
        }
        source.connect(gain)
        gain.connect(this.gain)
        source.onended = () => {
            if (!this.voices.delete(voice)) return
            source.disconnect()
            gain.disconnect()
            if (this.voice === voice) this.voice = null
            if (this.voices.size) return
            void this.contextLease?.setActive(false).catch(() => {})
            this.offset = buffer.duration
            this.state = "ended"
            this.emit("ended")
        }
        const clamped = Math.max(0, Math.min(offset, buffer.duration))
        // The stretched copy runs 1/rate as long, so its offset scales too.
        source.start(0, stretched ? Math.min(clamped / this.rate, stretched.duration) : clamped)
        if (this.voice) {
            const end = rampParam(ctx, this.voice.gain.gain, 0)
            stopVoice(this.voice.source, end)
        }
        this.voices.add(voice)
        this.voice = voice
        this.sourceStretched = stretched !== null
        void this.contextLease?.setActive(true).catch(() => {})
        this.offset = clamped
        this.startedAtCtxTime = ctx.currentTime
        this.state = "playing"
        if (!stretched) this.requestStretch(buffer, this.rate)
    }

    /** The ready time-stretched copy of `buffer` at the current rate, if any. */
    private stretchedCopy(buffer: AudioBuffer): AudioBuffer | null {
        if (this.rate === DEFAULT_PLAYBACK_RATE || this.stretchedFor !== buffer) return null
        return this.stretched.get(this.rate) ?? null
    }

    /** Forget stretched copies when the active buffer changes or the backend stops. */
    private resetStretch(): void {
        this.stretchJob?.abort.abort()
        this.stretchJob = null
        this.stretched.clear()
        this.stretchFailed.clear()
        this.stretchedFor = null
        this.sourceStretched = false
    }

    /**
     * Build a pitch-preserving copy for `rate` in the background, then swap
     * the live varispeed source onto it at the same media position.
     */
    private requestStretch(buffer: AudioBuffer, rate: number): void {
        if (rate === DEFAULT_PLAYBACK_RATE) return
        if (this.stretchedFor !== buffer) {
            this.resetStretch()
            this.stretchedFor = buffer
        }
        if (this.stretched.has(rate) || this.stretchFailed.has(rate)) return
        if (this.stretchJob?.rate === rate) return
        this.stretchJob?.abort.abort()
        const ctx = this.ctx
        if (!ctx) return
        const abort = new AbortController()
        const job = { rate, abort }
        this.stretchJob = job
        // Loaded on first use: only non-1x Web Audio playback needs it.
        void import("./timeStretch")
            .then(({ timeStretchBuffer }) =>
                timeStretchBuffer(ctx, buffer, rate, {
                    signal: abort.signal,
                    maxBytes: getAudioResourcePolicy().maxDecodedBytes,
                })
            )
            .catch(() => null)
            .then((result) => {
                if (this.stretchJob === job) this.stretchJob = null
                if (abort.signal.aborted || this.stretchedFor !== buffer) return
                if (!result) {
                    this.stretchFailed.add(rate)
                    return
                }
                this.stretched.set(rate, result)
                // Swap only a live varispeed source still playing this rate.
                if (
                    this.state === "playing" &&
                    this.buffer === buffer &&
                    this.rate === rate &&
                    !this.sourceStretched
                ) {
                    this.startSource(this.getCurrentTime())
                }
            })
    }

    /** Resume and await loading, starting a source only while this playback request remains valid. */
    private async playInternal(): Promise<void> {
        if (!this.srcUrl) {
            throw namedError("NotSupportedError", "No audio source set.")
        }
        const token = this.playbackToken
        const ctx = this.ensureContext()
        // Kick off the load before any await so the download starts inside the
        // user gesture's synchronous window.
        if (!this.buffer && this.state !== "loading") {
            this.load()
        }
        const gen = this.generation
        const assertCurrentPlayback = () => {
            if (gen !== this.generation || token !== this.playbackToken) {
                throw namedError(
                    "AbortError",
                    "Playback cancelled or source changed during play()."
                )
            }
        }
        // load() emits synchronous events whose listeners can pause playback.
        assertCurrentPlayback()

        let resumed = false
        let resumeError: unknown
        try {
            await this.contextLease!.setActive(true, true)
            resumed = true
        } catch (error) {
            resumeError = error
        }
        // A stale request must not release a newer play request's demand or
        // report a cancelled resume as an autoplay failure.
        assertCurrentPlayback()
        // resume() can resolve while the context stays suspended (no gesture);
        // treat that as autoplay-blocked so the hook's affordance shows.
        if (!resumed || ctx.state !== "running") {
            void this.contextLease?.setActive(false).catch(() => {})
            if (
                (!resumed && !isNamedError(resumeError, "NotAllowedError")) ||
                ctx.state === "closed"
            ) {
                throw new AudioContextUnavailableError(
                    resumeError ?? new Error("AudioContext is closed.")
                )
            }
            throw namedError("NotAllowedError", "AudioContext requires a user gesture to start.")
        }
        if (!this.buffer) {
            this.emit("waiting")
            await this.loadPromise
            assertCurrentPlayback()
            if (!this.buffer) {
                void this.contextLease?.setActive(false).catch(() => {})
                throw namedError("NotSupportedError", "Audio failed to load or decode.")
            }
        }

        if (this.state === "playing") return

        // Like the html5 element, playing an ended track restarts it.
        const duration = this.buffer.duration
        const startAt = this.state === "ended" || this.offset >= duration ? 0 : this.offset
        assertCurrentPlayback()
        this.startSource(startAt)
        this.emit("play")
        this.emit("playing")
    }

    isAttached(): boolean {
        return true
    }

    setSource(src: string | null): void {
        // Store the trimmed form so load()'s decode-cache and preload lookups
        // use the same key preload() trims to.
        const next = src && src.trim().length > 0 ? src.trim() : null
        this.generation += 1
        this.abortFetch()
        this.stopSourceNode()
        this.srcUrl = next
        this.buffer = null
        this.resetStretch()
        trackActiveAudioBuffer(this, null)
        this.offset = 0
        this.lastError = null
        this.loadPromise = null
        this.state = "idle"
    }

    /** Replace the current load generation and reuse eligible memory or preload results. */
    load(): void {
        this.generation += 1
        const gen = this.generation
        this.abortFetch()
        this.stopSourceNode()
        this.buffer = null
        this.resetStretch()
        trackActiveAudioBuffer(this, null)
        this.offset = 0
        this.lastError = null
        this.emit("loadstart")
        const url = this.srcUrl
        if (!url) {
            this.state = "idle"
            this.loadPromise = null
            return
        }
        this.releaseBufferCache ??= retainAudioBufferCache()
        const cached = this.cacheTouch(url)
        if (cached && decodedBytes(cached) <= getAudioResourcePolicy().maxDecodedBytes) {
            this.completeLoad(cached)
            this.loadPromise = Promise.resolve()
            return
        }
        this.state = "loading"
        const pending = this.preloadPromises.get(url)
        this.loadPromise = pending
            ? this.adoptPreload(url, pending, gen)
            : this.fetchAndDecode(url, gen)
    }

    clearSource(): void {
        this.setSource(null)
    }

    play(): Promise<void> {
        return this.playInternal()
    }

    /** Cancel pending playback and stop an active source without cancelling its buffer load. */
    pause(): void {
        this.playbackToken += 1
        const wasPlaying = this.state === "playing"
        if (wasPlaying) this.offset = this.getCurrentTime()
        // Pending play owns context demand even before a source node exists.
        this.stopSourceNode()
        if (!wasPlaying) return
        this.state = "paused"
        this.emit("pause")
    }

    getCurrentTime(): number {
        const duration = this.buffer?.duration ?? 0
        if (this.state === "playing" && this.ctx) {
            const elapsed = this.ctx.currentTime - this.startedAtCtxTime
            const position = this.offset + elapsed * this.rate
            if (this.loopFlag && duration > 0) {
                return position % duration
            }
            return Math.min(position, duration)
        }
        return this.offset
    }

    setCurrentTime(seconds: number): void {
        if (!Number.isFinite(seconds)) return
        const duration = this.buffer?.duration ?? 0
        if (duration <= 0) {
            this.offset = Math.max(0, seconds)
            return
        }
        const clamped = Math.max(0, Math.min(duration, seconds))
        if (this.state === "playing") {
            // Silent source swap — html5 fires only seeking/seeked here, which
            // the engine hook does not listen to.
            this.startSource(clamped)
            return
        }
        this.offset = clamped
        if (this.state === "ended" && clamped < duration) {
            this.state = "paused"
        }
        this.emit("timeupdate")
    }

    getDuration(): number {
        return this.buffer?.duration ?? 0
    }

    isPaused(): boolean {
        return this.state !== "playing"
    }

    isEnded(): boolean {
        return this.state === "ended"
    }

    hasMetadata(): boolean {
        return this.buffer !== null
    }

    /** Clamp and store the user's level while retaining mixer output gain and mute. */
    setVolume(value: number): void {
        if (!Number.isFinite(value)) return
        this.volume = Math.max(0, Math.min(1, value))
        this.applyGain()
    }

    getVolume(): number {
        return this.volume
    }

    isMuted(): boolean {
        return this.muted
    }

    /** Silence the gain node without changing the stored level or mixer output gain. */
    setMuted(muted: boolean): void {
        this.muted = muted
        this.applyGain()
    }

    /** Apply independent 0–1 mixer gain, including before decoding or creating a gain node. */
    setOutputGain(gain: number): void {
        this.outputGain = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 0
        this.applyGain()
    }

    private applyGain(): void {
        if (this.ctx && this.gain)
            rampParam(this.ctx, this.gain.gain, this.muted ? 0 : this.volume * this.outputGain)
    }

    setLoop(loop: boolean): void {
        if (loop === this.loopFlag) return
        // Re-anchor the position math before changing wrap behavior so
        // getCurrentTime() stays correct across the toggle.
        if (this.state === "playing" && this.ctx) {
            this.offset = this.getCurrentTime()
            this.startedAtCtxTime = this.ctx.currentTime
        }
        this.loopFlag = loop
        if (this.voice) this.voice.source.loop = loop
    }

    getBufferedRanges(): BufferedRange[] {
        const duration = this.buffer?.duration ?? 0
        if (duration <= 0) return []
        return [{ start: 0, end: duration }]
    }

    getError(): AudioBackendErrorCode | null {
        return this.lastError
    }

    getDecodedData(): AudioBuffer | null {
        return this.buffer
    }

    addEventListener(event: AudioBackendEvent, handler: () => void): void {
        let handlers = this.listeners.get(event)
        if (!handlers) {
            handlers = new Set()
            this.listeners.set(event, handlers)
        }
        handlers.add(handler)
    }

    removeEventListener(event: AudioBackendEvent, handler: () => void): void {
        this.listeners.get(event)?.delete(handler)
    }

    preload(url: string): void {
        const trimmed = url.trim()
        if (!trimmed) return
        this.releaseBufferCache ??= retainAudioBufferCache()
        if (sharedAudioBufferCache.has(trimmed) || this.preloadPromises.has(trimmed)) {
            return
        }
        const abort = new AbortController()
        this.preloadAborts.set(trimmed, abort)
        const run = async (): Promise<AudioBuffer | null> => {
            try {
                const buffer = await this.loadBufferWaterfall(
                    trimmed,
                    () => !abort.signal.aborted,
                    false,
                    abort.signal
                )
                if (abort.signal.aborted) return null
                return buffer
            } catch {
                // Preload is best-effort; failures surface on the real load.
                return null
            } finally {
                if (this.preloadAborts.get(trimmed) === abort) {
                    this.preloadAborts.delete(trimmed)
                    this.preloadPromises.delete(trimmed)
                }
            }
        }
        this.preloadPromises.set(trimmed, run())
    }

    releasePreload(): void {
        for (const abort of this.preloadAborts.values()) abort.abort()
        this.preloadAborts.clear()
        this.preloadPromises.clear()
    }

    getMediaElement(): HTMLAudioElement | null {
        return null
    }

    getInfo(): AudioBackendInfo {
        return {
            ...this.info,
            capabilities: {
                ...this.info.capabilities,
                stereoPanning: this.ctx
                    ? this.stereoPanner !== null
                    : typeof getAudioContextCtor()?.prototype?.createStereoPanner === "function",
            },
        }
    }

    destroy(): void {
        this.generation += 1
        this.abortFetch()
        this.stopSourceNode()
        this.releasePreload()
        this.releaseBufferCache?.()
        this.releaseBufferCache = null
        this.buffer = null
        this.resetStretch()
        trackActiveAudioBuffer(this, null)
        this.offset = 0
        this.lastError = null
        this.loadPromise = null
        this.state = "idle"

        this.releaseContext()
        // Revivable by design: the next load()/play() lazily recreates the
        // context (required for React StrictMode unmount/remount cycles).
    }

    /** Release partial graphs too when context or node construction fails. */
    private releaseContext(): void {
        this.spatial?.disconnect()
        this.spatial = null
        for (const node of [this.stereoPanner, this.gain]) {
            try {
                node?.disconnect()
            } catch {
                // Already disconnected.
            }
        }
        this.stereoPanner = null
        this.gain = null
        this.contextLease?.release()
        this.contextLease = null
        this.ctx = null
        this.restoreAudioSession?.()
        this.restoreAudioSession = null
    }

    // ===================== SPATIAL AUDIO METHODS =====================
    // Full Web Audio API implementation with PannerNode + StereoPannerNode

    supportsSpatial(): boolean {
        return this.spatial?.supported ?? true
    }

    setStereo(pan: number): void {
        if (!Number.isFinite(pan)) return
        this.stereoPan = Math.max(-1, Math.min(1, pan))
        if (this.ctx && this.stereoPanner)
            rampParam(this.ctx, this.stereoPanner.pan, this.stereoPan)
    }

    getStereo(): number {
        return this.stereoPan
    }

    setPos(x: number, y: number, z: number, durationMs = 0): void {
        if (![x, y, z, durationMs].every(Number.isFinite)) return
        this.position = [x, y, z]
        this.spatial?.setPosition(this.position, this.configurePanner, durationMs)
    }

    getPos(): [number, number, number] {
        return this.position
    }

    setOrientation(x: number, y: number, z: number): void {
        this.orientation = [x, y, z]
        if (this.panner) {
            this.panner.orientationX.value = x
            this.panner.orientationY.value = y
            this.panner.orientationZ.value = z
        }
    }

    getOrientation(): [number, number, number] {
        return this.orientation
    }

    setRate(rate: number): void {
        const next = sanitizePlaybackRate(rate)
        if (next === this.rate) return
        if (this.state === "playing" && this.ctx) {
            // Preserve the exact media position accumulated at the old rate,
            // then measure future context time from this rate-change boundary.
            this.offset = this.getCurrentTime()
            this.startedAtCtxTime = this.ctx.currentTime
        }
        this.rate = next
        const buffer = this.buffer
        if (!this.voice || !buffer || this.state !== "playing") return
        if (this.sourceStretched || this.stretchedCopy(buffer)) {
            // Move between pitch-preserving copies (or back to the original)
            // at the re-anchored position, as silently as a seek.
            this.startSource(this.offset)
            return
        }
        this.voice.source.playbackRate.value = next
        this.requestStretch(buffer, next)
    }

    getRate(): number {
        return this.rate
    }

    setDistanceModel(model: DistanceModelType): void {
        this.distanceModel = model
        if (this.panner) {
            this.panner.distanceModel = model
        }
    }

    getDistanceModel(): DistanceModelType {
        return this.distanceModel
    }

    setRefDistance(distance: number): void {
        this.refDistance = Math.max(0, distance)
        if (this.panner) {
            this.panner.refDistance = this.refDistance
        }
    }

    getRefDistance(): number {
        return this.refDistance
    }

    setMaxDistance(distance: number): void {
        this.maxDistance = Math.max(0, distance)
        if (this.panner) {
            this.panner.maxDistance = this.maxDistance
        }
    }

    getMaxDistance(): number {
        return this.maxDistance
    }

    setRolloffFactor(factor: number): void {
        this.rolloffFactor = Math.max(0, factor)
        if (this.panner) {
            this.panner.rolloffFactor = this.rolloffFactor
        }
    }

    getRolloffFactor(): number {
        return this.rolloffFactor
    }

    setConeInnerAngle(angle: number): void {
        this.coneInnerAngle = Math.max(0, Math.min(360, angle))
        if (this.panner) {
            this.panner.coneInnerAngle = this.coneInnerAngle
        }
    }

    getConeInnerAngle(): number {
        return this.coneInnerAngle
    }

    setConeOuterAngle(angle: number): void {
        this.coneOuterAngle = Math.max(0, Math.min(360, angle))
        if (this.panner) {
            this.panner.coneOuterAngle = this.coneOuterAngle
        }
    }

    getConeOuterAngle(): number {
        return this.coneOuterAngle
    }

    setConeOuterGain(gain: number): void {
        this.coneOuterGain = Math.max(0, Math.min(1, gain))
        if (this.panner) {
            this.panner.coneOuterGain = this.coneOuterGain
        }
    }

    getConeOuterGain(): number {
        return this.coneOuterGain
    }

    setLiteMode(enabled: boolean): void {
        if (enabled === this.liteMode) return
        this.liteMode = enabled

        if (this.panner) this.panner.panningModel = enabled ? "equalpower" : "HRTF"
    }

    isLiteMode(): boolean {
        return this.liteMode
    }

    /**
     * Get the shared AudioContext for global listener control.
     * Returns null if the context hasn't been created yet.
     * Use this to control the global listener position/orientation.
     */
    getAudioContext(): AudioContext | null {
        return this.ctx
    }
}
