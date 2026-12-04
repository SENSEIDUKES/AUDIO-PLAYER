import { memo, useCallback, useMemo } from "react"
import type { CSSProperties } from "react"
import type { AudioPlayerTheme } from "../types"
import { useAudioSession, useAudioTime } from "../session/AudioSessionContext"
import { ExplicitBadge } from "../components/TrackMetadata"
import { ProgressBar } from "../components/ProgressBar"
import { formatSecondaryLine, formatVersionedTitle } from "../utils/formatMetadata"
import { formatTime } from "../utils/formatTime"
import { NextIcon, PauseIcon, PlayIcon, PrevIcon, SpinnerIcon } from "./icons"
import { SongSquare } from "./SongSquare"
import { getVaultCategoryMeta } from "./vaultCategories"
import { buildThemeVars } from "./themeVars"
import "./universal-controller.css"

export interface UniversalControllerProps extends AudioPlayerTheme {
    /**
     * The image on the song's square when it has no artwork. Defaults to the
     * SEA mark; `null` leaves the tinted square alone.
     */
    artworkMark?: string | null
    /** The controller's accessible name. Defaults to "Player". */
    label?: string
    className?: string
    style?: CSSProperties
}

/**
 * The universal controller: the one place playback lives. The compact face has
 * no playback controls, so a host shows this controller once a row is tapped,
 * and it drives the one shared session for every face: play and pause, the
 * previous and next song, and seeking, with the time on either side.
 *
 * It is drawn to match the compact face: the same song square (the artwork, or
 * the SEA mark tinted by the song's category color), the same title and artist
 * lines, and the category color carried into the play button and the
 * position line. It renders nothing until the session has a song. The host
 * decides where it sits; it rises into place when it first appears.
 */
export const UniversalController = memo(function UniversalController({
    artworkMark,
    label = "Player",
    className,
    style,
    ...theme
}: UniversalControllerProps) {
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
    if (!track) return null

    const category = getVaultCategoryMeta(track.vaultCategory)
    const title = formatVersionedTitle(track.title, track.versionLabel)
    const secondaryLine = formatSecondaryLine(track)
    const shownDuration = duration > 0 ? duration : 0
    const shownTime = Math.min(currentTime, shownDuration)

    return (
        <section
            className={`ap-uc${s.isPlaying ? " ap-uc--playing" : ""}${className ? ` ${className}` : ""}`}
            style={{
                ...themeVars,
                ...(category ? ({ "--ap-vault-accent": category.color } as CSSProperties) : {}),
                ...style,
            }}
            aria-label={label}
            data-vault-category={track.vaultCategory}
        >
            <div className="ap-uc__main">
                <SongSquare src={track.artwork} mark={artworkMark} className="ap-uc__art" />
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
                        secondaryLine && (
                            <span className="ap-uc__line" title={secondaryLine}>
                                {secondaryLine}
                            </span>
                        )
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
