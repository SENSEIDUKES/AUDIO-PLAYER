import type { CSSProperties, ReactNode } from "react"
import type { AudioPlayerPlugin } from "./core/plugins/PluginInterface"
import type { MediaSource } from "./properties/propertyTypes"
import type {
    AudioBackendErrorCode,
    AudioBackendInfo,
    AudioBackendKind,
} from "./core/audio/AudioBackend"
import type { CueManifest } from "./cues/cueTypes"
import type { ArcAction, ArcCommandHost } from "./menu/arcRouting"
import type { PlayerMenuProfile } from "./menu/menuProfile"
import type { LoudnessMeasurement } from "./narrative/loudness"

/**
 * Vault identity category. Drives a row's visual identity (accent color + label)
 * in the Vault list — demos, beats, mixes, masters, memos, Arc Notes, tracks
 * still being finished, and archived material. Display-only: it never affects
 * playback. The category → color/label map lives in `skins/vaultCategories.ts`.
 */
export type VaultCategory =
    "demo" | "beat" | "mix" | "master" | "memo" | "arcNote" | "toFinish" | "archived"

/** A song's own word and color, shown at the end of its row. */
export interface TrackBadge {
    /** The word, e.g. "Dry". */
    text: string
    /** A CSS color for the word and the song's accent. Defaults to the theme accent. */
    color?: string
}

/** A concrete audio URL plus an optional MIME type hint. */
export interface TrackSource {
    url: string
    type?: string
}

/** A resolver-owned playback URL and its optional resource cleanup. */
export interface ResolvedTrackSource {
    url: string
    /**
     * Releases resources owned by this resolution (for example, revoking an
     * object URL). The engine invokes this exactly once when the source stops
     * being active, including stale late resolutions and unmount cleanup.
     */
    release?: () => void
}

/** Value returned by an asynchronous `TrackSourceResolver`. */
export type TrackSourceResolution = string | ResolvedTrackSource

/**
 * Resolve a declared source into the effective URL attached to the backend.
 * Implementations should observe `signal`; results that arrive after abort are
 * never attached and are released immediately when they include `release`.
 */
export type TrackSourceResolver = (
    source: TrackSource,
    signal: AbortSignal
) => Promise<TrackSourceResolution>

/** Emitted when playback automatically moves from one source URL to another. */
export interface FallbackSourceEvent {
    /** Declared source URL that failed to resolve, load, or play. */
    failedSource: string
    /** Declared source URL the engine is switching to next. */
    nextSource: string
    /** Optional MIME type hint from the selected fallback source. */
    nextSourceType?: string
    /** Zero-based index of `nextSource` in the resolved, deduplicated source list. */
    sourceIndex: number
    /** Total number of resolved, deduplicated, and filtered candidates for the track. */
    sourceCount: number
    /** Normalized backend error, when available. */
    error?: AudioBackendErrorCode | string | null
}

/** A single playable track. */
export interface Track {
    /** Measured source loudness for ReaderMixer leveling; absent files retain unity gain. */
    loudness?: LoudnessMeasurement
    /**
     * Stable unique identifier. When provided, the engine uses it (instead of
     * title + audioFile) to distinguish between tracks that share the same URL.
     * Strongly recommended once you have a real library of tracks.
     */
    id?: string
    title: string
    artist: string
    /** Primary audio URL. Optional when `sources` provides the source list. */
    audioFile?: string
    /**
     * Ordered fallback URLs tried after `audioFile` fails. Ignored when
     * `sources` is provided.
     */
    fallbackSources?: string[]
    /**
     * Ordered source list. When provided, this list is authoritative: the first
     * usable URL is treated as the primary source and the rest as fallbacks.
     */
    sources?: TrackSource[]
    purchaseUrl?: string
    lyrics?: string
    /**
     * Precomputed waveform peaks (per-channel arrays of 0–1 amplitudes).
     * When present, the waveform renders instantly with no decode/download.
     */
    peaks?: number[][]
    /** Duration in seconds matching `peaks`. Required for peaks-only rendering. */
    waveformDuration?: number

    /* ---- Optional extended metadata (display-only, fully backward-compatible).
       None of these affect playback, queue, or plugin behavior; they refine how
       a face presents the track. Faces degrade gracefully when they're absent. */

    /** Album or release name shown on the secondary line where space permits. */
    albumTitle?: string
    /** Single/EP/Album release title, when it differs from `albumTitle`.
     *  Surfaced only in expanded contexts (e.g. the FullCard hero). */
    releaseTitle?: string
    /** Featured artists, kept separate from the primary `artist`. Rendered as
     *  "feat. A, B & C" after the artist. */
    featuredArtists?: string[]
    /** Version qualifier, e.g. "Radio Edit", "Extended Mix", "Remaster". */
    versionLabel?: string
    /** Explicit-content flag; renders a small "E" badge next to the title. */
    explicit?: boolean
    /** The year the song was released (or made), e.g. `2026`. The compact
     *  face shows it on its quiet line under the artist. */
    releaseYear?: number
    /** Generic secondary-line fallback used when there's no album or featured
     *  artist to show. */
    subtitle?: string
    /** Vault identity category. Gives a Vault row its accent color + status
     *  label without depending on per-row artwork. Ignored by other faces.
     *  Accepts the built-in `VaultCategory` values (with autocomplete) or any
     *  custom string registered via `registerVaultCategory`. */
    vaultCategory?: VaultCategory | (string & {})
    /** The song's own word at the end of its row (e.g. "Dry", "Processed",
     *  "Live Take") and, optionally, its color. Wins over `vaultCategory`, so
     *  a host is not limited to the Vault's words. The color also tints the
     *  playing row and the universal controller. Display only. */
    badge?: TrackBadge
    /** Artwork URL for the lock screen / OS media UI. When set, this is
     *  preferred over the player's background image for Media Session artwork. */
    artwork?: string

    /** Generic JSON CueManifest containing time-based events */
    cueManifest?: CueManifest
    /** URL to fetch a generic CueManifest asynchronously */
    cueManifestUrl?: string
    /** Signatures for cue or metadata validation by plugins */
    metadataSignatures?: string[]
}

/** Theme colors. Applied to the player root as CSS custom properties. */
export interface AudioPlayerTheme {
    /** Buttons, thumb, accents. */
    accentColor?: string
    /** Icon color sitting on top of the accent-filled play button. */
    playIconColor?: string
    /** Primary text (title / time). */
    textColor?: string
    /** Filled portion of the progress bar. */
    progressColor?: string
    /** Unfilled portion of the progress bar. */
    trackColor?: string
    /** Player background tint (sits over the optional background image). */
    backgroundColor?: string
    /**
     * Ambient glow color around the player root. Defaults to transparent
     * (no glow); the Auto Theme plugin sets it from the artwork.
     */
    glowColor?: string
    /**
     * Multiplier (0–150) on the ambient glow's size, independent of
     * `glowColor`'s own alpha. 100 is the default size; 0 disables the glow
     * entirely regardless of `glowColor`.
     */
    glowIntensity?: number
    /**
     * Delta (in percentage points, -20 to 40) applied to every shared
     * button's fill translucency. 0 reproduces the default fill; negative
     * values are more see-through, positive values are more solid.
     */
    buttonOpacity?: number
}

export interface BackgroundImage {
    src: string
    alt?: string
}

// Re-export the unified media descriptor so consumers can import it from the
// same module as the other player types.
export type { MediaSource, MediaKind } from "./properties/propertyTypes"

export interface AudioPlayerProps extends AudioPlayerTheme {
    /** Playlist. When non-empty, the player runs in playlist mode. */
    tracks?: Track[]

    /** Single-track fields (used when `tracks` is empty). */
    audioFile?: string
    fallbackSources?: string[]
    sources?: TrackSource[]
    title?: string
    artist?: string
    purchaseUrl?: string
    lyrics?: string

    /** Playback behavior. */
    autoPlay?: boolean
    /**
     * Legacy single-source loop toggle. Kept for backwards compatibility; when
     * `repeatMode` is omitted, `loop={true}` initializes repeat-one behavior.
     */
    loop?: boolean
    /** Initial playlist shuffle state. */
    shuffle?: boolean
    /** Initial repeat behavior. Defaults to `"one"` when `loop` is true. */
    repeatMode?: RepeatMode
    /** Initial Automix Lite (crossfade transitions) state. Playlist mode only. */
    automix?: boolean
    /** Optional lifecycle plugins. Empty by default. */
    plugins?: readonly AudioPlayerPlugin[]
    /**
     * A complete host-provided action menu. When set, the radial menu is
     * exactly this tree — no canonical category is merged in. Omit to get SAP's
     * canonical hierarchy.
     */
    actions?: ArcAction[]
    /**
     * Structured control over the canonical hierarchy: choose and order its
     * categories, or add your own alongside them. Ignored when `actions` is set.
     */
    menuProfile?: PlayerMenuProfile
    /**
     * Immediate command implementations for host-provided actions, merged over
     * the ones this player wires itself. Without a command, a host's immediate
     * leaf prunes rather than rendering dead.
     */
    menuCommands?: ArcCommandHost["commands"]
    /**
     * Extra capabilities for host actions that declare `requires`, merged over
     * the ones derived from this face's capability model.
     */
    menuCapabilities?: ArcCommandHost["capabilities"]
    /**
     * Playback backend. Leave unset: the `"hybrid"` default picks for you. It
     * streams through an `<audio>` element and, where element volume is
     * ignored (iOS), routes it through Web Audio so volume, fades and the
     * silent switch work; hosts that refuse CORS still play. `"html5"` is the
     * plain element; `"webaudio"` decodes the full file for sample-accurate
     * timing (short clips). Fixed at mount — remount (e.g. via `key`) to switch.
     */
    audioBackend?: AudioBackendKind
    /**
     * Optional asynchronous resolver for offline blobs or expiring private
     * URLs. Only active playback is resolved; `preload()` intentionally warms
     * declared URLs directly so resolver-owned resources cannot leak.
     */
    sourceResolver?: TrackSourceResolver
    /** Fired when the engine switches from a failed source to a fallback URL. */
    onFallbackSource?: (event: FallbackSourceEvent) => void

    /** Presentation. */
    backgroundImage?: BackgroundImage
    /**
     * Unified background media (image or video). Supersedes `backgroundImage`
     * when set; falls back to it otherwise. Video renders muted/looping behind
     * the player — the audio engine remains the sole source of sound.
     */
    backgroundMedia?: MediaSource | null
    /** Backdrop/background-image blur in px. */
    blurSize?: number
    /** Darken overlay over the background image, 0–100. */
    darkenAmount?: number
    showTracklist?: boolean
    /**
     * Show the volume slider. Defaults to `true` on desktop and `false` on
     * mobile/touch devices (e.g. iOS Safari), where programmatic volume is
     * ignored and the mute button is the reliable control. Pass an explicit
     * boolean to override the per-device default.
     */
    showVolume?: boolean
    /**
     * Render a wavesurfer.js waveform as the scrubber instead of the plain
     * progress bar. Lazy-loads wavesurfer; falls back to the progress bar
     * while peaks are loading or unavailable. Default false.
     */
    showWaveform?: boolean
    /** Waveform canvas height in px. Default 48. */
    waveformHeight?: number

    /** Typography (inline style objects). */
    titleFont?: CSSProperties
    artistFont?: CSSProperties

    /** Passthrough style/class for the root element. */
    className?: string
    style?: CSSProperties
}

/** Options accepted by the `useAudioPlayer` engine hook. */
export interface UseAudioPlayerOptions {
    /** Current source URL. Changing it loads a new track. */
    src: string
    /** Ordered fallback URLs tried after `src` fails. Ignored when `sources` is provided. */
    fallbackSources?: readonly string[]
    /**
     * Ordered source list. When provided, this list is authoritative: index 0 is
     * the primary source and later entries are tried on load/play failure.
     */
    sources?: readonly TrackSource[]
    /**
     * Opaque key that identifies the logical track. When two consecutive tracks
     * share the same `src` URL (e.g. identical audio files in a playlist), the
     * engine would not detect the track change from `src` alone. Setting a
     * unique `sourceKey` — e.g. `"${index}:${track.id ?? track.title}"` — forces
     * the reset/load lifecycle even when the URL is unchanged.
     * Defaults to `src` when omitted.
     */
    sourceKey?: string
    /**
     * Optional asynchronous resolver for offline blobs or expiring private
     * URLs. Resolution completes before a URL is attached to the backend.
     * `preload()` bypasses this resolver and warms declared URLs directly.
     */
    sourceResolver?: TrackSourceResolver
    autoPlay?: boolean
    /**
     * Initial playback position in seconds. Applied once to the initial logical
     * source after its duration is known; finite values clamp to that duration.
     */
    initialCurrentTime?: number
    loop?: boolean
    /** Fired when the current track reaches its end. */
    onEnded?: () => void
    /** Fired when the engine switches from a failed source to a fallback URL. */
    onFallbackSource?: (event: FallbackSourceEvent) => void
    /**
     * Fired after every declared source for the logical track has failed.
     * Autoplay-policy rejections are reported through `autoplayBlocked` instead.
     */
    onTerminalError?: (event: TerminalTrackErrorEvent) => void
    /** Playback backend. Leave unset for the automatic `"hybrid"` default. Fixed at mount. */
    audioBackend?: AudioBackendKind
}

/**
 * Conservative silence trims computed for a track by the Automix Lite
 * analysis. Milliseconds measured from the natural start/end of the file.
 */
export interface TrackTrims {
    trimStartMs: number
    trimEndMs: number
}

/**
 * Per-track metadata computed by the Automix Pro analysis. All fields are
 * optional: a partial result (e.g. trims without rhythm) is still usable, and
 * `confidence` tells consumers how much to trust the rhythm fields.
 */
export interface TrackAnalysis {
    /** Estimated tempo in beats per minute. */
    bpm?: number
    /** Beat positions in milliseconds of track time (head + tail segments only). */
    beats?: number[]
    /** Reserved for bar-start positions. Unfilled in v1. */
    downbeats?: number[]
    /** Mean loudness of the trimmed region mapped to 0..1. */
    energy?: number
    /** Decoded source duration in milliseconds. */
    durationMs?: number
    /** Decoded source sample rate. */
    sampleRateHz?: number
    /** Number of channels in the decoded source. */
    channelCount?: number
    /** Highest decoded sample level in dBFS (sample peak, not true peak). */
    peakDbfs?: number
    /** RMS level across the trimmed decoded audio in dBFS (not LUFS). */
    rmsDbfs?: number
    /** Difference between sample peak and overall RMS level. */
    crestFactorDb?: number
    /** 95th-to-10th percentile range of 50ms RMS windows above -60 dBFS. */
    rmsRangeDb?: number
    /** Fraction of analyzed samples whose absolute amplitude is at least 0.999. */
    clippingSampleRatio?: number
    /** Fraction of analyzed 50ms windows below the -40 dBFS silence threshold. */
    silenceRatio?: number
    /** Pearson correlation of the first two channels, or null for mono/constant audio. */
    stereoCorrelation?: number | null
    /** Compact 32-bin RMS waveform envelope in dBFS. */
    waveformRmsDbfs?: number[]
    /** Silence trims, same semantics as `TrackTrims`. */
    trimStartMs?: number
    trimEndMs?: number
    /** Beat-snapped position where an incoming deck should start playing. */
    transitionInMs?: number
    /** Beat-snapped position where an outgoing crossfade should start. */
    transitionOutMs?: number
    /** Rhythm reliability, 0..1. 0 means trims-only / rhythm unavailable. */
    confidence?: number
}

/** A single buffered range reported by the <audio> element. */
export interface BufferedRange {
    /** Inclusive start time in seconds. */
    start: number
    /** Exclusive end time in seconds. */
    end: number
}

/** Everything the UI needs from the engine hook. */
export interface AudioPlayerEngine {
    audioRef: React.RefObject<HTMLAudioElement | null>

    // State
    isPlaying: boolean
    currentTime: number
    duration: number
    /** Seconds buffered ahead (end of the furthest buffered range). */
    buffered: number
    /** All buffered ranges for advanced UIs (e.g. multi-segment progress). */
    bufferedRanges: BufferedRange[]
    volume: number
    /** Current playback rate. Defaults to 1x; supported range is 0.5x-4x. */
    playbackRate: number
    /** Whether the current route can position the session audio in 3D. */
    spatialSupported: boolean
    /** Requested stereo balance, from -1 (left) to 1 (right). */
    stereo: number
    /** Target 3D position. The origin bypasses the 3D processor. */
    pos: readonly [number, number, number]
    liteMode: boolean
    isMuted: boolean
    isBuffering: boolean
    isSeeking: boolean
    hasError: boolean
    errorMessage: string
    hasAudio: boolean
    /** The currently active resolved source URL, including fallback switches. */
    currentSrc: string
    /** Zero-based index of the active candidate in the declared source list. */
    currentSourceIndex: number
    /** Number of declared source candidates for the current logical track. */
    sourceCount: number
    /**
     * True when the host environment reports that the browser will not honor
     * programmatic volume changes (e.g. iOS Safari). Consumers can use this to
     * display a fallback hint and rely on the mute control only.
     */
    volumeUnsupported: boolean
    /**
     * True when the most recent autoplay attempt was blocked by the browser.
     * The UI can show a "tap to play" affordance so users know why nothing
     * started and how to recover.
     */
    autoplayBlocked: boolean

    // Actions
    play: (reportError?: boolean) => void
    pause: () => void
    toggle: () => void
    seek: (time: number) => void
    seekBy: (delta: number) => void
    setSeeking: (active: boolean) => void
    setVolume: (value: number) => void
    /** Optional output gain for a host mixer; preserves the user's volume and mute. */
    setOutputGain?: (gain: number) => void
    /** Set playback rate; finite values clamp to 0.5x-4x, others reset to 1x. */
    setPlaybackRate: (rate: number) => void
    setStereo: (pan: number) => void
    /** Move the session source. Returns false for invalid values or an unavailable route. */
    setPos: (x: number, y: number, z: number, durationMs?: number) => boolean
    /** Use equal-power panning for positioned audio. */
    setLiteMode: (enabled: boolean) => void
    toggleMute: () => void
    retry: () => void
    /** Imperatively reload + play (used by playlist track changes). */
    loadAndPlay: () => void
    /** Acknowledge the autoplay-blocked flag after presenting a UI affordance. */
    dismissAutoplayBlocked: () => void

    /**
     * Cache-warm a track without switching playback. When a source resolver is
     * configured, preload deliberately bypasses it and uses declared URLs only;
     * resolver-owned resources are acquired only for the active source.
     */
    preload: (track: Track) => void
    // Explicitly clear the active source, stop playback, and release refs.
    unload: () => void
    /** Ramp an independent 0–1 fade gain over durationMs, preserving user volume/mute and host gain.
     * Manual volume/mute controls reset the fade. Non-finite arguments are ignored.
     */
    fade: (to: number, durationMs: number) => void
    /** Which playback backend is running, whether it fell back, and what it can do. */
    getBackendInfo: () => AudioBackendInfo
    /**
     * Decoded PCM for the active source when the backend has it (webaudio
     * after load; null on html5). Used for waveform rendering.
     */
    getDecodedData: () => AudioBuffer | null
    /**
     * Live playback position in seconds, read straight from the backend. Unlike
     * `currentTime` (React state refreshed from animation frames, which stop while the
     * page is hidden) this is accurate whenever it is called.
     */
    getPosition?: () => number
}

/** How the global session behaves when a track ends. */
export type RepeatMode = "off" | "all" | "one"

/** How the global session responds after every source for a track has failed. */
export type TrackErrorPolicy = "stop" | "skip"

/** Terminal engine failure forwarded to the session queue policy. */
export interface TerminalTrackErrorEvent {
    /** User-facing normalized error message. */
    error: string
    /** Logical source identity supplied to `useAudioPlayer`. */
    sourceKey: string
    /** Whether playback was active or explicitly requested for this attempt. */
    playbackRequested: boolean
}

/** Distance modeling algorithms for spatial audio (Web Audio API standard). */
export type DistanceModelType = "linear" | "inverse" | "exponential"

/** Spatial audio configuration options matching Howler.js-style API. */
export interface SpatialAudioOptions {
    /** Stereo panning from -1 (left) to 1 (right). */
    stereo?: number

    /** 3D position [x, y, z] for the audio source. */
    pos?: [number, number, number]

    /** Orientation vector [x, y, z] � direction the sound is pointing. */
    orientation?: [number, number, number]

    /** Playback rate (pitch) from 0.5 to 4.0. */
    rate?: number

    /** Distance model algorithm. Default: "inverse". */
    distanceModel?: DistanceModelType

    /** Reference distance for distance calculations. Default: 1. */
    refDistance?: number

    /** Maximum distance for distance calculations. Default: 10000. */
    maxDistance?: number

    /** Rolloff factor for distance attenuation. Default: 1. */
    rolloffFactor?: number

    /** Inner angle of the audio cone (directional audio). Default: 360. */
    coneInnerAngle?: number

    /** Outer angle of the audio cone. Default: 360. */
    coneOuterAngle?: number

    /** Gain applied outside the audio cone. Default: 0. */
    coneOuterGain?: number
}

/** Current spatial audio state exposed to UI and plugins. */
export interface SpatialAudioState {
    /** Stereo pan value (-1 to 1). */
    stereo: number

    /** 3D position [x, y, z]. */
    pos: [number, number, number]

    /** Orientation vector [x, y, z]. */
    orientation: [number, number, number]

    /** Playback rate (0.5 to 4.0). */
    rate: number

    /** Distance model algorithm. */
    distanceModel: DistanceModelType

    /** Reference distance. */
    refDistance: number

    /** Maximum distance. */
    maxDistance: number

    /** Rolloff factor. */
    rolloffFactor: number

    /** Cone inner angle. */
    coneInnerAngle: number

    /** Cone outer angle. */
    coneOuterAngle: number

    /** Cone outer gain. */
    coneOuterGain: number

    /** Whether spatial audio is currently enabled. */
    isSpatialEnabled: boolean

    /** Whether lite mode (stereo-only, no 3D panner) is active. */
    liteMode: boolean
}

export interface PreloadConfig {
    /** Preload strategy. 'aggressive' preloads next 3 tracks. Default: 'next' */
    strategy: "none" | "next" | "aggressive"
    /** Max concurrent preloads. Default: 2 */
    maxConcurrent?: number
    /** Skip preload on cellular networks. Default: false */
    skipOnCellular?: boolean
}

export type PlayerEventType =
    "track-change" | "play" | "pause" | "queue-end" | "error" | "fallback-source"

export interface PlayerEventPayload {
    "track-change": { track: Track | null; previousIndex: number }
    play: { track: Track; currentTime: number }
    pause: { track: Track | null; currentTime: number }
    "queue-end": { reason: "normal" | "repeat-off" }
    error: { error: string; track: Track | null }
    "fallback-source": FallbackSourceEvent
}

export interface CacheStats {
    /** Buffers retained by WebAudioBackend instances, including paused buffers; overlaps cache bytes. */
    activeBufferBytes?: number
    /** Encoded bytes and transient copies; disk reads reserve their maximum until complete. */
    inFlightEncodedBytes?: number
    /** Policy reservation, not a measured native decoder allocation or hard heap cap. */
    decodingReservedBytes?: number
    activeLoads?: number
    queuedLoads?: number
    decodedBufferCount: number
    decodedBufferBytes: number
    preloadElementCount: number
    lruOrder: string[] // sourceKeys
}

/**
 * The global audio session. A superset of `AudioPlayerEngine`: anything that
 * accepts an `AudioPlayerEngine` (e.g. the presentational `ProgressBar` /
 * `VolumeControl` wiring) also accepts a `SessionEngine`. On top of the engine
 * it adds a queue and queue navigation so many UI skins can share one
 * `<audio>` element and stay in sync.
 */
export interface SessionEngine extends AudioPlayerEngine {
    /** The current playback queue. */
    queue: Track[]
    /** Index of the active track in `queue`, or -1 when the queue is empty. */
    currentIndex: number
    /** The active track, or null when the queue is empty. */
    currentTrack: Track | null
    /** Whether playback order is shuffled. */
    shuffle: boolean
    /** Repeat behavior at the end of a track. */
    repeatMode: RepeatMode
    /** Whether Automix Lite (two-deck crossfade transitions) is enabled. */
    automix: boolean
    /** True when there is a track to advance to. */
    canNext: boolean
    /** True when there is a track to go back to. */
    canPrevious: boolean
    /**
     * Instance names of the plugins active on this session (e.g.
     * "registry-lyrics"). Faces feed these to the arc menu so its Plugins
     * branch lists only currently active plugins.
     */
    pluginNames: readonly string[]

    /** Replace the queue. Optionally start at `startIndex` and begin playing. */
    setQueue: (tracks: Track[], startIndex?: number, autoPlay?: boolean) => void
    /** Jump to and play a queued track by index. */
    playTrack: (index: number) => void
    /** Append a track to the end of the queue (no playback change). */
    enqueue: (track: Track) => void
    /** Insert a track immediately after the active track ("Play Next").
     *  Falls back to an append when nothing is current. */
    playNext: (track: Track) => void
    /** Play a track immediately: jump to it if already queued, else append + play. */
    playNow: (track: Track) => void
    /** Advance to the next track (honors shuffle / repeat). */
    next: () => void
    /** Go to the previous track (restarts the current track if past 3s). */
    previous: () => void
    /** Empty the queue and stop playback. */
    clearQueue: () => void
    /** Move an item within the queue (drag-and-drop reorder). */
    moveQueueItem: (fromIndex: number, toIndex: number) => void
    /** Remove a track from the queue by index. No-op for the active track. */
    removeFromQueue: (index: number) => void
    /** Toggle shuffled playback order. */
    toggleShuffle: () => void
    /** Cycle repeat mode: off → all → one → off. */
    cycleRepeat: () => void
    /** Toggle Automix Lite crossfade transitions. */
    toggleAutomix: () => void

    /** Subscribe to player events. Returns unsubscribe function. */
    subscribe: <T extends PlayerEventType>(
        eventType: T,
        handler: (payload: PlayerEventPayload[T]) => void
    ) => () => void

    /** Get cache statistics */
    getCacheStats: () => CacheStats

    /** Clear decoded buffers not in current queue */
    pruneAudioCache: (keepRecent?: number) => void

    /** Set max decoded buffer count (default: 4) */
    setCacheLimit: (maxBuffers: number) => void
}

/** Props for `AudioSessionProvider`. */
export interface AudioSessionProviderProps {
    children: ReactNode
    /** Tracks the session starts with. */
    initialQueue?: Track[]
    /** Index within `initialQueue` to start on. Defaults to 0. */
    initialIndex?: number
    /**
     * Playback position restored for the initial queue item. Applied once after
     * metadata loads and does not imply autoplay. Defaults to 0.
     */
    initialCurrentTime?: number
    /** Best-effort autoplay of the first track on mount. */
    autoPlay?: boolean
    /** Initial repeat mode. Defaults to "off". */
    repeatMode?: RepeatMode
    /** Initial shuffle state. Defaults to false. */
    shuffle?: boolean
    /** Initial Automix Lite state. Defaults to false. */
    automix?: boolean
    /**
     * Queue behavior after every declared source for the active track fails.
     * `"stop"` preserves the existing behavior; `"skip"` advances only when
     * playback was requested. Defaults to `"stop"`.
     */
    trackErrorPolicy?: TrackErrorPolicy
    /** Optional lifecycle plugins for the shared session. Empty by default. */
    plugins?: readonly AudioPlayerPlugin[]
    /**
     * Playback backend for the shared session. Leave unset: the automatic
     * `"hybrid"` default streams, works on iPhone, and handles hosts with or
     * without CORS. `"webaudio"` is only for short, sample-accurate clips.
     */
    audioBackend?: AudioBackendKind
    /**
     * Optional asynchronous resolver for offline blobs or expiring private
     * URLs. Forwarded to the shared headless engine.
     */
    sourceResolver?: TrackSourceResolver
    /** Fired when the engine switches from a failed source to a fallback URL. */
    onFallbackSource?: (event: FallbackSourceEvent) => void
    /** Preload behavior configuration. */
    preloadConfig?: PreloadConfig
    /**
     * Event channel for cue plugins and `useNarrativeCueController` in this session
     * (`event.emit`, `sap-narrative-cue`, `sap-dispatch-cue`). Each provider creates a
     * private one by default, so two sessions never trigger each other. Pass `window` to
     * restore the old page-wide behavior, or share one target between sessions on purpose.
     */
    cueEventTarget?: EventTarget
}
