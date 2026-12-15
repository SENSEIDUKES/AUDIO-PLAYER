import { Fragment, memo, useId, useMemo } from "react"
import type { CSSProperties } from "react"
import type { AudioPlayerTheme, Track } from "../types"
import { useAudioSession } from "../session/AudioSessionContext"
import { ExplicitBadge } from "../components/TrackMetadata"
import { AudioTimeText } from "../components/AudioTimeText"
import { formatSecondaryLine, formatVersionedTitle } from "../utils/formatMetadata"
import { trackKey } from "../utils/trackKey"
import { faceSupportsAction } from "../surfaces/faceCapabilities"
import { ArcActionButton } from "../surfaces/ArcActionButton"
import type { ArcAction, ArcCommandHost } from "../surfaces/ArcActionButton"
import type { PlayerMenuProfile } from "../menu/menuProfile"
import type { ArcMenuEntitlements } from "../menu/canonicalActions"
import type { WorkspaceRoute } from "../components/workspace/workspaceRoutes"
import { resolveTrackWord } from "./vaultCategories"
import { buildThemeVars } from "./themeVars"
import { SEISaveIcon } from "./seihouse-icons"
import { SongSquare } from "./SongSquare"
import { useSongMenu } from "./useSongMenu"
import { useFaceParts } from "./faceParts"
import type { FaceParts } from "./faceParts"
import { PauseIcon, PlayIcon, SpinnerIcon } from "./icons"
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
     * fails to load), filling the plain dark square. Defaults to the SEA mark.
     * Pass `null` for the plain square alone.
     */
    artworkMark?: string | null
    /**
     * Short notes shown after the release year on the row's quiet line, such
     * as where the song was routed or its tags.
     */
    notes?: readonly string[]
    /**
     * Which parts of the row show: the picture square, the play button, the
     * artist, the year, the notes, the time, the level bars, the word and the
     * menu. Changes over the nearest `FacePartsProvider`, or over the Vault's
     * parts (everything but the play button) when there is none.
     */
    parts?: Partial<FaceParts>
    className?: string
    style?: CSSProperties
}

/** Identify a track within the queue the same way the session's playNow does. */
function sameTrack(a: Track, b: Track): boolean {
    return trackKey(a) === trackKey(b)
}

const SHOW_VAULT_ACTION = faceSupportsAction("vaultRow")

const NO_NOTES: readonly string[] = Object.freeze([])

/**
 * The compact face: a slim list row, restored from the v4 Vault face as the base
 * for the new compact face. By default it has **no playback controls**. Tapping the row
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
 * The square at the start shows the song's artwork, or the SEA mark filling a
 * plain dark square. Under the title and artist a quiet line carries the
 * song's `releaseYear`, with any `notes` after it. The category's name (Mix,
 * Demo, Master…) sits in its own color at the end of the row, just before the
 * action button; while the song plays, the level bars sit beside it, toward
 * the middle of the row. The action button sits centered at the end of the
 * row, and the hairline under the row starts at the text, as in a music
 * library. Pass `onToggleSelect` for the select box
 * in front of the square. `FaceGrid` lays these rows out as a scrolling list
 * with swipe options.
 *
 * Every part is the host's to keep or take off (`parts`, or a
 * `FacePartsProvider` around the list): the square, the artist, the year and
 * notes, the time, the level bars, the word and the menu. The Vault keeps them
 * all. A card with a few clips (`CARD_FACE_PARTS`) drops the square, menu and
 * year, and turns on the `play` part: a round play and pause button at the
 * start of the row, which works alongside the universal controller. The word
 * is the song's own `badge` ("Dry", "Processed"), or its Vault category.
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
    artworkMark,
    notes = NO_NOTES,
    parts: ownParts,
    className,
    style,
    ...theme
}: VaultRowPlayerProps) {
    const s = useAudioSession()
    const isActive = s.currentTrack ? sameTrack(s.currentTrack, track) : false
    const isPlayingThis = isActive && s.isPlaying
    const parts = useFaceParts(ownParts)
    // The song's word: its own badge, or its Vault category. Its color tints
    // the row even when the word itself is switched off.
    const word = resolveTrackWord(track)
    const accent = word?.color
    const showWord = parts.word && !!word

    const versionedTitle = formatVersionedTitle(track.title, track.versionLabel)
    const secondaryLine = formatSecondaryLine(track)
    // The tap target's name carries the title, the explicit mark and the play
    // state; the artist line is its description, so it isn't lost to the label.
    const artistId = useId()
    const detailsId = useId()
    const kindId = useId()
    const spokenTitle = track.explicit ? `${versionedTitle}, explicit` : versionedTitle

    // The same menu the universal controller opens for this song: the queue
    // leaves act on *this* track, and host `commands` merge over them.
    const menu = useSongMenu(track, {
        actions,
        menuProfile,
        menuCapabilities,
        activePluginIds,
        entitlements,
        commands,
    })

    // A tap picks the song; it never pauses or skips. Those belong to the
    // universal controller the host shows from `onSelect`.
    const handleSelect = () => {
        if (!isActive) s.playNow(track)
        onSelect?.(track)
    }
    // The play button part, for hosts that want playback on the row itself
    // (a card with a few clips): it starts this song, or plays and pauses it
    // once it is the current one.
    const handlePlay = () => {
        if (isActive) s.toggle()
        else s.playNow(track)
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
        !parts.art && !onToggleSelect && !parts.play && "ap-vr--bare",
        isActive && "ap-vr--active",
        onToggleSelect && selected && "ap-vr--selected",
        className,
    ]
        .filter(Boolean)
        .join(" ")
    const year = parts.year && Number.isFinite(track.releaseYear) ? track.releaseYear : undefined
    const shownNotes = parts.notes ? notes : NO_NOTES
    const hasDetails = year !== undefined || shownNotes.length > 0
    const showArtist = parts.artist && !!secondaryLine
    const describedBy =
        [showArtist ? artistId : "", hasDetails ? detailsId : "", showWord ? kindId : ""]
            .filter(Boolean)
            .join(" ") || undefined

    return (
        <div
            className={rowClass}
            style={{
                ...themeVars,
                ...(accent ? ({ "--ap-vault-accent": accent } as CSSProperties) : {}),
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
            {parts.art && (
                <SongSquare src={track.artwork} mark={artworkMark} className="ap-vr__art" />
            )}
            {parts.play && (
                <button
                    type="button"
                    className="ap-vr__play ap-tap"
                    onClick={handlePlay}
                    aria-label={isPlayingThis ? `Pause ${spokenTitle}` : `Play ${spokenTitle}`}
                >
                    {isPlayingThis && s.isBuffering ? (
                        <SpinnerIcon />
                    ) : isPlayingThis ? (
                        <PauseIcon />
                    ) : (
                        <PlayIcon />
                    )}
                </button>
            )}
            <div className="ap-vr__body">
                <button
                    type="button"
                    className="ap-vr__select ap-tap"
                    onClick={handleSelect}
                    aria-label={
                        isActive
                            ? `${spokenTitle}, ${isPlayingThis ? "playing" : "paused"}`
                            : // With the play button beside it, that button is the one
                              // that says Play; the row is the song itself.
                              parts.play
                              ? spokenTitle
                              : `Play ${spokenTitle}`
                    }
                    aria-describedby={describedBy}
                >
                    {number !== undefined && <span className="ap-vr__num">{number}</span>}
                    <span className="ap-vr__meta">
                        <span className="ap-vr__title" title={versionedTitle}>
                            <span className="ap-vr__title-text">{versionedTitle}</span>
                            {track.explicit && <ExplicitBadge />}
                        </span>
                        {showArtist && (
                            <span className="ap-vr__artist" title={secondaryLine}>
                                <span id={artistId} className="ap-vr__artist-text">
                                    {secondaryLine}
                                </span>
                            </span>
                        )}
                        {hasDetails && (
                            <span id={detailsId} className="ap-vr__details">
                                {year !== undefined && (
                                    <span className="ap-vr__detail ap-vr__year">{year}</span>
                                )}
                                {shownNotes.map((note, i) => (
                                    // A note can repeat, so its place in the list keys it.
                                    // The space between them is for a screen reader, which
                                    // would otherwise run the year and the notes together.
                                    <Fragment key={`${i}:${note}`}>
                                        {" "}
                                        <span className="ap-vr__detail">{note}</span>
                                    </Fragment>
                                ))}
                            </span>
                        )}
                    </span>
                    {isActive && parts.time && (
                        <span className="ap-vr__time" aria-hidden="true">
                            <AudioTimeText value="currentTime" fallback={s.currentTime} />
                        </span>
                    )}
                    {isPlayingThis && parts.levels && (
                        <span className="ap-eq ap-vr__eq" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                        </span>
                    )}
                    {showWord && (
                        <span id={kindId} className="ap-vr__kind" title={word.label}>
                            {word.label}
                        </span>
                    )}
                </button>
                {SHOW_VAULT_ACTION && parts.menu && (
                    <ArcActionButton
                        actions={menu.actions}
                        commands={menu.commands}
                        capabilities={menu.capabilities}
                        onOpenWorkspace={onOpenWorkspace}
                        ariaLabel={`Actions for ${track.title}`}
                        className="ap-vr__action"
                    />
                )}
            </div>
        </div>
    )
})

export default VaultRowPlayer
