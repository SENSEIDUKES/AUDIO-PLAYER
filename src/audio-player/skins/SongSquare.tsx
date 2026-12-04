import { useState } from "react"
import "./song-square.css"

/** SEA's mark: the square's default image when a song has no artwork. */
const SEA_MARK_URL = "https://images.seihouse.org/SEA%20LOGO/SEA%20LOGO.png"

export interface SongSquareProps {
    /** The song's artwork. */
    src?: string
    /**
     * The image shown when there is no artwork, or it fails to load. Defaults
     * to the SEA mark; `null` leaves the tinted square alone.
     */
    mark?: string | null
    /** The host face's class, which sets the square's size. */
    className?: string
}

/**
 * The square that stands for a song on the compact face and the universal
 * controller. A song's own artwork fills it; without one (or if it fails to
 * load) the mark sits on a ground tinted by the song's category color
 * (`--ap-vault-accent`), so a long list of recovered demos still reads as a
 * column and the color still says what kind of song it is. If the mark fails
 * too, the tinted ground stands on its own rather than a broken-image icon.
 */
export function SongSquare({ src, mark = SEA_MARK_URL, className }: SongSquareProps) {
    const [failed, setFailed] = useState<readonly string[]>([])
    const shown = [src, mark].find((url): url is string => !!url && !failed.includes(url))
    const isCover = shown !== undefined && shown === src
    return (
        <span
            className={`ap-square${isCover ? " ap-square--cover" : ""}${className ? ` ${className}` : ""}`}
            aria-hidden="true"
        >
            {shown && (
                <img
                    key={shown}
                    className={isCover ? "ap-square__img" : "ap-square__mark"}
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
