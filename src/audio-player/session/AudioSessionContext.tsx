import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import type {
    AudioSessionProviderProps,
    AudioPlayerEngine,
    RepeatMode,
    SessionEngine,
    Track,
    PlayerEventType,
    PlayerEventPayload,
    FallbackSourceEvent,
    PreloadConfig,
    TerminalTrackErrorEvent,
} from "../types"
import type { AudioPlayerPlugin, PluginPlayerContext } from "../core/plugins/PluginInterface"
import { useAudioPlayer } from "../useAudioPlayer"
import { AutomixPlugin, createAutomixPlugin } from "../plugins/AutomixPlugin"
import {
    AUTOMIX_PLUGIN_NAME,
    hasAutomixPlugin,
    withInternalAutomix,
} from "../plugins/automixIntegration"
import { usePluginManager } from "../core/plugins/usePluginManager"
import { usePluginSoundLayer } from "../core/audio/usePluginSoundLayer"
import { trackKey } from "../utils/trackKey"
import { getTrackSources, getPrimaryTrackSource, trackSourcesSignature } from "../utils/sources"
import { sharedAudioBufferCache, getAudioCacheStats } from "../core/audio/audioCaches"

const AudioSessionContext = createContext<SessionEngine | null>(null)
export interface AudioTimeValue {
    currentTime: number
    duration: number
    buffered: number
}

const DEFAULT_AUDIO_TIME: AudioTimeValue = {
    currentTime: 0,
    duration: 0,
    buffered: 0,
}

const AudioSessionCueTargetContext = createContext<EventTarget | null>(null)
const AudioTimeContext = createContext<AudioTimeValue>(DEFAULT_AUDIO_TIME)
const AudioTimeProviderContext = createContext(false)
const EMPTY_PLUGINS: readonly AudioPlayerPlugin[] = []
const DEFAULT_PRELOAD_CONFIG: PreloadConfig = { strategy: "next" }

function sanitizeInitialIndex(index: number, queueLength: number): number {
    if (queueLength === 0) return -1
    if (!Number.isFinite(index) || !Number.isInteger(index)) return 0
    return Math.min(Math.max(index, 0), queueLength - 1)
}

function queueSourceKey(index: number, track: Track): string {
    return `${index}:${trackKey(track)}:${trackSourcesSignature(track)}`
}

/**
 * Build a playback order (a list of queue indices). When shuffle is off this is
 * the natural order. When on it is a Fisher–Yates shuffle with `startIndex`
 * pulled to the front so the current track keeps playing and the rest are
 * randomized — giving shuffle a definite end (so "repeat off" can stop).
 */
function buildOrder(length: number, startIndex: number, shuffle: boolean): number[] {
    const indices = Array.from({ length }, (_, i) => i)
    if (!shuffle || length <= 1) return indices

    // Allocate buffer outside the loop for performance
    const randomBuffer = new Uint32Array(1)
    for (let i = indices.length - 1; i > 0; i--) {
        let randomFraction: number
        if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
            crypto.getRandomValues(randomBuffer)
            randomFraction = randomBuffer[0] / (0xffffffff + 1)
        } else {
            randomFraction = Math.random()
        }
        const j = Math.floor(randomFraction * (i + 1))
        ;[indices[i], indices[j]] = [indices[j], indices[i]]
    }
    const at = indices.indexOf(startIndex)
    if (at > 0) [indices[0], indices[at]] = [indices[at], indices[0]]
    return indices
}

/**
 * Owns the one and only `<audio>` element for the app plus the shared queue.
 * Internally reuses `useAudioPlayer` (the proven per-source engine) and drives
 * its `src` from the queue index. Every UI skin reads this via `useAudioSession`
 * and controls the same playback — so interacting with any skin updates all of
 * them, because there is a single audio element behind them.
 */
export function AudioSessionProvider({
    children,
    initialQueue = [],
    initialIndex = 0,
    initialCurrentTime = 0,
    autoPlay = false,
    repeatMode: initialRepeat = "off",
    shuffle: initialShuffle = false,
    automix: initialAutomix = false,
    trackErrorPolicy = "stop",
    plugins: externalPlugins = EMPTY_PLUGINS,
    audioBackend = "hybrid",
    sourceResolver,
    onFallbackSource,
    preloadConfig,
    cueEventTarget: cueEventTargetProp,
}: AudioSessionProviderProps) {
    // One private channel per provider unless the host supplies one; stable for its lifetime.
    const [ownCueEventTarget] = useState<EventTarget>(() => new EventTarget())
    const cueEventTarget = cueEventTargetProp ?? ownCueEventTarget
    const [queue, setQueueState] = useState<Track[]>(initialQueue)
    const [currentIndex, setCurrentIndex] = useState<number>(
        sanitizeInitialIndex(initialIndex, initialQueue.length)
    )
    const [shuffle, setShuffle] = useState(initialShuffle)
    const [repeatMode, setRepeatMode] = useState<RepeatMode>(initialRepeat)
    const [automix, setAutomix] = useState(initialAutomix)

    // Playback order (queue indices). Computed during render so canNext /
    // canPrevious never read a stale value. Deliberately keyed on [queue,
    // shuffle] only: re-anchoring on every track change would reshuffle
    // mid-queue. The current index is used purely to seed the shuffle front.
    const order = useMemo(
        () => buildOrder(queue.length, currentIndex < 0 ? 0 : currentIndex, shuffle),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [queue, shuffle]
    )
    // Set true to play once the next source has loaded (used by end-of-track
    // advance, playTrack, playNow, and setQueue's autoPlay). We can't rely on
    // the engine's "continue if it was playing" path here because the engine
    // flips isPlaying to false *before* firing onEnded.
    const pendingPlayRef = useRef(false)
    const settledSourceKeyRef = useRef<string | null>(null)
    const failedSourceKeysRef = useRef(new Set<string>())
    const resetTrackFailureRecovery = useCallback(() => {
        settledSourceKeyRef.current = null
        failedSourceKeysRef.current.clear()
    }, [])

    const currentTrack = currentIndex >= 0 ? (queue[currentIndex] ?? null) : null
    const currentTrackSources = useMemo(() => getTrackSources(currentTrack), [currentTrack])
    const src = currentTrackSources[0]?.url ?? ""
    // Identity key for the engine's reset lifecycle. Encodes the queue position
    // AND the track identity so switching between two tracks that share the same
    // audio URL still resets currentTime/duration/buffered/error state — `src`
    // alone wouldn't change in that case.
    // A source is named by its place in the queue. When a song before the
    // current one is removed, the current song moves up a place but is still
    // the same source, mid-play; `sourceShift` counts those moves so its name
    // (and so its playback) carries on unchanged.
    const [sourceShift, setSourceShift] = useState(0)
    const sourceKey = currentTrack
        ? queueSourceKey(currentIndex + sourceShift, currentTrack)
        : "empty"
    const sourceKeyRef = useRef(sourceKey)
    sourceKeyRef.current = sourceKey
    const currentTrackRef = useRef(currentTrack)
    currentTrackRef.current = currentTrack

    // Pub/Sub system
    const subscribersRef = useRef(new Map<PlayerEventType, Set<(payload: any) => void>>())
    const subscribe = useCallback(
        <T extends PlayerEventType>(
            eventType: T,
            handler: (payload: PlayerEventPayload[T]) => void
        ) => {
            let set = subscribersRef.current.get(eventType)
            if (!set) {
                set = new Set()
                subscribersRef.current.set(eventType, set)
            }
            set.add(handler)
            return () => {
                set?.delete(handler)
            }
        },
        []
    )

    const emit = useCallback(
        <T extends PlayerEventType>(eventType: T, payload: PlayerEventPayload[T]) => {
            const set = subscribersRef.current.get(eventType)
            if (set) {
                for (const handler of Array.from(set)) {
                    handler(payload)
                }
            }
        },
        []
    )

    const handleFallbackSource = useCallback(
        (event: FallbackSourceEvent) => {
            onFallbackSource?.(event)
            emit("fallback-source", event)
        },
        [onFallbackSource, emit]
    )

    // Forward declaration: onEnded needs the latest queue navigation logic.
    const advanceRef = useRef<() => void>(() => {})
    const settleTrackErrorRef = useRef<(failedSourceKey: string, shouldSkip: boolean) => void>(
        () => {}
    )

    const handleTerminalError = useCallback(
        (event: TerminalTrackErrorEvent) => {
            if (event.sourceKey !== sourceKeyRef.current) return
            emit("error", {
                error: event.error,
                track: currentTrackRef.current,
            })
            settleTrackErrorRef.current(
                event.sourceKey,
                trackErrorPolicy === "skip" && event.playbackRequested
            )
        },
        [emit, trackErrorPolicy]
    )

    const engine = useAudioPlayer({
        src,
        sources: currentTrackSources,
        sourceKey,
        autoPlay,
        initialCurrentTime,
        loop: repeatMode === "one", // native loop suppresses `ended` (no double-advance)
        onEnded: () => advanceRef.current(),
        onFallbackSource: handleFallbackSource,
        onTerminalError: handleTerminalError,
        audioBackend,
        sourceResolver,
    })
    const timeValue = useMemo<AudioTimeValue>(
        () => ({
            currentTime: engine.currentTime,
            duration: engine.duration,
            buffered: engine.buffered,
        }),
        [engine.currentTime, engine.duration, engine.buffered]
    )
    const timeValueRef = useRef(timeValue)
    useEffect(() => {
        timeValueRef.current = {
            currentTime: engine.currentTime,
            duration: engine.duration,
            buffered: engine.buffered,
        }
    }, [engine.currentTime, engine.duration, engine.buffered])
    const {
        duration: engineDuration,
        isPlaying: engineIsPlaying,
        pause: enginePause,
        play: enginePlay,
        toggle: engineToggle,
        retry: engineRetry,
        loadAndPlay: engineLoadAndPlay,
        preload: enginePreload,
        seek: engineSeek,
    } = engine
    const playWithRecoveryReset = useCallback(
        (reportError = true) => {
            resetTrackFailureRecovery()
            enginePlay(reportError)
        },
        [enginePlay, resetTrackFailureRecovery]
    )
    const toggleWithRecoveryReset = useCallback(() => {
        resetTrackFailureRecovery()
        engineToggle()
    }, [engineToggle, resetTrackFailureRecovery])
    const retryWithRecoveryReset = useCallback(() => {
        resetTrackFailureRecovery()
        engineRetry()
    }, [engineRetry, resetTrackFailureRecovery])
    const loadAndPlayWithRecoveryReset = useCallback(() => {
        resetTrackFailureRecovery()
        engineLoadAndPlay()
    }, [engineLoadAndPlay, resetTrackFailureRecovery])

    // Clamp the index if the queue shrinks out from under it.
    useEffect(() => {
        if (queue.length === 0 && currentIndex !== -1) setCurrentIndex(-1)
        else if (currentIndex >= queue.length) setCurrentIndex(queue.length - 1)
    }, [queue.length, currentIndex])

    const prevIndexRef = useRef(currentIndex)
    useEffect(() => {
        if (currentIndex !== prevIndexRef.current) {
            emit("track-change", { track: currentTrack, previousIndex: prevIndexRef.current })
            prevIndexRef.current = currentIndex
        }
    }, [currentIndex, currentTrack, emit])

    // Resolve the queue index that sits `dir` steps from `from` in play order.
    // Returns null when there is nothing to advance to (end + repeat off).
    const stepIndex = useCallback(
        (from: number, dir: 1 | -1): number | null => {
            if (order.length === 0) return null
            const pos = order.indexOf(from)
            // No active track yet: "next" starts at the first track in order.
            if (pos === -1) return dir === 1 ? order[0] : null
            let nextPos = pos + dir
            if (nextPos >= order.length) {
                if (repeatMode === "all") nextPos = 0
                else return null
            } else if (nextPos < 0) {
                nextPos = repeatMode === "all" ? order.length - 1 : 0
            }
            return order[nextPos]
        },
        [order, repeatMode]
    )

    // Move to a queue index, optionally requesting playback once it loads.
    // When the engine is already playing it continues across the source swap on
    // its own (the engine's "was playing" path), so we only arm a deferred play
    // when we want playback but are currently paused — avoiding a double play().
    const goTo = useCallback(
        (index: number, wantPlay: boolean) => {
            if (index < 0 || index >= queue.length) return
            if (index === currentIndex) {
                // Same source: the [src] effect won't re-fire, so act directly.
                if (wantPlay && !engineIsPlaying) enginePlay(true)
                return
            }
            if (wantPlay && !engineIsPlaying) pendingPlayRef.current = true
            setCurrentIndex(index)
        },
        [queue.length, currentIndex, engineIsPlaying, enginePlay]
    )

    // Raw queue advance shared by the natural end-of-track path and Automix
    // handoffs. Kept in a ref so the automix hook always calls the latest
    // closure without routing back through the onEnded guard below.
    const advanceToNextRef = useRef<
        (reason?: "ended" | "error", expectedSourceKey?: string) => void
    >(() => {})
    advanceToNextRef.current = (reason = "ended", expectedSourceKey = sourceKey) => {
        if (expectedSourceKey !== sourceKey) return
        if (settledSourceKeyRef.current === expectedSourceKey) return
        settledSourceKeyRef.current = expectedSourceKey

        if (reason === "ended") {
            // A natural completion proves the recovery sweep reached a usable
            // track, so repeat-all may consider failed items again next cycle.
            failedSourceKeysRef.current.clear()
        } else {
            failedSourceKeysRef.current.add(expectedSourceKey)
        }

        let next = stepIndex(currentIndex, 1)
        if (next === null) {
            emit("queue-end", { reason: repeatMode === "off" ? "repeat-off" : "normal" })
            return
        }
        if (reason === "error") {
            const visited = new Set([currentIndex])
            while (next !== null) {
                if (visited.has(next)) {
                    emit("queue-end", { reason: "normal" })
                    return
                }
                visited.add(next)
                const nextTrack = queue[next]
                if (
                    nextTrack &&
                    !failedSourceKeysRef.current.has(queueSourceKey(next + sourceShift, nextTrack))
                ) {
                    break
                }
                next = stepIndex(next, 1)
            }
            if (next === null) {
                emit("queue-end", { reason: "normal" })
                return
            }
        }
        if (next === currentIndex) {
            if (reason === "error") {
                emit("queue-end", { reason: "normal" })
                return
            }
            // Single-track repeat-all: restart in place.
            engine.seek(0)
            settledSourceKeyRef.current = null
            engine.play(true)
            return
        }
        pendingPlayRef.current = true
        setCurrentIndex(next)
    }
    settleTrackErrorRef.current = (failedSourceKey, shouldSkip) => {
        if (failedSourceKey !== sourceKey) return
        if (settledSourceKeyRef.current === failedSourceKey) return
        if (!shouldSkip) {
            settledSourceKeyRef.current = failedSourceKey
            return
        }
        advanceToNextRef.current("error", failedSourceKey)
    }
    const requestAdvance = useCallback(() => advanceToNextRef.current(), [])

    // Resolve the next track through the same order/repeat logic a natural
    // advance would use. Null disables transitions (repeat-one, end of queue
    // with repeat off, or a single-track wrap).
    const pluginNextIndex = repeatMode !== "one" ? stepIndex(currentIndex, 1) : null
    const pluginNextTrack =
        pluginNextIndex !== null && pluginNextIndex !== currentIndex
            ? (queue[pluginNextIndex] ?? null)
            : null

    // Automix runs through a single internal plugin created once (stable
    // identity so the rAF-driven re-renders never destroy/recreate it). An
    // external automix plugin, if supplied, wins and the internal one is
    // omitted — only ever one Automix controller.
    const automixPluginRef = useRef<AutomixPlugin | null>(null)
    if (automixPluginRef.current === null) {
        automixPluginRef.current = createAutomixPlugin({
            name: AUTOMIX_PLUGIN_NAME,
            // Enabled is driven entirely by the effect below (from the prop).
            enabled: false,
        })
    }
    const hasExternalAutomix = hasAutomixPlugin(externalPlugins)
    const automixEnabled = automix && !hasExternalAutomix
    useEffect(() => {
        automixPluginRef.current?.updateConfig({ enabled: automixEnabled })
    }, [automixEnabled])
    const allPlugins = useMemo<readonly AudioPlayerPlugin[]>(
        () => withInternalAutomix(externalPlugins, automixPluginRef.current!),
        [externalPlugins]
    )

    const pluginSoundLayer = usePluginSoundLayer()

    const pluginContextStateRef = useRef({
        engine,
        currentTrack,
        nextTrack: pluginNextTrack,
        sourceKey,
        queue,
        currentIndex,
        repeatMode,
        shuffle,
        requestAdvance,
        next: () => {},
        previous: () => {},
    })

    const pluginContext = useMemo<PluginPlayerContext>(
        () => ({
            getEngine: () => pluginContextStateRef.current.engine,
            getRootElement: () => null,
            getEventTarget: () => cueEventTarget,
            getPlaybackPosition: () => {
                const { engine: current } = pluginContextStateRef.current
                return current.getPosition?.() ?? current.currentTime
            },
            // The element stays mounted under Web Audio as the fallback target,
            // but only an element that is actually playing belongs to plugins.
            getAudioElement: () => {
                const { engine: current } = pluginContextStateRef.current
                return current.getBackendInfo().active === "webaudio"
                    ? null
                    : current.audioRef.current
            },
            getCurrentTrack: () => pluginContextStateRef.current.currentTrack,
            getNextTrack: () => pluginContextStateRef.current.nextTrack,
            getSourceKey: () => pluginContextStateRef.current.sourceKey,
            requestAdvance: () => pluginContextStateRef.current.requestAdvance(),
            next: () => pluginContextStateRef.current.next(),
            previous: () => pluginContextStateRef.current.previous(),
            getQueue: () => pluginContextStateRef.current.queue,
            getCurrentIndex: () => pluginContextStateRef.current.currentIndex,
            getRepeatMode: () => pluginContextStateRef.current.repeatMode,
            getShuffle: () => pluginContextStateRef.current.shuffle,
            sounds: pluginSoundLayer,
        }),
        [pluginSoundLayer, cueEventTarget]
    )
    const pluginManager = usePluginManager(allPlugins, pluginContext)

    const seekWithPlugins = useCallback(
        (time: number) => {
            const nextPosition =
                engineDuration > 0 ? Math.max(0, Math.min(engineDuration, time)) : time
            engineSeek(time)
            pluginManager.trigger("onSeek", nextPosition)
        },
        [engineDuration, engineSeek, pluginManager]
    )

    const seekByWithPlugins = useCallback(
        (delta: number) => {
            const base = engine.getPosition?.() ?? timeValueRef.current.currentTime
            seekWithPlugins(base + delta)
        },
        [engine.getPosition, seekWithPlugins]
    )

    const pluginAwareEngine = useMemo<AudioPlayerEngine>(
        () => ({
            ...engine,
            seek: seekWithPlugins,
            seekBy: seekByWithPlugins,
        }),
        [engine, seekByWithPlugins, seekWithPlugins]
    )

    pluginContextStateRef.current = {
        engine: pluginAwareEngine,
        currentTrack,
        nextTrack: pluginNextTrack,
        sourceKey,
        queue,
        currentIndex,
        repeatMode,
        shuffle,
        requestAdvance,
        next: () => {},
        previous: () => {},
    }

    // End-of-track auto-advance: always continue into the next track. We force
    // the deferred play here because the engine has already flipped its internal
    // "was playing" flag to false by the time onEnded fires, so its own continue
    // path won't run. A plugin (internal automix or external) gets first claim:
    // when a crossfade already moved (or is moving) the queue, the normal
    // advance must not run again.
    advanceRef.current = () => {
        if (pluginManager.triggerUntilHandled("onTrackEnded", currentTrack)) return
        advanceToNextRef.current("ended", sourceKey)
    }

    useEffect(() => {
        pluginManager.trigger("onTrackLoad", currentTrack)
    }, [pluginManager, sourceKey, currentTrack])

    // Warm the next queue item as soon as the active track starts playing.
    const preloadConfigProp = preloadConfig ?? DEFAULT_PRELOAD_CONFIG
    useEffect(() => {
        if (!engineIsPlaying || repeatMode === "one") return

        const strategy = preloadConfigProp.strategy || "next"
        if (strategy === "none") return

        if (preloadConfigProp.skipOnCellular && "connection" in navigator) {
            const conn = (navigator as any).connection
            if (conn.effectiveType === "cellular" || conn.type === "cellular") return
        }

        if (strategy === "next" && pluginNextTrack) {
            enginePreload(pluginNextTrack)
        } else if (strategy === "aggressive") {
            const max = preloadConfigProp.maxConcurrent || 2
            let current = currentIndex
            for (let i = 0; i < max; i++) {
                const nextIdx = stepIndex(current, 1)
                if (nextIdx === null || nextIdx === currentIndex) break
                enginePreload(queue[nextIdx]!)
                current = nextIdx
            }
        }
    }, [
        engineIsPlaying,
        enginePreload,
        pluginNextTrack,
        repeatMode,
        sourceKey,
        preloadConfigProp,
        currentIndex,
        queue,
        stepIndex,
    ])

    const previousPluginPlayingRef = useRef(engine.isPlaying)
    useEffect(() => {
        if (previousPluginPlayingRef.current === engine.isPlaying) return
        previousPluginPlayingRef.current = engine.isPlaying
        pluginManager.trigger(engine.isPlaying ? "onPlay" : "onPause")

        if (engine.isPlaying) {
            // A new successful play attempt starts a fresh settlement window.
            // Keep the failed-track sweep intact until a natural end so an
            // all-bad repeat-all queue still terminates.
            settledSourceKeyRef.current = null
            emit("play", { track: currentTrack!, currentTime: timeValueRef.current.currentTime })
        } else {
            emit("pause", { track: currentTrack, currentTime: timeValueRef.current.currentTime })
        }
    }, [pluginManager, engine.isPlaying, currentTrack, emit])

    useEffect(() => {
        pluginManager.trigger("onTimeUpdate", engine.currentTime)
    }, [pluginManager, engine.currentTime])

    useEffect(() => {
        if (!engine.hasAudio || queue.length === 0) pluginManager.trigger("onStop")
    }, [pluginManager, engine.hasAudio, queue.length])

    useEffect(
        () => () => {
            pluginManager.trigger("onStop")
        },
        [pluginManager]
    )

    // Start playback for any pending request after a track/source change. Keyed
    // on both `sourceKey` and `src`: a same-id active refresh can keep the
    // sourceKey stable while changing a re-signed/new audioFile URL. The
    // engine's own [src, sourceKey] reset effect is registered earlier in the
    // body, so any needed reload has already run; the ref guard keeps this
    // idempotent and prevents stale pending plays from leaking into later
    // navigation.
    useEffect(() => {
        if (pendingPlayRef.current) {
            pendingPlayRef.current = false
            engine.play(true)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sourceKey, engine.currentSrc])

    const setQueue = useCallback(
        (tracks: Track[], startIndex = 0, autoPlayNext = false) => {
            resetTrackFailureRecovery()
            const idx =
                tracks.length > 0 ? Math.min(Math.max(startIndex, 0), tracks.length - 1) : -1
            // `order` recomputes from the new queue during the next render.
            // If already playing, the engine continues into the new source; only
            // arm a deferred play when starting from a paused session.
            if (autoPlayNext && idx >= 0 && !engine.isPlaying) {
                pendingPlayRef.current = true
            }
            setQueueState(tracks)
            setCurrentIndex(idx)
        },
        [engine.isPlaying, resetTrackFailureRecovery]
    )

    const playTrack = useCallback(
        (index: number) => {
            resetTrackFailureRecovery()
            goTo(index, true)
        },
        [goTo, resetTrackFailureRecovery]
    )

    const enqueue = useCallback((track: Track) => {
        setQueueState((q) => [...q, track])
    }, [])

    // "Play Next": insert immediately after the active track, so it is what the
    // session advances into. With no active track this degenerates to an append
    // (the queue is empty or nothing is current, so "after current" is the end).
    const playNext = useCallback(
        (track: Track) => {
            setQueueState((q) => {
                if (currentIndex < 0 || currentIndex >= q.length) {
                    return [...q, track]
                }
                const next = [...q]
                next.splice(currentIndex + 1, 0, track)
                return next
            })
        },
        [currentIndex]
    )

    const playNow = useCallback(
        (track: Track) => {
            resetTrackFailureRecovery()
            const key = trackKey(track)
            const existing = queue.findIndex((t) => trackKey(t) === key)
            if (existing !== -1) {
                // A track with the same identity (e.g. a stable id) is already
                // queued, but its audioFile/metadata may have been refreshed
                // (re-signed CDN URL, updated title). Replace the stale entry
                // with the fresh argument so we don't replay old data.
                if (queue[existing] !== track) {
                    setQueueState((q) => q.map((t, i) => (i === existing ? track : t)))
                    if (existing === currentIndex) {
                        const nextSrc = getPrimaryTrackSource(track)
                        const sourceChanged = nextSrc !== src
                        if (!engineIsPlaying) {
                            if (sourceChanged) {
                                // Same stable id, new active URL: sourceKey is
                                // unchanged, so consume the deferred play on the
                                // `src` effect instead of leaking it to a later
                                // navigation.
                                pendingPlayRef.current = true
                            } else {
                                enginePlay(true)
                            }
                        }
                        return
                    }
                }
                goTo(existing, true)
                return
            }
            const nextIndex = queue.length
            // If paused, arm a deferred play; if already playing, the engine
            // continues into the appended track on its own.
            if (!engineIsPlaying) pendingPlayRef.current = true
            setQueueState((q) => [...q, track])
            setCurrentIndex(nextIndex)
        },
        [queue, goTo, engineIsPlaying, enginePlay, currentIndex, src, resetTrackFailureRecovery]
    )

    const next = useCallback(() => {
        resetTrackFailureRecovery()
        const target = stepIndex(currentIndex, 1)
        if (target !== null) goTo(target, engine.isPlaying)
    }, [stepIndex, currentIndex, goTo, engine.isPlaying, resetTrackFailureRecovery])

    const previous = useCallback(() => {
        resetTrackFailureRecovery()
        // Restart the current track if we're more than 3s in.
        if (timeValueRef.current.currentTime > 3) {
            seekWithPlugins(0)
            return
        }
        const target = stepIndex(currentIndex, -1)
        if (target !== null) goTo(target, engine.isPlaying)
    }, [
        stepIndex,
        currentIndex,
        goTo,
        engine.isPlaying,
        seekWithPlugins,
        resetTrackFailureRecovery,
    ])

    // Move a queue item from one index to another (drag-and-drop reorder).
    // Preserves the current index pointing to the active track.
    const moveQueueItem = useCallback(
        (fromIndex: number, toIndex: number) => {
            if (fromIndex === toIndex) return
            if (fromIndex < 0 || fromIndex >= queue.length) return
            if (toIndex < 0 || toIndex >= queue.length) return

            setQueueState((q) => {
                const next = [...q]
                const [moved] = next.splice(fromIndex, 1)
                next.splice(toIndex, 0, moved)

                // Adjust currentIndex to stay on the same track.
                // If the moved track was after currentIndex and inserted before it,
                // or before and inserted after, the currentIndex needs shifting.
                if (fromIndex === currentIndex) {
                    // The active track was moved — update currentIndex to its new position.
                    // We'll update it in a separate setState.
                } else {
                    // A non-active track moved. Adjust currentIndex if needed.
                    // The currentIndex shifts +1 if the removed gap was before it and the
                    // insertion point is after it, or -1 if the gap was after it and the
                    // insertion point is before it, etc.
                    let adjusted = currentIndex
                    if (fromIndex < currentIndex && toIndex >= currentIndex) {
                        adjusted = currentIndex - 1
                    } else if (fromIndex > currentIndex && toIndex <= currentIndex) {
                        adjusted = currentIndex + 1
                    }
                    if (adjusted !== currentIndex) {
                        // Use queueMicrotask to avoid setState-during-render.
                        queueMicrotask(() => setCurrentIndex(adjusted))
                    }
                }
                return next
            })

            // If the active track was moved, update currentIndex in the next microtask
            // to avoid setting state during render.
            if (fromIndex === currentIndex) {
                queueMicrotask(() => setCurrentIndex(toIndex))
            }
        },
        [queue.length, currentIndex]
    )

    // Remove a track from the queue by index. No-op if it's the active track
    // (we don't want to stop playback by removing what's playing).
    const removeFromQueue = useCallback(
        (index: number) => {
            if (index < 0 || index >= queue.length) return
            // Prevent removing the currently playing track.
            if (index === currentIndex) return

            setQueueState((q) => {
                const next = [...q]
                next.splice(index, 1)
                return next
            })

            // Adjust currentIndex if removal happened before the active track,
            // and keep that track's source name so it doesn't start over.
            if (index < currentIndex) {
                setCurrentIndex((ci) => ci - 1)
                setSourceShift((shift) => shift + 1)
            }
        },
        [queue.length, currentIndex]
    )

    pluginContextStateRef.current = {
        engine: pluginAwareEngine,
        currentTrack,
        nextTrack: pluginNextTrack,
        sourceKey,
        queue,
        currentIndex,
        repeatMode,
        shuffle,
        requestAdvance,
        next,
        previous,
    }

    const clearQueue = useCallback(() => {
        resetTrackFailureRecovery()
        enginePause()
        setQueueState([])
        setCurrentIndex(-1)
    }, [enginePause, resetTrackFailureRecovery])

    const toggleShuffle = useCallback(() => setShuffle((s) => !s), [])

    const cycleRepeat = useCallback(() => {
        setRepeatMode((r) => (r === "off" ? "all" : r === "all" ? "one" : "off"))
    }, [])

    const toggleAutomix = useCallback(() => setAutomix((v) => !v), [])

    const canNext = stepIndex(currentIndex, 1) !== null
    const canPrevious = queue.length > 1 || engine.currentTime > 3

    const getCacheStats = useCallback(() => getAudioCacheStats(), [])

    const pruneAudioCache = useCallback(
        (keepRecent = 0) => {
            // The decoded cache is keyed by audio URL, so keep every URL a
            // queued track can play: its declared sources and the live one
            // (which a source resolver may have rewritten).
            const keepUrls = new Set<string>()
            for (const track of queue) {
                for (const source of getTrackSources(track)) keepUrls.add(source.url)
            }
            if (engine.currentSrc) keepUrls.add(engine.currentSrc)
            sharedAudioBufferCache.prune([...keepUrls], keepRecent)
        },
        [queue, engine.currentSrc]
    )

    const setCacheLimit = useCallback((maxBuffers: number) => {
        sharedAudioBufferCache.setMaxSize(maxBuffers)
    }, [])

    // Stable list of active plugin instance names for the arc menu's Plugins
    // branch (only re-derived when the plugin set itself changes).
    const pluginNames = useMemo<readonly string[]>(
        () => allPlugins.map((plugin) => plugin.name),
        [allPlugins]
    )

    const value = useMemo<SessionEngine>(
        () => ({
            audioRef: engine.audioRef,
            // These getters preserve imperative SessionEngine compatibility
            // without making the main context reactive to the 60 Hz timeline.
            get currentTime() {
                return timeValueRef.current.currentTime
            },
            get duration() {
                return timeValueRef.current.duration
            },
            get buffered() {
                return timeValueRef.current.buffered
            },
            bufferedRanges: engine.bufferedRanges,
            isPlaying: engine.isPlaying,
            volume: engine.volume,
            playbackRate: engine.playbackRate,
            spatialSupported: engine.spatialSupported,
            stereo: engine.stereo,
            pos: engine.pos,
            liteMode: engine.liteMode,
            isMuted: engine.isMuted,
            isBuffering: engine.isBuffering,
            isSeeking: engine.isSeeking,
            hasError: engine.hasError,
            errorMessage: engine.errorMessage,
            hasAudio: engine.hasAudio,
            currentSrc: engine.currentSrc,
            currentSourceIndex: engine.currentSourceIndex,
            sourceCount: engine.sourceCount,
            volumeUnsupported: engine.volumeUnsupported,
            autoplayBlocked: engine.autoplayBlocked,
            play: playWithRecoveryReset,
            pause: engine.pause,
            toggle: toggleWithRecoveryReset,
            seek: seekWithPlugins,
            seekBy: seekByWithPlugins,
            setSeeking: engine.setSeeking,
            setVolume: engine.setVolume,
            setOutputGain: engine.setOutputGain,
            setPlaybackRate: engine.setPlaybackRate,
            setStereo: engine.setStereo,
            setPos: engine.setPos,
            setLiteMode: engine.setLiteMode,
            toggleMute: engine.toggleMute,
            retry: retryWithRecoveryReset,
            loadAndPlay: loadAndPlayWithRecoveryReset,
            dismissAutoplayBlocked: engine.dismissAutoplayBlocked,
            preload: engine.preload,
            unload: engine.unload,
            fade: engine.fade,
            getBackendInfo: engine.getBackendInfo,
            getDecodedData: engine.getDecodedData,
            queue,
            currentIndex,
            currentTrack,
            shuffle,
            repeatMode,
            automix,
            canNext,
            canPrevious,
            pluginNames,
            setQueue,
            playTrack,
            enqueue,
            playNext,
            playNow,
            next,
            previous,
            clearQueue,
            moveQueueItem,
            removeFromQueue,
            toggleShuffle,
            cycleRepeat,
            toggleAutomix,
            subscribe,
            getCacheStats,
            pruneAudioCache,
            setCacheLimit,
        }),
        [
            engine.audioRef,
            engine.bufferedRanges,
            engine.isPlaying,
            engine.volume,
            engine.playbackRate,
            engine.spatialSupported,
            engine.stereo,
            engine.pos,
            engine.liteMode,
            engine.isMuted,
            engine.isBuffering,
            engine.isSeeking,
            engine.hasError,
            engine.errorMessage,
            engine.hasAudio,
            engine.currentSrc,
            engine.currentSourceIndex,
            engine.sourceCount,
            engine.volumeUnsupported,
            engine.autoplayBlocked,
            playWithRecoveryReset,
            engine.pause,
            toggleWithRecoveryReset,
            engine.setSeeking,
            engine.setVolume,
            engine.setOutputGain,
            engine.setPlaybackRate,
            engine.setStereo,
            engine.setPos,
            engine.setLiteMode,
            engine.toggleMute,
            retryWithRecoveryReset,
            loadAndPlayWithRecoveryReset,
            engine.dismissAutoplayBlocked,
            engine.preload,
            engine.unload,
            engine.fade,
            engine.getBackendInfo,
            engine.getDecodedData,
            seekWithPlugins,
            seekByWithPlugins,
            queue,
            currentIndex,
            currentTrack,
            shuffle,
            repeatMode,
            automix,
            canNext,
            canPrevious,
            pluginNames,
            setQueue,
            playTrack,
            enqueue,
            playNext,
            playNow,
            next,
            previous,
            clearQueue,
            moveQueueItem,
            removeFromQueue,
            toggleShuffle,
            cycleRepeat,
            toggleAutomix,
            subscribe,
            getCacheStats,
            pruneAudioCache,
            setCacheLimit,
        ]
    )

    return (
        <AudioSessionContext.Provider value={value}>
            <AudioSessionCueTargetContext.Provider value={cueEventTarget}>
                <AudioTimeProviderContext.Provider value>
                    <AudioTimeContext.Provider value={timeValue}>
                        {/*
                          The single, app-wide audio element. Skins never render their own.
                          It is always mounted: Web Audio's runtime fallback switches onto it,
                          so it must exist before the failure. Only a plain HTML5 request lets
                          React own `src`; Web Audio leaves it empty, and hybrid sets it
                          itself so CORS is requested before the first byte is fetched.
                        */}
                        <audio
                            ref={engine.audioRef}
                            src={
                                engine.getBackendInfo().requested === "html5"
                                    ? engine.currentSrc || undefined
                                    : undefined
                            }
                        />
                        {children}
                    </AudioTimeContext.Provider>
                </AudioTimeProviderContext.Provider>
            </AudioSessionCueTargetContext.Provider>
        </AudioSessionContext.Provider>
    )
}

/**
 * The cue event channel of the surrounding session, or null outside a provider.
 * Listen here for `event.emit` events and `sap-narrative-cue`; dispatch
 * `sap-dispatch-cue` here to run story-triggered cues.
 */
export function useAudioSessionCueTarget(): EventTarget | null {
    return useContext(AudioSessionCueTargetContext)
}

/** The session, or null outside a provider (unlike `useAudioSession`, never throws). */
export function useOptionalAudioSession(): SessionEngine | null {
    return useContext(AudioSessionContext)
}

/**
 * Read the global audio session. Throws if used outside an AudioSessionProvider.
 * Timeline fields remain readable snapshots for compatibility; useAudioTime is
 * the reactive subscription for currentTime, duration, and buffered.
 */
export function useAudioSession(): SessionEngine {
    const ctx = useContext(AudioSessionContext)
    if (!ctx) {
        throw new Error("useAudioSession must be used within an <AudioSessionProvider>")
    }
    return ctx
}

/**
 * Subscribe to the high-frequency playback timeline without re-rendering
 * consumers of the main audio session context.
 *
 * Presentational controls may pass a fallback to retain standalone usage
 * outside an AudioSessionProvider; inside a provider the live session wins.
 */
export function useAudioTime(fallback?: AudioTimeValue): AudioTimeValue {
    const value = useContext(AudioTimeContext)
    const hasProvider = useContext(AudioTimeProviderContext)
    return hasProvider || !fallback ? value : fallback
}
