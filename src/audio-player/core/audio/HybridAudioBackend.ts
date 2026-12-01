import type { RefObject } from "react"
import type { DistanceModelType } from "../../types"
import type {
    AudioBackendCapabilities,
    AudioBackendEvent,
    AudioBackendInfo,
    AudioBackendKind,
} from "./AudioBackend"
import { HTML5AudioBackend } from "./HTML5AudioBackend"
import { applyAudioSessionType, probeElementVolumeWrites } from "./audioSession"
import {
    hasLiveSharedAudioContext,
    retainAudioContext,
    type AudioContextLease,
} from "./sharedAudioContext"

/** Streams like HTML5, with Web Audio volume, fades and spatial nodes where they are needed. */
export const HYBRID_CAPABILITIES: AudioBackendCapabilities = {
    streaming: true,
    preciseTiming: false,
    reliableVolume: true,
    decodeAhead: false,
    requiresCors: false,
    progressiveBuffered: true,
    stereoPanning: true,
    preservesPitch: true,
}

/** Without Web Audio: a plain element, as HTML5. */
const PLAIN_CAPABILITIES: AudioBackendCapabilities = {
    ...HYBRID_CAPABILITIES,
    reliableVolume: false,
    stereoPanning: false,
}

/** Safari session that keeps routed audio audible with the iPhone silent switch on. */
const AUDIO_SESSION_TYPE = "playback"
/** Short smoothing so volume moves and fade ticks never click. */
const SMOOTHING_SECONDS = 0.015

const DEFAULT_SPATIAL = {
    stereo: 0,
    pos: [0, 0, 0] as [number, number, number],
    orientation: [1, 0, 0] as [number, number, number],
    distanceModel: "inverse" as DistanceModelType,
    refDistance: 1,
    maxDistance: 10000,
    rolloffFactor: 1,
    coneInnerAngle: 360,
    coneOuterAngle: 360,
    coneOuterGain: 0,
}

function getAudioContextCtor(): typeof AudioContext | undefined {
    if (typeof window === "undefined") return undefined
    return (
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    )
}

/**
 * One element's Web Audio graph:
 *
 *     element → MediaElementAudioSourceNode → [PannerNode] → [StereoPanner] → GainNode → out
 *
 * A media element can be captured once only, for life, so the graph is kept
 * per element and outlives a backend's destroy() while the element remains
 * in the document (React StrictMode remounts reuse it).
 */
interface ElementGraph {
    lease: AudioContextLease
    restoreSession: () => void
    source: MediaElementAudioSourceNode | null
    panner: PannerNode
    stereo: StereoPannerNode | null
    gain: GainNode
    /** Whether the source currently feeds the 3D panner. */
    through3D: boolean
    releaseTimer: ReturnType<typeof setTimeout> | null
}

const graphs = new WeakMap<HTMLAudioElement, ElementGraph>()

function disconnect(node: AudioNode | null | undefined): void {
    try {
        node?.disconnect()
    } catch {
        // Already disconnected.
    }
}

function releaseGraph(element: HTMLAudioElement, graph: ElementGraph): void {
    if (graphs.get(element) !== graph) return
    graphs.delete(element)
    for (const node of [graph.source, graph.panner, graph.stereo, graph.gain]) disconnect(node)
    graph.lease.release()
    graph.restoreSession()
}

function namedError(name: string, message: string): Error {
    const error = new Error(message)
    error.name = name
    return error
}

function sameSource(audio: HTMLAudioElement, src: string): boolean {
    return audio.getAttribute("src") === src || audio.src === src
}

/**
 * Automatic playback, and the default backend. Nothing needs configuring:
 *
 * - Where element volume works (desktop browsers) and no spatial control is
 *   used, it is exactly the HTML5 backend: the `<audio>` element streams,
 *   speed keeps natural pitch, Automix crossfades, no CORS is requested.
 * - Where element volume is ignored (iOS Safari), or once stereo/3D controls
 *   are used, each source is requested with CORS and the element is routed
 *   through Web Audio, so volume, fades, mute and positioning work and the
 *   iPhone silent switch does not mute it.
 * - A host that refuses CORS never breaks playback. Before routing, the same
 *   element retries the source without CORS. After routing (a routed element
 *   can never play a non-CORS source audibly), the source moves to a fresh
 *   element unlocked during an earlier tap. Either way that track plays like
 *   HTML5, and the next CORS-friendly track is routed again.
 * - Without Web Audio at all it stays the HTML5 backend and says why in
 *   `getInfo().fallbackReason`.
 */
export class HybridAudioBackend extends HTML5AudioBackend {
    override readonly kind: AudioBackendKind = "hybrid"

    private bound: HTMLAudioElement | null = null
    /** Web Audio cannot run here at all: behave as the HTML5 backend. */
    private plain = false
    private plainReason: string | undefined
    /** A source being replayed without CORS (same element or a fresh one). */
    private recovery: { promise: Promise<void> | null } | null = null
    private wantsPlay = false
    private loopFlag = false
    /** An element unlocked inside a user gesture, ready to replace a routed one. */
    private spare: HTMLAudioElement | null = null
    private handlers = new Map<AudioBackendEvent, Set<() => void>>()
    private forwarders = new Map<AudioBackendEvent, () => void>()
    /** Stereo or 3D controls were used, so routing is wanted everywhere. */
    private spatialRequested = false

    private stereoPan = DEFAULT_SPATIAL.stereo
    private position: [number, number, number] = [...DEFAULT_SPATIAL.pos]
    private orientation: [number, number, number] = [...DEFAULT_SPATIAL.orientation]
    private distanceModel = DEFAULT_SPATIAL.distanceModel
    private refDistance = DEFAULT_SPATIAL.refDistance
    private maxDistance = DEFAULT_SPATIAL.maxDistance
    private rolloffFactor = DEFAULT_SPATIAL.rolloffFactor
    private coneInnerAngle = DEFAULT_SPATIAL.coneInnerAngle
    private coneOuterAngle = DEFAULT_SPATIAL.coneOuterAngle
    private coneOuterGain = DEFAULT_SPATIAL.coneOuterGain
    private liteMode = false
    /** 3D positioning is opt-in: an HRTF panner at the origin colors music. */
    private use3D = false
    private elementVolume: boolean | null = null

    constructor(audioRef: RefObject<HTMLAudioElement | null>, info?: AudioBackendInfo) {
        super(
            audioRef,
            info ?? {
                requested: "hybrid",
                active: "hybrid",
                didFallback: false,
                capabilities: HYBRID_CAPABILITIES,
            }
        )
    }

    private elementVolumeWorks(): boolean {
        this.elementVolume ??= probeElementVolumeWrites()
        return this.elementVolume
    }

    /** Route only where it adds something: ignored element volume, or spatial use. */
    private routingWanted(): boolean {
        return !this.plain && (this.spatialRequested || !this.elementVolumeWorks())
    }

    /* ------------------------------ Element ------------------------------ */

    /** The current element, with this backend's and the engine's listeners attached. */
    private element(): HTMLAudioElement | null {
        const audio = this.audio
        if (audio === this.bound) return audio
        const previous = this.bound
        if (previous) {
            previous.removeEventListener("error", this.handleError)
            previous.removeEventListener("loadedmetadata", this.handleLoadedMetadata)
            previous.removeEventListener("playing", this.handlePlaying)
            previous.removeEventListener("pause", this.handleIdle)
            previous.removeEventListener("ended", this.handleIdle)
            for (const [event, forward] of this.forwarders)
                previous.removeEventListener(event, forward)
        }
        this.bound = audio
        if (audio) {
            audio.addEventListener("error", this.handleError)
            audio.addEventListener("loadedmetadata", this.handleLoadedMetadata)
            audio.addEventListener("playing", this.handlePlaying)
            audio.addEventListener("pause", this.handleIdle)
            audio.addEventListener("ended", this.handleIdle)
            for (const [event, forward] of this.forwarders) audio.addEventListener(event, forward)
            const graph = graphs.get(audio)
            if (graph?.releaseTimer) {
                clearTimeout(graph.releaseTimer)
                graph.releaseTimer = null
            }
        }
        return audio
    }

    private dispatch(event: AudioBackendEvent): void {
        for (const handler of Array.from(this.handlers.get(event) ?? [])) handler()
    }

    private get graph(): ElementGraph | null {
        return this.bound ? (graphs.get(this.bound) ?? null) : null
    }

    private get routed(): boolean {
        return !!this.graph?.source
    }

    /** Ask for CORS before the element fetches. Returns whether the request changed. */
    private requestCors(audio: HTMLAudioElement): boolean {
        if (!this.routingWanted() || this.recovery) return false
        if (audio.crossOrigin === "anonymous") return false
        audio.crossOrigin = "anonymous"
        return true
    }

    /** Keep a spare element unlocked by this tap (iOS unlocks audio per element). */
    private primeSpare(): void {
        if (this.spare || typeof Audio === "undefined") return
        try {
            const spare = new Audio()
            spare.preload = "auto"
            spare.load()
            this.spare = spare
        } catch {
            // A fresh element is still created on demand.
        }
    }

    /** Web Audio cannot run here: behave as the HTML5 backend from now on. */
    private becomePlain(reason: string): void {
        if (this.plain) return
        this.plain = true
        this.plainReason = reason
        const audio = this.bound
        const graph = this.graph
        if (audio && graph && !graph.source) {
            void graph.lease.setActive(false).catch(() => {})
            releaseGraph(audio, graph)
        }
        // Later loads need no CORS (the current one, if already started, keeps it).
        if (audio && !graph?.source) audio.removeAttribute("crossorigin")
        this.applyOutput()
    }

    /** Replay a source on this (unrouted) element without CORS. */
    private retryWithoutCors(audio: HTMLAudioElement): void {
        this.recovery = { promise: null }
        audio.removeAttribute("crossorigin")
        audio.load()
        if (this.wantsPlay) this.recovery.promise = this.startRecoveryPlay(audio)
    }

    /**
     * A routed element can never play a non-CORS source audibly, so move the
     * source to a fresh element. The engine's ref, listeners and settings move
     * with it; plugins reading the ref see the new element.
     */
    private moveToFreshElement(old: HTMLAudioElement, src: string): boolean {
        const fresh = this.spare ?? (typeof Audio !== "undefined" ? new Audio() : null)
        if (!fresh) return false
        this.spare = null
        const oldGraph = graphs.get(old)
        fresh.preload = "auto"
        fresh.loop = this.loopFlag
        ;(this.audioRef as { current: HTMLAudioElement | null }).current = fresh
        this.element()
        try {
            old.pause()
            old.removeAttribute("src")
            old.load()
        } catch {
            // Retiring the old element is best effort.
        }
        if (oldGraph) releaseGraph(old, oldGraph)
        this.recovery = { promise: null }
        super.setSource(src)
        this.applyOutput()
        if (this.wantsPlay) this.recovery.promise = this.startRecoveryPlay(fresh)
        return true
    }

    private startRecoveryPlay(audio: HTMLAudioElement): Promise<void> {
        const promise = audio.play()
        promise.catch(() => {})
        return promise
    }

    /* ------------------------------ Graph -------------------------------- */

    private ensureGraph(audio: HTMLAudioElement): ElementGraph | null {
        const existing = graphs.get(audio)
        if (existing && existing.lease.context.state !== "closed") return existing
        const Ctor = getAudioContextCtor()
        if (!Ctor) {
            this.becomePlain("AudioContext is not available")
            return null
        }
        // Choose the session before a context exists: switching it under a
        // live context can retune iOS hardware and shift every voice's pitch.
        const restoreSession = hasLiveSharedAudioContext()
            ? () => {}
            : applyAudioSessionType(AUDIO_SESSION_TYPE)
        let lease: AudioContextLease | null = null
        try {
            lease = retainAudioContext(Ctor)
            const ctx = lease.context
            const panner = ctx.createPanner()
            const gain = ctx.createGain()
            const stereo =
                typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null
            if (stereo) stereo.connect(gain)
            panner.connect(stereo ?? gain)
            gain.connect(ctx.destination)
            const graph: ElementGraph = {
                lease,
                restoreSession,
                source: null,
                panner,
                stereo,
                gain,
                through3D: false,
                releaseTimer: null,
            }
            graphs.set(audio, graph)
            this.applySpatial(graph)
            return graph
        } catch (error) {
            lease?.release()
            restoreSession()
            this.becomePlain(
                `Web Audio unavailable: ${error instanceof Error ? error.message : "unknown failure"}`
            )
            return null
        }
    }

    /** Capture the element once its CORS-mode load has succeeded. */
    private capture(audio: HTMLAudioElement): void {
        if (!this.routingWanted() || this.recovery) return
        if (audio.crossOrigin !== "anonymous" || audio.readyState < 1 || audio.error) return
        const graph = this.ensureGraph(audio)
        if (!graph || graph.source) return
        try {
            graph.source = graph.lease.context.createMediaElementSource(audio)
        } catch (error) {
            this.becomePlain(
                `Media routing unavailable: ${error instanceof Error ? error.message : "unknown failure"}`
            )
            return
        }
        this.connectInput(graph)
        this.applyOutput()
    }

    private connectInput(graph: ElementGraph): void {
        const source = graph.source
        if (!source) return
        const target = this.use3D ? graph.panner : (graph.stereo ?? graph.gain)
        disconnect(source)
        try {
            source.connect(target)
        } catch {
            // Context gone; the element stays silent until the next capture.
        }
        graph.through3D = this.use3D
    }

    private setParam(param: AudioParam, value: number): void {
        const graph = this.graph
        const target = Number.isFinite(value) ? Math.max(0, value) : 0
        try {
            const ctx = graph?.lease.context
            if (ctx && ctx.state === "running" && typeof param.setTargetAtTime === "function") {
                param.cancelScheduledValues(ctx.currentTime)
                param.setTargetAtTime(target, ctx.currentTime, SMOOTHING_SECONDS)
            } else {
                param.value = target
            }
        } catch {
            param.value = target
        }
    }

    /**
     * Route level and mute. While routed, mute always runs on the gain node.
     * The level stays on the element where browsers honor it (they apply it
     * before the graph, and Automix crossfades by writing it), and moves to
     * the gain node where element volume is ignored (iOS Safari). Unrouted,
     * this is the HTML5 backend's element volume and mute.
     */
    private applyOutput(): void {
        const audio = this.audio
        const graph = this.graph
        const level = this.volume * this.outputGain
        if (graph?.source) {
            const elementLevel = this.elementVolumeWorks()
            if (audio) {
                audio.volume = elementLevel ? level : 1
                audio.muted = false
            }
            this.setParam(graph.gain.gain, this.muted ? 0 : elementLevel ? 1 : level)
            return
        }
        if (audio) {
            audio.volume = level
            audio.muted = this.muted || this.outputGain === 0
        }
    }

    private applySpatial(graph: ElementGraph): void {
        const { panner, stereo } = graph
        panner.panningModel = this.liteMode ? "equalpower" : "HRTF"
        panner.distanceModel = this.distanceModel
        panner.refDistance = this.refDistance
        panner.maxDistance = this.maxDistance
        panner.rolloffFactor = this.rolloffFactor
        panner.coneInnerAngle = this.coneInnerAngle
        panner.coneOuterAngle = this.coneOuterAngle
        panner.coneOuterGain = this.coneOuterGain
        panner.positionX.value = this.position[0]
        panner.positionY.value = this.position[1]
        panner.positionZ.value = this.position[2]
        panner.orientationX.value = this.orientation[0]
        panner.orientationY.value = this.orientation[1]
        panner.orientationZ.value = this.orientation[2]
        if (stereo) stereo.pan.value = this.stereoPan
    }

    /** Spatial controls need routing: ask for CORS from the next load on. */
    private requestSpatial(): void {
        if (this.spatialRequested) return
        this.spatialRequested = true
        const audio = this.element()
        if (audio) this.requestCors(audio)
    }

    /** Insert the 3D panner the first time a 3D property is set. */
    private enable3D(): void {
        this.requestSpatial()
        if (this.use3D) return
        this.use3D = true
        const graph = this.graph
        if (graph) this.connectInput(graph)
    }

    /** Keep the shared context running only while this element plays. */
    private setDemand(active: boolean, fromActivation = false): Promise<void> | null {
        const graph = this.graph
        if (!graph || this.plain) return null
        return graph.lease.setActive(active, fromActivation)
    }

    /* ------------------------------ Events ------------------------------- */

    private handleError = (): void => {
        const audio = this.bound
        if (!audio) return
        void this.setDemand(false)?.catch(() => {})
        const src = audio.getAttribute("src") ?? ""
        // A CORS refusal looks like any load failure: replay without CORS
        // once. Only a failure without CORS too reaches the engine.
        if (!this.recovery && audio.crossOrigin && src) {
            if (!this.routed) {
                this.retryWithoutCors(audio)
                return
            }
            if (this.moveToFreshElement(audio, src)) return
        }
        this.recovery = null
        this.dispatch("error")
    }

    private handleLoadedMetadata = (): void => {
        const audio = this.bound
        if (!audio) return
        // Loads without CORS: this track plays unrouted; the next asks again.
        if (this.recovery) {
            this.recovery = null
            return
        }
        if (this.wantsPlay) this.capture(audio)
    }

    private handlePlaying = (): void => {
        const audio = this.bound
        if (!audio) return
        this.capture(audio)
        void this.setDemand(true)?.catch(() => {})
    }

    private handleIdle = (): void => {
        void this.setDemand(false)?.catch(() => {})
    }

    /* ------------------------------ Contract ----------------------------- */

    override isAttached(): boolean {
        return this.element() !== null
    }

    override setSource(src: string | null): void {
        const audio = this.element()
        const next = src?.trim() ?? ""
        if (audio && next) {
            // A new source supersedes any recovery of the previous one.
            this.recovery = null
            if (this.requestCors(audio) && sameSource(audio, next)) {
                // Already fetched without CORS (e.g. host-rendered src): refetch.
                super.setSource(next)
                audio.load()
                return
            }
        }
        super.setSource(src)
    }

    override load(): void {
        const audio = this.element()
        if (audio) {
            this.recovery = null
            this.requestCors(audio)
        }
        super.load()
    }

    override play(): Promise<void> {
        const audio = this.element()
        if (!audio) return super.play()
        this.wantsPlay = true
        // Start the context inside the user gesture (iOS); route right away
        // when this source has already loaded under CORS.
        let resume: Promise<void> | null = null
        if (this.routingWanted() && !this.recovery) {
            this.primeSpare()
            if (this.requestCors(audio) && audio.getAttribute("src")) audio.load()
            const graph = this.ensureGraph(audio)
            if (graph) {
                resume = this.setDemand(true, true)
                this.capture(audio)
            }
        }
        const playing = super.play().catch((error: unknown) => {
            // A CORS refusal rejects this promise; the silent recovery decides.
            const recovery = this.recovery?.promise
            if (recovery) return recovery
            throw error
        })
        if (!resume) return playing
        return Promise.all([playing, resume.catch(() => {})]).then(async () => {
            const graph = this.graph
            if (!graph?.source || this.plain || !this.wantsPlay) return
            const ctx = graph.lease.context
            if (ctx.state !== "running") await this.setDemand(true, true)?.catch(() => {})
            if ((ctx.state as string) !== "running") {
                // A routed element would play silence; report it as autoplay
                // blocked so the next tap (a real gesture) can start the context.
                this.bound?.pause()
                throw namedError("NotAllowedError", "AudioContext requires a user gesture.")
            }
        })
    }

    override pause(): void {
        this.wantsPlay = false
        super.pause()
    }

    override clearSource(): void {
        this.recovery = null
        super.clearSource()
    }

    override setLoop(loop: boolean): void {
        this.loopFlag = loop
        super.setLoop(loop)
    }

    override setVolume(value: number): void {
        if (!Number.isFinite(value)) return
        this.volume = Math.max(0, Math.min(1, value))
        this.element()
        this.applyOutput()
    }

    /**
     * The stored level while routing carries it, so the engine's iOS volume
     * probe does not report a dead slider; the element's read-back otherwise.
     */
    override getVolume(): number {
        return this.routingWanted() ? this.volume : super.getVolume()
    }

    override isMuted(): boolean {
        return this.muted
    }

    override setMuted(muted: boolean): void {
        this.muted = muted
        this.element()
        this.applyOutput()
    }

    override setOutputGain(gain: number): void {
        this.outputGain = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 0
        this.element()
        this.applyOutput()
    }

    override addEventListener(event: AudioBackendEvent, handler: () => void): void {
        let handlers = this.handlers.get(event)
        if (!handlers) {
            handlers = new Set()
            this.handlers.set(event, handlers)
        }
        handlers.add(handler)
        // Errors are dispatched by handleError, after any silent recovery.
        if (event === "error" || this.forwarders.has(event)) {
            this.element()
            return
        }
        const forward = () => this.dispatch(event)
        this.forwarders.set(event, forward)
        this.bound?.addEventListener(event, forward)
        this.element()
    }

    override removeEventListener(event: AudioBackendEvent, handler: () => void): void {
        this.handlers.get(event)?.delete(handler)
    }

    override getInfo(): AudioBackendInfo {
        const base = super.getInfo()
        if (!this.plain) return base
        return {
            ...base,
            fallbackReason: this.plainReason,
            capabilities: PLAIN_CAPABILITIES,
        }
    }

    override destroy(): void {
        super.destroy()
        this.wantsPlay = false
        this.recovery = null
        this.spare = null
        const audio = this.bound
        const graph = this.graph
        void this.setDemand(false)?.catch(() => {})
        if (!audio || !graph) return
        // Release on the next task unless the element is still mounted (or a
        // StrictMode remount binds it again first): a captured element can
        // never play outside its graph.
        if (graph.releaseTimer) clearTimeout(graph.releaseTimer)
        graph.releaseTimer = setTimeout(() => {
            graph.releaseTimer = null
            if (!audio.isConnected || !graph.source) releaseGraph(audio, graph)
        }, 0)
    }

    /* ------------------------------ Spatial ------------------------------ */

    override supportsSpatial(): boolean {
        return !this.plain
    }

    override setStereo(pan: number): void {
        this.requestSpatial()
        this.stereoPan = Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0))
        const stereo = this.graph?.stereo
        if (stereo) stereo.pan.value = this.stereoPan
    }

    override getStereo(): number {
        return this.stereoPan
    }

    override setPos(x: number, y: number, z: number): void {
        this.position = [x, y, z]
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) {
            panner.positionX.value = x
            panner.positionY.value = y
            panner.positionZ.value = z
        }
    }

    override getPos(): [number, number, number] {
        return this.position
    }

    override setOrientation(x: number, y: number, z: number): void {
        this.orientation = [x, y, z]
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) {
            panner.orientationX.value = x
            panner.orientationY.value = y
            panner.orientationZ.value = z
        }
    }

    override getOrientation(): [number, number, number] {
        return this.orientation
    }

    override setDistanceModel(model: DistanceModelType): void {
        this.distanceModel = model
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.distanceModel = model
    }

    override getDistanceModel(): DistanceModelType {
        return this.distanceModel
    }

    override setRefDistance(distance: number): void {
        this.refDistance = Math.max(0, distance)
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.refDistance = this.refDistance
    }

    override getRefDistance(): number {
        return this.refDistance
    }

    override setMaxDistance(distance: number): void {
        this.maxDistance = Math.max(0, distance)
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.maxDistance = this.maxDistance
    }

    override getMaxDistance(): number {
        return this.maxDistance
    }

    override setRolloffFactor(factor: number): void {
        this.rolloffFactor = Math.max(0, factor)
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.rolloffFactor = this.rolloffFactor
    }

    override getRolloffFactor(): number {
        return this.rolloffFactor
    }

    override setConeInnerAngle(angle: number): void {
        this.coneInnerAngle = Math.max(0, Math.min(360, angle))
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.coneInnerAngle = this.coneInnerAngle
    }

    override getConeInnerAngle(): number {
        return this.coneInnerAngle
    }

    override setConeOuterAngle(angle: number): void {
        this.coneOuterAngle = Math.max(0, Math.min(360, angle))
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.coneOuterAngle = this.coneOuterAngle
    }

    override getConeOuterAngle(): number {
        return this.coneOuterAngle
    }

    override setConeOuterGain(gain: number): void {
        this.coneOuterGain = Math.max(0, Math.min(1, gain))
        this.enable3D()
        const panner = this.graph?.panner
        if (panner) panner.coneOuterGain = this.coneOuterGain
    }

    override getConeOuterGain(): number {
        return this.coneOuterGain
    }

    override setLiteMode(enabled: boolean): void {
        this.liteMode = enabled
        const panner = this.graph?.panner
        if (panner) panner.panningModel = enabled ? "equalpower" : "HRTF"
    }

    override isLiteMode(): boolean {
        return this.liteMode
    }

    /** The shared AudioContext once the element is routed, for listener control. */
    getAudioContext(): AudioContext | null {
        return this.graph?.lease.context ?? null
    }
}
