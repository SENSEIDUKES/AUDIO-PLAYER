import { memo, useCallback, useMemo } from "react"
import type { CSSProperties } from "react"
import type { AudioPlayerTheme } from "../types"
import { useAudioSession, useAudioTime } from "../session/AudioSessionContext"
import { ExplicitBadge } from "../components/TrackMetadata"
import { ProgressBar } from "../components/ProgressBar"
import { formatSecondaryLine, formatVersionedTitle } from "../utils/formatMetadata"
import { formatTime } from "../utils/formatTime"
import { faceSupportsAction } from "../surfaces/faceCapabilities"
import { ArcActionButton } from "../surfaces/ArcActionButton"
import type { WorkspaceRoute } from "../components/workspace/workspaceRoutes"
import { NextIcon, PauseIcon, PlayIcon, PrevIcon, SpinnerIcon } from "./icons"
import { SongSquare } from "./SongSquare"
import { resolveTrackWord } from "./vaultCategories"
import { useFaceParts } from "./faceParts"
import type { FaceParts } from "./faceParts"
import { buildThemeVars } from "./themeVars"
import { useSongMenu } from "./useSongMenu"
import type { SongMenuOptions } from "./useSongMenu"
import "./universal-controller.css"

/** The controller keeps the compact face's action button, so it follows that face's rule. */
const SHOW_ACTION = faceSupportsAction("vaultRow")

export interface UniversalControllerProps extends AudioPlayerTheme, SongMenuOptions {
    /**
     * The image on the song's square when it has no artwork. Defaults to the
     * SEA mark; `null` leaves the plain square alone.
     */
    artworkMark?: string | null
    /** The controller's accessible name. Defaults to "Player". */
    label?: string
    /**
     * Opens a workspace inside the "…" SAP Controller — the destination of
     * every settings action in the menu. Without it those leaves are pruned
     * rather than rendered dead.
     */
    onOpenWorkspace?: (route: WorkspaceRoute) => void
    /**
     * Which parts of the song line show: the square (`art`), the artist, the
     * year and the menu. Changes over the nearest `FacePartsProvider`, so the
     * controller matches the rows by default.
     */
    parts?: Partial<FaceParts>
    className?: string
    style?: CSSProperties
}

/**
 * The universal controller: the one place playback lives. The compact face has
 * no playback controls, so a host shows this controller once a row is tapped,
 * and it drives the one shared session for every face: play and pause, the
 * previous and next song, and seeking, with the time on either side.
 *
 * It is drawn to match the compact face. Its top line is the current song as
 * its row shows it: the same song square (the artwork, or the SEA mark filling
 * a plain dark square), the title, artist and release year, and the same
 * action button at the end, opening the same menu for that song (`actions`,
 * `menuProfile`, `commands` and the rest work as they do on the face). Under
 * it the playback controls sit centered, then the position line. The song's
 * color (its `badge`, or its Vault category) carries into the play button and
 * the position line. The square, artist, year and menu follow the same `parts`
 * as the rows (a `FacePartsProvider` around both, or its own `parts`). It
 * renders nothing until the session has a song. The host decides where it
 * sits; it rises into place when it first appears.
 */
export const UniversalController = memo(function UniversalController({
    artworkMark,
    label = "Player",
    actions,
    menuProfile,
    menuCapabilities,
    activePluginIds,
    entitlements,
    commands,
    onOpenWorkspace,
    parts: ownParts,
    className,
    style,
    ...theme
}: UniversalControllerProps) {
    const parts = useFaceParts(ownParts)
    const s = useAudioSession()
    const { currentTime, duration, buffered } = useAudioTime()
    const { seek, setSeeking } = s
    const startSeeking = useCallback(() => setSeeking(true), [setSeeking])
    const endSeeking = useCallback(() => setSeeking(false), [setSeeking])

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

    const track = s.currentTrack
    const menu = useSongMenu(track, {
        actions,
        menuProfile,
        menuCapabilities,
        activePluginIds,
        entitlements,
        commands,
    })
    if (!track) return null

    const accent = resolveTrackWord(track)?.color
    const title = formatVersionedTitle(track.title, track.versionLabel)
    const secondaryLine = formatSecondaryLine(track)
    const year = parts.year && Number.isFinite(track.releaseYear) ? track.releaseYear : undefined
    const shownDuration = duration > 0 ? duration : 0
    const shownTime = Math.min(currentTime, shownDuration)

    return (
        <section
            className={`ap-uc${s.isPlaying ? " ap-uc--playing" : ""}${className ? ` ${className}` : ""}`}
            style={{
                ...themeVars,
                ...(accent ? ({ "--ap-vault-accent": accent } as CSSProperties) : {}),
                ...style,
            }}
            aria-label={label}
            data-vault-category={track.vaultCategory}
        >
            <div className="ap-uc__head">
                {parts.art && (
                    <SongSquare src={track.artwork} mark={artworkMark} className="ap-uc__art" />
                )}
                <div className="ap-uc__meta">
                    <span className="ap-uc__title" title={title}>
                        <span className="ap-uc__title-text">{title}</span>
                        {track.explicit && <ExplicitBadge />}
                    </span>
                    {s.hasError ? (
                        <span className="ap-uc__line ap-uc__line--error" role="status">
                            Can&apos;t play this song
                            {s.errorMessage ? `: ${s.errorMessage}` : ""}
                        </span>
                    ) : (
                        parts.artist &&
                        secondaryLine && (
                            <span className="ap-uc__line" title={secondaryLine}>
                                {secondaryLine}
                            </span>
                        )
                    )}
                    {year !== undefined && <span className="ap-uc__year">{year}</span>}
                </div>
                {SHOW_ACTION && parts.menu && (
                    <ArcActionButton
                        actions={menu.actions}
                        commands={menu.commands}
                        capabilities={menu.capabilities}
                        onOpenWorkspace={onOpenWorkspace}
                        ariaLabel={`Actions for ${track.title}`}
                        className="ap-uc__action"
                    />
                )}
            </div>
            <div className="ap-uc__transport">
                <button
                    type="button"
                    className="ap-uc__btn ap-tap"
                    onClick={s.previous}
                    disabled={!s.canPrevious}
                    aria-label="Previous song"
                >
                    <PrevIcon />
                </button>
                <button
                    type="button"
                    className="ap-uc__btn ap-uc__play ap-tap"
                    onClick={s.toggle}
                    aria-label={s.isPlaying ? `Pause ${title}` : `Play ${title}`}
                >
                    {s.isBuffering && s.isPlaying ? (
                        <SpinnerIcon />
                    ) : s.isPlaying ? (
                        <PauseIcon />
                    ) : (
                        <PlayIcon />
                    )}
                </button>
                <button
                    type="button"
                    className="ap-uc__btn ap-tap"
                    onClick={s.next}
                    disabled={!s.canNext}
                    aria-label="Next song"
                >
                    <NextIcon />
                </button>
            </div>
            <div className="ap-uc__seek">
                <span className="ap-uc__time" aria-hidden="true">
                    {formatTime(shownTime)}
                </span>
                <ProgressBar
                    currentTime={currentTime}
                    duration={shownDuration}
                    buffered={buffered}
                    disabled={shownDuration <= 0}
                    isSeeking={s.isSeeking}
                    onSeek={seek}
                    onSeekStart={startSeeking}
                    onSeekEnd={endSeeking}
                />
                <span className="ap-uc__time" aria-hidden="true">
                    {formatTime(shownDuration)}
                </span>
            </div>
        </section>
    )
})

export default UniversalController
