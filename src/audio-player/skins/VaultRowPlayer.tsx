import { memo, useId, useMemo, useState } from "react"
import type { CSSProperties } from "react"
import type { AudioPlayerTheme, Track } from "../types"
import { useAudioSession } from "../session/AudioSessionContext"
import { ExplicitBadge } from "../components/TrackMetadata"
import { AudioTimeText } from "../components/AudioTimeText"
import { formatSecondaryLine, formatVersionedTitle } from "../utils/formatMetadata"
import { trackKey } from "../utils/trackKey"
import { faceSupportsAction, faceSupportsSEICanvas } from "../surfaces/faceCapabilities"
import { ArcActionButton } from "../surfaces/ArcActionButton"
import type { ArcAction, ArcCommandHost } from "../surfaces/ArcActionButton"
import { resolvePlayerMenu } from "../menu/menuProfile"
import type { PlayerMenuProfile } from "../menu/menuProfile"
import type { ArcMenuEntitlements } from "../menu/canonicalActions"
import type { WorkspaceRoute } from "../components/workspace/workspaceRoutes"
import { getVaultCategoryMeta } from "./vaultCategories"
import { buildThemeVars } from "./themeVars"
import { SEISaveIcon } from "./seihouse-icons"
import "./vault-row.css"

export interface VaultRowPlayerProps extends AudioPlayerTheme {
    /** The track this row represents. */
    track: Track
    /** Optional 1-based number shown at the left of the row. */
    number?: number
    /**
     * A complete host-provided action menu for this row. When set, the wheel is
     * exactly this tree — no canonical category is merged in. This is the
     * extension point vault apps compose `buildVaultTrackArcActions()` into.
     * Omit to get SAP's canonical hierarchy.
     */
    actions?: ArcAction[]
    /**
     * Structured control over the canonical hierarchy: choose and order its
     * categories, or add your own alongside them. Ignored when `actions` is set.
     */
    menuProfile?: PlayerMenuProfile
    /**
     * Extra capabilities for host actions that declare `requires`, merged over
     * this row's own (which already declares `vault`).
     */
    menuCapabilities?: ArcCommandHost["capabilities"]
    /**
     * Ids of the plugins currently active on this player. Drives the canonical
     * menu's Plugins branch exactly as it does on every other face.
     */
    activePluginIds?: readonly string[]
    /** Entitlements gating the menu's Agents branch (Scout tier). */
    entitlements?: ArcMenuEntitlements
    /**
     * Extra immediate command implementations for this row's arc (e.g.
     * `"share.email"` / `"share.url"`). Merged over the row's built-in queue
     * commands — `"queue.insertAfterCurrent"` (Play Next) and `"queue.append"`
     * (Play Later) are wired to the shared session for this track by default.
     */
    commands?: ArcCommandHost["commands"]
    /**
     * Opens a workspace inside the "…" SAP Controller — the destination of every
     * settings action in the row's menu. The host owns the controller instance
     * for the list. Without it those leaves are pruned rather than rendered dead.
     */
    onOpenWorkspace?: (route: WorkspaceRoute) => void
    /**
     * Called when the row is tapped. The row has no playback controls of its
     * own: a tap starts this track in the shared session (unless it is already
     * the current track) and tells the host, which shows the universal
     * controller. Play, pause, skip and seek all live on that controller.
     */
    onSelect?: (track: Track) => void
    /**
     * Shows the select box at the start of the row and calls this when it is
     * pressed. The host keeps the selection; pass `selected` to show it.
     * Without it the row has no select box.
     */
    onToggleSelect?: (track: Track) => void
    /** Whether this row is in the host's selection. Only drawn with `onToggleSelect`. */
    selected?: boolean
    /**
     * The image on the square when the track has no artwork (or its artwork
     * fails to load), drawn on a ground tinted by the category color. Defaults
     * to the SEA mark. Pass `null` for the tinted square alone.
     */
    artworkMark?: string | null
    /**
     * Short notes shown after the kind word on the row's second line, such as
     * where the song was routed or its tags.
     */
    notes?: readonly string[]
    className?: string
    style?: CSSProperties
}

/** Identify a track within the queue the same way the session's playNow does. */
function sameTrack(a: Track, b: Track): boolean {
    return trackKey(a) === trackKey(b)
}

/** Static capabilities descriptor for VaultRowPlayer to avoid per-render allocations across lists. */
const VAULT_ROW_CAPABILITIES: ArcCommandHost["capabilities"] = Object.freeze({
    vault: true,
    canvas: faceSupportsSEICanvas("vaultRow"),
})

const SHOW_VAULT_ACTION = faceSupportsAction("vaultRow")

/** SEA's mark: the square's default image when a song has no artwork. */
const SEA_MARK_URL = "https://images.seihouse.org/SEA%20LOGO/SEA%20LOGO.png"

const NO_NOTES: readonly string[] = Object.freeze([])

/**
 * The square at the start of the row. A song's own artwork fills it; without
 * one (or if it fails to load) the mark sits on a ground tinted by the song's
 * category color, so a long list of recovered demos still reads as a column,
 * and the color still says what kind of song it is. If the mark fails too, the
 * tinted ground stands on its own rather than a broken-image icon.
 */
function RowArtwork({ src, mark }: { src?: string; mark: string | null }) {
    const [failed, setFailed] = useState<readonly string[]>([])
    const shown = [src, mark].find((url): url is string => !!url && !failed.includes(url))
    const isCover = shown !== undefined && shown === src
    return (
        <span className={`ap-vr__art${isCover ? " ap-vr__art--cover" : ""}`} aria-hidden="true">
            {shown && (
                <img
                    key={shown}
                    className={isCover ? "ap-vr__art-img" : "ap-vr__art-mark"}
                    src={shown}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={() => setFailed((prev) => [...prev, shown])}
                />
            )}
        </span>
    )
}

/**
 * The compact face: a slim list row, restored from the v4 Vault face as the base
 * for the new compact face. It has **no playback controls**. Tapping the row
 * starts this track in the one shared session (or leaves it alone if it is
 * already the current track) and calls `onSelect`, so the host can show the
 * universal controller, which owns play, pause, skip and seek for every face.
 * When this row is the current track it shows that it is playing and how far
 * in it is, but never offers a control for it.
 *
 * Capability-driven (`PLAYER_FACE_CAPABILITIES.vaultRow`, compact family):
 * `supportsSEICanvas: false` and `supportsScrubberCanvas: false`, so a row
 * mounts no scrubber of its own.
 *
 * Its action button carries SAP's canonical hierarchy by default, with one
 * capability difference in each direction: no Canvas leaf (it can't host the
 * canvas), plus the Vault arm (it genuinely represents a vault-managed track).
 * A host owns that composition though: pass `actions` (e.g.
 * `buildVaultTrackArcActions()`) for its own menu, or `menuProfile` to pick from
 * the canonical categories.
 *
 * It looks like the row in the Vault app: a flat list row, not a boxed card.
 * The square at the start shows the song's artwork, or the SEA mark on a ground
 * tinted by its category color; the category's name sits in that same color on
 * a quiet second line, with any `notes` after it. Pass `onToggleSelect` for the
 * select box in front of the square.
 */
export const VaultRowPlayer = memo(function VaultRowPlayer({
    track,
    number,
    actions,
    menuProfile,
    menuCapabilities,
    activePluginIds,
    entitlements,
    commands,
    onOpenWorkspace,
    onSelect,
    onToggleSelect,
    selected = false,
    artworkMark = SEA_MARK_URL,
    notes = NO_NOTES,
    className,
    style,
    ...theme
}: VaultRowPlayerProps) {
    const s = useAudioSession()
    const isActive = s.currentTrack ? sameTrack(s.currentTrack, track) : false
    const isPlayingThis = isActive && s.isPlaying
    const category = track.vaultCategory ? getVaultCategoryMeta(track.vaultCategory) : undefined

    const versionedTitle = formatVersionedTitle(track.title, track.versionLabel)
    const secondaryLine = formatSecondaryLine(track)
    // The tap target's name carries the title, the explicit mark and the play
    // state; the artist line is its description, so it isn't lost to the label.
    const artistId = useId()
    const spokenTitle = track.explicit ? `${versionedTitle}, explicit` : versionedTitle

    // The row's built-in immediate commands bind the arc's queue leaves to the
    // shared session for *this* track: Play Next inserts right after the active
    // track, Play Later appends. Host `commands` merge over them, so a host can
    // add (or override) commands like share.email/share.url per row.
    // Depend on the two stable callbacks, not the whole session object — the
    // session value changes on every playback tick, which would re-memoize
    // this map on each render across a long list of rows.
    const { playNext, enqueue } = s
    const rowCommands = useMemo<ArcCommandHost["commands"]>(
        () => ({
            "queue.insertAfterCurrent": () => playNext(track),
            "queue.append": () => enqueue(track),
            ...commands,
        }),
        [playNext, enqueue, track, commands]
    )
    const rowActions = useMemo(
        () => resolvePlayerMenu({ actions, menuProfile, activePluginIds, entitlements }),
        [actions, menuProfile, activePluginIds, entitlements]
    )
    // The frozen module constant covers the common case, so a long list
    // allocates nothing here; only a host adding its own gates pays for a merge.
    const rowCapabilities = useMemo(
        () =>
            menuCapabilities
                ? { ...VAULT_ROW_CAPABILITIES, ...menuCapabilities }
                : VAULT_ROW_CAPABILITIES,
        [menuCapabilities]
    )

    // A tap picks the song; it never pauses or skips. Those belong to the
    // universal controller the host shows from `onSelect`.
    const handleSelect = () => {
        if (!isActive) s.playNow(track)
        onSelect?.(track)
    }

    const themeVars = useMemo(
        () => buildThemeVars(theme),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
            theme.accentColor,
            theme.playIconColor,
            theme.textColor,
            theme.progressColor,
            theme.trackColor,
            theme.backgroundColor,
            theme.glowColor,
            theme.glowIntensity,
            theme.buttonOpacity,
        ]
    )

    const rowClass = [
        "ap-vr",
        isActive && "ap-vr--active",
        onToggleSelect && selected && "ap-vr--selected",
        className,
    ]
        .filter(Boolean)
        .join(" ")
    const hasDecisions = Boolean(category) || notes.length > 0

    return (
        <div
            className={rowClass}
            style={{
                ...themeVars,
                ...(category ? ({ "--ap-vault-accent": category.color } as CSSProperties) : {}),
                ...style,
            }}
            data-vault-category={track.vaultCategory}
            aria-current={isActive ? "true" : undefined}
        >
            {onToggleSelect && (
                <button
                    type="button"
                    className="ap-vr__check ap-tap"
                    onClick={() => onToggleSelect(track)}
                    aria-label={`Select ${versionedTitle}`}
                    aria-pressed={selected}
                >
                    <span className="ap-vr__box">
                        {selected && <SEISaveIcon size={11} aria-hidden="true" />}
                    </span>
                </button>
            )}
            <RowArtwork src={track.artwork} mark={artworkMark} />
            <div className="ap-vr__body">
                <div className="ap-vr__main">
                    <button
                        type="button"
                        className="ap-vr__select ap-tap"
                        onClick={handleSelect}
                        aria-label={
                            isActive
                                ? `${spokenTitle}, ${isPlayingThis ? "playing" : "paused"}`
                                : `Play ${spokenTitle}`
                        }
                        aria-describedby={secondaryLine ? artistId : undefined}
                    >
                        {number !== undefined && <span className="ap-vr__num">{number}</span>}
                        <span className="ap-vr__meta">
                            <span className="ap-vr__title" title={versionedTitle}>
                                <span className="ap-vr__title-text">{versionedTitle}</span>
                                {track.explicit && <ExplicitBadge />}
                            </span>
                            {secondaryLine && (
                                <span className="ap-vr__artist" title={secondaryLine}>
                                    <span id={artistId} className="ap-vr__artist-text">
                                        {secondaryLine}
                                    </span>
                                </span>
                            )}
                        </span>
                        {isActive && (
                            <span className="ap-vr__time" aria-hidden="true">
                                <AudioTimeText value="currentTime" fallback={s.currentTime} />
                            </span>
                        )}
                        {isPlayingThis && (
                            <span className="ap-eq ap-vr__eq" aria-hidden="true">
                                <i />
                                <i />
                                <i />
                            </span>
                        )}
                    </button>
                    {SHOW_VAULT_ACTION && (
                        <ArcActionButton
                            actions={rowActions}
                            commands={rowCommands}
                            capabilities={rowCapabilities}
                            onOpenWorkspace={onOpenWorkspace}
                            ariaLabel={`Actions for ${track.title}`}
                            className="ap-vr__action"
                        />
                    )}
                </div>
                {hasDecisions && (
                    <p className="ap-vr__decisions">
                        {category && (
                            <span className="ap-vr__decision ap-vr__kind">{category.label}</span>
                        )}
                        {notes.map((note) => (
                            <span key={note} className="ap-vr__decision">
                                {note}
                            </span>
                        ))}
                    </p>
                )}
            </div>
        </div>
    )
})

export default VaultRowPlayer
