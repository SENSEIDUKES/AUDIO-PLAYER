import { createContext, useContext, useMemo } from "react"
import type { ReactNode } from "react"

/**
 * The parts of the compact face, the universal controller and the grid, each
 * of which a host can switch on or off. One list serves all three, so a host
 * sets its layout once and every piece agrees.
 */
export interface FaceParts {
    /** The song square: the artwork, or the SEA mark on a plain dark square. */
    art: boolean
    /** The action button that opens the song's menu. */
    menu: boolean
    /** The word at the end of the row (the song's `badge`, or its Vault category). */
    word: boolean
    /** The release year on the quiet line under the artist. */
    year: boolean
    /** The host's notes after the year on that quiet line. */
    notes: boolean
    /** The artist line under the title. */
    artist: boolean
    /** How far into the song it is, on the row that is playing. */
    time: boolean
    /** The level bars on the row that is playing. */
    levels: boolean
    /**
     * A round play and pause button at the start of the row. Off on the Vault,
     * where the universal controller owns playback; on for a card with a few
     * clips. It works alongside the controller: a tap on the row still picks
     * the song and tells the host.
     */
    play: boolean
    /** The grid's swipe options at either side of a row. */
    swipe: boolean
}

/** Every part's name, in the order a host would read them. */
export const FACE_PART_NAMES: readonly (keyof FaceParts)[] = Object.freeze([
    "art",
    "play",
    "artist",
    "year",
    "notes",
    "time",
    "levels",
    "word",
    "menu",
    "swipe",
])

/** The Vault's face: every part on except the row play button. This is the default. */
export const VAULT_FACE_PARTS: Readonly<FaceParts> = Object.freeze({
    art: true,
    menu: true,
    word: true,
    year: true,
    notes: true,
    artist: true,
    time: true,
    levels: true,
    play: false,
    swipe: true,
})

/**
 * A card that holds a few clips (an SPP card): no picture, menu, year, notes
 * or swipe options; the word, the artist line, the time, the level bars and
 * the row play button stay.
 */
export const CARD_FACE_PARTS: Readonly<FaceParts> = Object.freeze({
    art: false,
    menu: false,
    word: true,
    year: false,
    notes: false,
    artist: true,
    time: true,
    levels: true,
    play: true,
    swipe: false,
})

/** A starting set of parts with any single parts changed over it. */
export function resolveFaceParts(
    base: Readonly<FaceParts> = VAULT_FACE_PARTS,
    overrides?: Partial<FaceParts>
): Readonly<FaceParts> {
    if (!overrides) return base
    const next = { ...base }
    for (const name of FACE_PART_NAMES) {
        const value = overrides[name]
        if (typeof value === "boolean") next[name] = value
    }
    return next
}

const FacePartsContext = createContext<Readonly<FaceParts> | null>(null)

export interface FacePartsProviderProps {
    /**
     * The parts every face, controller and grid inside shows. A full preset
     * (`CARD_FACE_PARTS`), or some parts changed over the one around it (or
     * over the Vault's when there is none).
     */
    parts: Partial<FaceParts>
    children?: ReactNode
}

/**
 * Sets the parts once for everything inside: rows, the grid and the universal
 * controller. A `parts` prop on any one of them still wins over this.
 */
export function FacePartsProvider({ parts, children }: FacePartsProviderProps) {
    const outer = useContext(FacePartsContext)
    const key = FACE_PART_NAMES.map((name) => String(parts[name])).join(",")
    const value = useMemo(
        () => resolveFaceParts(outer ?? VAULT_FACE_PARTS, parts),
        // The parts are read through their key, so a fresh object with the
        // same switches doesn't redraw every row.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [outer, key]
    )
    return <FacePartsContext.Provider value={value}>{children}</FacePartsContext.Provider>
}

/**
 * The parts a face shows: its own `parts` prop over the nearest
 * `FacePartsProvider`, over the Vault's (everything on but the play button).
 */
export function useFaceParts(own?: Partial<FaceParts>): Readonly<FaceParts> {
    const around = useContext(FacePartsContext) ?? VAULT_FACE_PARTS
    const key = own ? FACE_PART_NAMES.map((name) => String(own[name])).join(",") : ""
    return useMemo(
        () => resolveFaceParts(around, own),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [around, key]
    )
}
