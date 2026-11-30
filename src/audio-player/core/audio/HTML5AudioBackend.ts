import type { RefObject } from "react"
import type { BufferedRange, DistanceModelType } from "../../types"
import type {
    AudioBackend,
    AudioBackendErrorCode,
    AudioBackendEvent,
    AudioBackendInfo,
    AudioBackendKind,
} from "./AudioBackend"
import { DEFAULT_PLAYBACK_RATE, sanitizePlaybackRate } from "./AudioBackend"
import { sharedHTML5AudioPool } from "./audioCaches"

export const HTML5_CAPABILITIES = {
    streaming: true,
    preciseTiming: false,
    reliableVolume: false,
    decodeAhead: false,
    requiresCors: false,
    progressiveBuffered: true,
    stereoPanning: false,
    preservesPitch: true,
} as const

type PitchPreservingElement = HTMLAudioElement & {
    webkitPreservesPitch?: boolean
    mozPreservesPitch?: boolean
}

/**
 * Thin pass-through over the host-rendered `<audio>` element. Every call reads
 * `audioRef.current` at invocation time and forwards 1:1, so behavior is
 * identical to the hook touching the element directly. When the ref has not
 * mounted, methods no-op / return the same defaults the hook's old
 * `if (!audio) return` guards produced.
 */
export class HTML5AudioBackend implements AudioBackend {
    readonly kind: AudioBackendKind = "html5"

    protected audioRef: RefObject<HTMLAudioElement | null>
    private preloadAudio: HTMLAudioElement | null = null
    protected info: AudioBackendInfo
    private rate = DEFAULT_PLAYBACK_RATE
    protected outputGain = 1
    protected volume = 1
    protected muted = false

    constructor(audioRef: RefObject<HTMLAudioElement | null>, info?: AudioBackendInfo) {
        this.audioRef = audioRef
        this.info = info ?? {
            requested: "html5",
            active: "html5",
            didFallback: false,
            capabilities: HTML5_CAPABILITIES,
        }
    }

    protected get audio(): HTMLAudioElement | null {
        return this.audioRef.current
    }

    private applyRate(audio: HTMLAudioElement): void {
        // defaultPlaybackRate preserves the stored value when a source/load
        // reset occurs; playbackRate applies it immediately to live playback.
        try {
            audio.defaultPlaybackRate = this.rate
            audio.playbackRate = this.rate
        } catch (error) {
            console.warn("[HTML5AudioBackend] Failed to apply playbackRate:", error)
        }
        // Browsers default to natural pitch; set it explicitly (with the
        // prefixed names older WebKit/Gecko read) so 1.5x narration never
        // sounds like a chipmunk.
        const element = audio as PitchPreservingElement
        try {
            if (element.preservesPitch === false) element.preservesPitch = true
            if (element.webkitPreservesPitch === false) element.webkitPreservesPitch = true
            if (element.mozPreservesPitch === false) element.mozPreservesPitch = true
        } catch {
            // Read-only in some embedded webviews; their default is natural pitch.
        }
    }

    isAttached(): boolean {
        return this.audio !== null
    }

    setSource(src: string | null): void {
        const audio = this.audio
        if (!audio) return
        const next = src?.trim() ?? ""
        if (!next) {
            this.clearSource()
            return
        }
        // React normally owns this attribute. Writing the same value here is
        // intentionally idempotent and repairs cases where clearSource() ran
        // between two managed resolutions that produced the same URL. Compare
        // the raw attribute and resolved property so equivalent relative and
        // absolute URLs do not restart the resource.
        const current = audio.getAttribute("src")
        if (current !== next && audio.src !== next) audio.src = next
        this.applyRate(audio)
    }

    load(): void {
        const audio = this.audio
        if (!audio) return
        this.applyRate(audio)
        audio.load()
        this.applyRate(audio)
    }

    clearSource(): void {
        const audio = this.audio
        if (!audio) return
        this.applyRate(audio)
        audio.removeAttribute("src")
        audio.load()
        this.applyRate(audio)
    }

    play(): Promise<void> {
        const audio = this.audio
        if (!audio) {
            const error = new Error("Audio element is not mounted.")
            error.name = "NotSupportedError"
            return Promise.reject(error)
        }
        this.applyRate(audio)
        return audio.play()
    }

    pause(): void {
        this.audio?.pause()
    }

    getCurrentTime(): number {
        return this.audio?.currentTime ?? 0
    }

    setCurrentTime(seconds: number): void {
        const audio = this.audio
        if (audio) audio.currentTime = seconds
    }

    getDuration(): number {
        return this.audio?.duration ?? 0
    }

    isPaused(): boolean {
        return this.audio?.paused ?? true
    }

    isEnded(): boolean {
        return this.audio?.ended ?? false
    }

    hasMetadata(): boolean {
        return (this.audio?.readyState ?? 0) >= 1
    }

    /** Store the user's level and multiply element output by the independent mixer gain. */
    setVolume(value: number): void {
        if (!Number.isFinite(value)) return
        this.volume = Math.max(0, Math.min(1, value))
        const audio = this.audio
        if (audio) audio.volume = this.volume * this.outputGain
    }

    /** Read the ungated level; retain the stored level when output is closed or unmounted. */
    getVolume(): number {
        const audio = this.audio
        return this.outputGain === 0 || !audio ? this.volume : audio.volume / this.outputGain
    }

    /** Read user mute separately from the mixer gate's forced element mute. */
    isMuted(): boolean {
        return this.outputGain === 0 ? this.muted : (this.audio?.muted ?? false)
    }

    /** Preserve user mute even when the mixer gate already silences the element. */
    setMuted(muted: boolean): void {
        this.muted = muted
        const audio = this.audio
        if (audio) audio.muted = muted || this.outputGain === 0
    }

    /** Clamp independent output to 0–1; zero forces element mute without changing user settings. */
    setOutputGain(gain: number): void {
        const next = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 0
        if (next === this.outputGain) return
        if (this.audio) this.muted = this.isMuted()
        this.outputGain = next
        const audio = this.audio
        if (audio) {
            audio.volume = this.volume * next
            audio.muted = this.muted || next === 0
        }
    }

    setLoop(loop: boolean): void {
        const audio = this.audio
        if (audio) audio.loop = loop
    }

    getBufferedRanges(): BufferedRange[] {
        const audio = this.audio
        if (!audio) return []
        const ranges: BufferedRange[] = []
        const length = audio.buffered.length
        for (let i = 0; i < length; i++) {
            ranges.push({
                start: audio.buffered.start(i),
                end: audio.buffered.end(i),
            })
        }
        return ranges
    }

    getError(): AudioBackendErrorCode | null {
        const error = this.audio?.error
        if (!error) return null
        switch (error.code) {
            case error.MEDIA_ERR_ABORTED:
                return "aborted"
            case error.MEDIA_ERR_NETWORK:
                return "network"
            case error.MEDIA_ERR_DECODE:
                return "decode"
            case error.MEDIA_ERR_SRC_NOT_SUPPORTED:
                return "src-not-supported"
            default:
                return "unknown"
        }
    }

    getDecodedData(): AudioBuffer | null {
        // The element streams; no decoded PCM is available on this backend.
        return null
    }

    addEventListener(event: AudioBackendEvent, handler: () => void): void {
        this.audio?.addEventListener(event, handler)
    }

    removeEventListener(event: AudioBackendEvent, handler: () => void): void {
        this.audio?.removeEventListener(event, handler)
    }

    preload(url: string): void {
        let el = this.preloadAudio
        if (!el) {
            el = sharedHTML5AudioPool.acquire()
            el.preload = "auto"
            this.preloadAudio = el
        }
        if (el.src !== url) {
            el.src = url
            el.load()
        }
    }

    releasePreload(): void {
        if (this.preloadAudio) {
            sharedHTML5AudioPool.release(this.preloadAudio)
            this.preloadAudio = null
        }
    }

    getMediaElement(): HTMLAudioElement | null {
        return this.audio
    }

    getInfo(): AudioBackendInfo {
        return this.info
    }

    destroy(): void {
        // The main element is JSX-owned; only release backend-owned resources.
        this.releasePreload()
    }

    // ===================== SPATIAL AUDIO METHODS =====================
    // HTML5 backend does NOT support spatial audio. All methods are no-ops
    // with console warnings. Use webaudio backend for spatial features.

    supportsSpatial(): boolean {
        return false
    }

    setStereo(_pan: number): void {
        // No-op: HTML5 <audio> element has no spatial audio support
        this.warnUnsupportedFeature("setStereo", "spatial audio", true)
    }

    getStereo(): number {
        return 0
    }

    setPos(_x: number, _y: number, _z: number): void {
        // No-op
        this.warnUnsupportedFeature("setPos", "spatial audio", true)
    }

    getPos(): [number, number, number] {
        return [0, 0, 0]
    }

    setOrientation(_x: number, _y: number, _z: number): void {
        // No-op
        this.warnUnsupportedFeature("setOrientation", "spatial audio")
    }

    getOrientation(): [number, number, number] {
        return [1, 0, 0]
    }

    setRate(rate: number): void {
        this.rate = sanitizePlaybackRate(rate)
        const audio = this.audio
        if (audio) this.applyRate(audio)
    }

    getRate(): number {
        return this.rate
    }

    setDistanceModel(_model: DistanceModelType): void {
        // No-op
        this.warnUnsupportedFeature("setDistanceModel", "spatial audio")
    }

    getDistanceModel(): DistanceModelType {
        return "inverse"
    }

    setRefDistance(_distance: number): void {
        // No-op
        this.warnUnsupportedFeature("setRefDistance", "spatial audio")
    }

    getRefDistance(): number {
        return 1
    }

    setMaxDistance(_distance: number): void {
        // No-op
        this.warnUnsupportedFeature("setMaxDistance", "spatial audio")
    }

    getMaxDistance(): number {
        return 10000
    }

    setRolloffFactor(_factor: number): void {
        // No-op
        this.warnUnsupportedFeature("setRolloffFactor", "spatial audio")
    }

    getRolloffFactor(): number {
        return 1
    }

    setConeInnerAngle(_angle: number): void {
        // No-op
        this.warnUnsupportedFeature("setConeInnerAngle", "spatial audio")
    }

    getConeInnerAngle(): number {
        return 360
    }

    setConeOuterAngle(_angle: number): void {
        // No-op
        this.warnUnsupportedFeature("setConeOuterAngle", "spatial audio")
    }

    getConeOuterAngle(): number {
        return 360
    }

    setConeOuterGain(_gain: number): void {
        // No-op
        this.warnUnsupportedFeature("setConeOuterGain", "spatial audio")
    }

    getConeOuterGain(): number {
        return 0
    }

    setLiteMode(_enabled: boolean): void {
        // No-op: already in "lite mode" by not supporting spatial at all
    }

    private warnUnsupportedFeature(
        methodName: string,
        featureName: string,
        includeSuggestion = false
    ): void {
        let message = `[HTML5AudioBackend] ${methodName}() called but ${featureName} is not supported.`
        if (includeSuggestion) {
            message += " Use webaudio backend for spatial features."
        }
        console.warn(message)
    }

    isLiteMode(): boolean {
        return true
    }
}
