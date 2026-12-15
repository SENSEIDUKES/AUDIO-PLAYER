import { useCallback, useEffect, useId, useMemo, useState } from "react"
import {
    AudioSessionProvider,
    CARD_FACE_PARTS,
    FacePartsProvider,
    FaceGrid,
    VAULT_FACE_PARTS,
    SEIDeleteIcon,
    UniversalController,
    VaultRowPlayer,
    buildVaultTrackArcActions,
    getAllVaultCategories,
    registerVaultCategory,
    useAudioSession,
} from "../../../audio-player"
import type {
    ArcCommandHost,
    FaceGridAction,
    FaceParts,
    Track,
    VaultCategoryMeta,
    WorkspaceRoute,
} from "../../../audio-player"
import { NO_LUCK_COVER, TRACK_SETS, TRACK_SET_OPTIONS, isTrackSetId } from "../../data"
import { useWorkspaceParam } from "../../workshop/routing"
import {
    Button,
    EventLog,
    MobileShell,
    Note,
    Panel,
    STAGE_WIDTH_OPTIONS,
    Segmented,
    SelectField,
    ShellPanel,
    SplitLayout,
    Switch,
    TextField,
    WidthFrame,
    parseStageWidth,
    useEventLog,
} from "../../workshop/ui"
import type { ReactNode } from "react"
import type { ShellTab } from "../../workshop/ui"
import { SessionController, SessionReadout } from "../shared/session"
import "./main-face.css"

/* The main face space: where the compact face is designed. Every part of the
   face can be kept or taken off (the Parts panel): the Vault keeps them all,
   an SPP card drops the picture, menu and year and plays from the row. It starts from the
   v4 Vault face (VaultRowPlayer), restored as the base, and looks like the row
   in the Vault app: the picture square, the flat row and the release year. The
   rows sit in the grid (FaceGrid), which scrolls like a music library's song
   list and lets a row slide aside for options: right for tagging and Share,
   left for Add to a playlist and Delete. The tagging boxes stay hidden until
   the shelf option turns tagging on. The face
   has no playback controls of its own: tapping a row starts that song and
   shows the universal controller, which owns play, pause, skip and seek. Each
   row keeps its action button and menu; the menu itself has its own space
   (Menu, `?workspace=menus-controller`). */

type RowMenu = "vault" | "canonical"
/** What the rows' squares show: the SEA mark (a song with no cover, as most
 *  Vault songs are), or a cover on every row. */
type RowArt = "mark" | "cover"

const ART_OPTIONS: ReadonlyArray<{ value: RowArt; label: string }> = [
    { value: "mark", label: "No cover (SEA mark)" },
    { value: "cover", label: "Song cover" },
]

function isRowArt(value: string): value is RowArt {
    return ART_OPTIONS.some((option) => option.value === value)
}

/** The page's own pictures for its swipe options, as a host would bring them. */
function Glyph({ children }: { children: ReactNode }) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {children}
        </svg>
    )
}

/** The Parts button: sliders, for tuning what the face shows. */
function SlidersGlyph() {
    return (
        <Glyph>
            <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
            <circle cx="16" cy="6" r="2" />
            <circle cx="10" cy="12" r="2" />
            <circle cx="18" cy="18" r="2" />
        </Glyph>
    )
}

/** The shelf: turns tagging on and off. */
function ShelfGlyph() {
    return (
        <Glyph>
            <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
        </Glyph>
    )
}

function ShareGlyph() {
    return (
        <Glyph>
            <path d="M12 15V3M8 7l4-4 4 4" />
            <path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8" />
        </Glyph>
    )
}

function PlusGlyph() {
    return (
        <Glyph>
            <path d="M12 5v14M5 12h14" />
        </Glyph>
    )
}

/** Which parts the face shows: the Vault's, an SPP card's, or a mix set here. */
type PartsPreset = "vault" | "card" | "custom"

const PARTS_OPTIONS: ReadonlyArray<{ value: PartsPreset; label: string }> = [
    { value: "vault", label: "Vault" },
    { value: "card", label: "SPP card" },
    { value: "custom", label: "Custom" },
]

function isPartsPreset(value: string): value is PartsPreset {
    return PARTS_OPTIONS.some((option) => option.value === value)
}

const PRESET_PARTS: Record<Exclude<PartsPreset, "custom">, Readonly<FaceParts>> = {
    vault: VAULT_FACE_PARTS,
    card: CARD_FACE_PARTS,
}

/** Each part's switch, in the order it sits on the row. */
const PART_SWITCHES: ReadonlyArray<{ part: keyof FaceParts; label: string; hint?: string }> = [
    { part: "art", label: "Picture", hint: "The song square" },
    { part: "play", label: "Play", hint: "Play and pause on the row itself" },
    { part: "artist", label: "Artist" },
    { part: "year", label: "Year", hint: "The release year" },
    { part: "time", label: "Time", hint: "On the playing row" },
    { part: "levels", label: "Levels", hint: "The level bars on the playing row" },
    { part: "word", label: "Word", hint: "At the end of the row" },
    { part: "menu", label: "Menu", hint: "The menu button" },
    { part: "swipe", label: "Swipe", hint: "The swipe options" },
]

/** The Settings tab's sections: one at a time, so each fits a phone screen. */
type SettingsSection = "songs" | "menu" | "words"

const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
    { id: "songs", label: "Songs" },
    { id: "menu", label: "Menu" },
    { id: "words", label: "Words" },
]

/** Where the word at the end of each row comes from. */
type Words = "vault" | "own"

const WORDS_OPTIONS: ReadonlyArray<{ value: Words; label: string }> = [
    { value: "vault", label: "Vault categories" },
    { value: "own", label: "Own words" },
]

function isWords(value: string): value is Words {
    return WORDS_OPTIONS.some((option) => option.value === value)
}

/** A card's own words, as an SPP card would name its clips. */
const OWN_WORDS: ReadonlyArray<NonNullable<Track["badge"]>> = [
    { text: "Dry", color: "#c084fc" },
    { text: "Processed", color: "#d4d4d8" },
    { text: "Live Take", color: "#e879f9" },
]

/** How many rows the grid holds: the set as it is, or enough of it to scroll. */
type ListLength = "set" | "long"

const LENGTH_OPTIONS: ReadonlyArray<{ value: ListLength; label: string }> = [
    { value: "long", label: "Long (to scroll)" },
    { value: "set", label: "The set" },
]
/** How many times the long list repeats the set. */
const LONG_REPEATS = 10

function isListLength(value: string): value is ListLength {
    return LENGTH_OPTIONS.some((option) => option.value === value)
}

/** A four-digit year from the stage's field, or nothing when it is blank or not a year. */
function parseYear(value: string): number | undefined {
    const year = Number(value.trim())
    return Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined
}

/**
 * Tag each song with this space's picture, release year and a rotating
 * category, so the color system shows. The long list repeats the set (each
 * copy with its own id) so there is something to scroll. The session plays
 * these same tagged songs, so the row and the universal controller always show
 * the same picture and color.
 */
function decorateTracks(
    tracks: readonly Track[],
    rowArt: RowArt,
    categories: readonly string[],
    releaseYear: number | undefined,
    length: ListLength,
    words: Words
): Track[] {
    const repeats = length === "long" ? LONG_REPEATS : 1
    return Array.from({ length: repeats }, (_, copy) =>
        tracks.map((track, i) => {
            const row = copy * tracks.length + i
            return {
                ...track,
                id: copy === 0 ? track.id : `${track.id ?? track.title}~${copy + 1}`,
                artwork: rowArt === "cover" ? (track.artwork ?? NO_LUCK_COVER) : undefined,
                releaseYear: track.releaseYear ?? releaseYear,
                vaultCategory: categories.length ? categories[row % categories.length] : undefined,
                badge: words === "own" ? OWN_WORDS[row % OWN_WORDS.length] : undefined,
            }
        })
    ).flat()
}

const SHELL_TABS: readonly ShellTab[] = [
    { id: "face", label: "Face" },
    { id: "settings", label: "Settings" },
    { id: "state", label: "Log" },
]

/** A stable id for a category registered on this page. */
function categoryId(label: string): string {
    const base = label
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
    return `custom-${base || "category"}`
}

type Append = ReturnType<typeof useEventLog>["append"]

/** The name a song goes by in this page's selection and its list. */
function keyOf(track: Track): string {
    return track.id ?? track.title
}

/** The link this page shares for a song. */
function linkOf(track: Track): string {
    return track.audioFile ?? ""
}

/** Copy a song's link, and say in the event log how it went. */
function copyLink(track: Track, append: Append, from: string) {
    if (!navigator.clipboard) {
        append(`${from} → clipboard unavailable`, "warn")
        return
    }
    navigator.clipboard.writeText(linkOf(track)).then(
        () => append(`${from} → link to “${track.title}” copied`, "ok"),
        () => append(`${from} → copy failed`, "error")
    )
}

/** Share commands for a row's menu: Email opens a mail draft, Copy link copies the song's link. */
function shareCommands(track: Track, append: Append): ArcCommandHost["commands"] {
    const url = linkOf(track)
    return {
        "share.email": () => {
            window.location.href = `mailto:?subject=${encodeURIComponent(
                `${track.title} by ${track.artist ?? ""}`
            )}&body=${encodeURIComponent(url)}`
        },
        "share.url": () => copyLink(track, append, "share.url"),
    }
}

function CompactFaceStage({
    tracks,
    rowMenu,
    studioScout,
    controllerShown,
    onShowController,
    append,
    swipe,
    hud,
    sheet,
}: {
    tracks: readonly Track[]
    swipe: boolean
    /** The bar over the top of the list: the parts preset and the Parts button. */
    hud?: ReactNode
    /** The parts sheet, over the bottom of the list while it is open. */
    sheet?: ReactNode
    rowMenu: RowMenu
    studioScout: boolean
    controllerShown: boolean
    onShowController: () => void
    append: Append
}) {
    const s = useAudioSession()
    // Tagging is off until a row's shelf option turns it on: only then do the
    // rows show their boxes.
    const [tagging, setTagging] = useState(false)
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
    const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set())
    const [route, setRoute] = useState<WorkspaceRoute | null>(null)
    const entitlements = useMemo(() => ({ studioScout }), [studioScout])
    const vaultActions = useMemo(() => buildVaultTrackArcActions({ entitlements }), [entitlements])
    // Build each row's commands once, so a playback tick doesn't redraw every row.
    const rows = useMemo(
        () =>
            tracks.map((track) => ({
                key: keyOf(track),
                track,
                commands: shareCommands(track, append),
            })),
        [tracks, append]
    )
    const shown = useMemo(
        () => (removed.size ? tracks.filter((track) => !removed.has(keyOf(track))) : tracks),
        [tracks, removed]
    )

    const toggleSelect = useCallback(
        (track: Track) => {
            const key = keyOf(track)
            setSelected((prev) => {
                const next = new Set(prev)
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
            })
            append(`tag box on “${track.title}”`)
        },
        [append]
    )

    const openRoute = useCallback(
        (next: WorkspaceRoute) => {
            setRoute(next)
            append(`menu → open ${next}`)
        },
        [append]
    )

    const select = useCallback(
        (track: Track) => {
            onShowController()
            append(`tap “${track.title}” → universal controller shows`, "ok")
        },
        [onShowController, append]
    )

    // The shelf: the first press shows the boxes and ticks the row it was
    // pressed on; the next one puts them away and lets the ticks go.
    const toggleTagging = useCallback(
        (track: Track) => {
            setTagging(!tagging)
            setSelected(tagging ? new Set() : new Set([keyOf(track)]))
            append(tagging ? "shelf → tagging off" : `shelf → tagging on, “${track.title}” ticked`)
        },
        [tagging, append]
    )
    // Share hands the song to the device's share sheet, or copies its link
    // where there isn't one.
    const share = useCallback(
        (track: Track) => {
            if (typeof navigator.share !== "function") {
                copyLink(track, append, "share")
                return
            }
            const url = linkOf(track)
            navigator
                .share({
                    title: track.title,
                    text: [track.title, track.artist].filter(Boolean).join(" by "),
                    ...(url ? { url } : null),
                })
                .then(
                    () => append(`share → “${track.title}” sent to the share sheet`, "ok"),
                    (error: unknown) => {
                        // Closing the sheet without sharing is not a failure.
                        if ((error as { name?: string } | null)?.name === "AbortError") return
                        append("share → the share sheet failed", "error")
                    }
                )
        },
        [append]
    )
    // There are no playlists yet, so this opens the screen that will hold them.
    const addToPlaylist = useCallback(
        (track: Track) => {
            setRoute("library:playlists")
            append(`add “${track.title}” to a playlist → open library:playlists`)
        },
        [append]
    )
    // Delete takes the row out of this list. The song leaves what plays next
    // in the effect below.
    const remove = useCallback(
        (track: Track) => {
            const key = keyOf(track)
            setRemoved((prev) => new Set(prev).add(key))
            setSelected((prev) => {
                if (!prev.has(key)) return prev
                const next = new Set(prev)
                next.delete(key)
                return next
            })
            append(`delete → “${track.title}” removed from the list`, "warn")
        },
        [append]
    )
    // A deleted song leaves the queue too, one at a time as the queue settles.
    // The song that is playing right now is let play on, and leaves once
    // another song takes over, so it can't come back around.
    const { queue, currentIndex, removeFromQueue } = s
    useEffect(() => {
        if (!removed.size) return
        const index = queue.findIndex(
            (queued, i) => i !== currentIndex && removed.has(keyOf(queued))
        )
        if (index >= 0) removeFromQueue(index)
    }, [removed, queue, currentIndex, removeFromQueue])
    // The options a row slides aside for. The first of each side sits at the
    // edge, and a long swipe runs it.
    const leadingActions = useMemo<readonly FaceGridAction[]>(
        () => [
            { id: "share", label: "Share", icon: <ShareGlyph />, onAction: share },
            {
                id: "tagging",
                label: tagging ? "Stop tagging" : "Tag songs",
                icon: <ShelfGlyph />,
                tone: "neutral",
                onAction: toggleTagging,
            },
        ],
        [share, tagging, toggleTagging]
    )
    const trailingActions = useMemo<readonly FaceGridAction[]>(
        () => [
            {
                id: "add-to-playlist",
                label: "Add to a playlist",
                icon: <PlusGlyph />,
                onAction: addToPlaylist,
            },
            {
                id: "delete",
                label: "Delete",
                icon: <SEIDeleteIcon size={20} />,
                tone: "danger",
                onAction: remove,
            },
        ],
        [addToPlaylist, remove]
    )
    // The controller opens the same menu as the row of the song it is playing.
    const currentTrack = s.currentTrack
    const controllerCommands = useMemo(
        () => (currentTrack ? shareCommands(currentTrack, append) : undefined),
        [currentTrack, append]
    )
    const rowsByTrack = useMemo(() => new Map(rows.map((row) => [row.track, row])), [rows])
    const renderFace = useCallback(
        (track: Track) => {
            const row = rowsByTrack.get(track)
            return (
                <VaultRowPlayer
                    track={track}
                    selected={row ? selected.has(row.key) : false}
                    onToggleSelect={tagging ? toggleSelect : undefined}
                    actions={rowMenu === "vault" ? vaultActions : undefined}
                    entitlements={entitlements}
                    activePluginIds={s.pluginNames}
                    commands={row?.commands}
                    onOpenWorkspace={openRoute}
                    onSelect={select}
                />
            )
        },
        [
            rowsByTrack,
            selected,
            tagging,
            toggleSelect,
            rowMenu,
            vaultActions,
            entitlements,
            s.pluginNames,
            openRoute,
            select,
        ]
    )
    return (
        <div className={`wk-mf${controllerShown ? " wk-mf--controller" : ""}`}>
            {hud}
            <FaceGrid
                className="wk-mf__grid"
                label="Compact face rows"
                tracks={shown}
                renderFace={renderFace}
                leadingActions={leadingActions}
                trailingActions={trailingActions}
            />
            {controllerShown ? (
                <div className="wk-mf__controller">
                    <UniversalController
                        actions={rowMenu === "vault" ? vaultActions : undefined}
                        entitlements={entitlements}
                        activePluginIds={s.pluginNames}
                        commands={controllerCommands}
                        onOpenWorkspace={openRoute}
                    />
                </div>
            ) : (
                <p className="wk-mf__hint">
                    {swipe
                        ? "Tap a row to start it. Swipe a row right or left for its options."
                        : "Tap a row to start it."}
                </p>
            )}
            {sheet}
            <SessionController route={route} onClose={() => setRoute(null)} />
        </div>
    )
}

export function MainFaceWorkspace() {
    const colorId = useId()
    const sheetId = useId()
    const sectionsId = useId()
    const [partsOpen, setPartsOpen] = useState(false)
    const [section, setSection] = useState<SettingsSection>("songs")
    const [trackSetParam, setTrackSet] = useWorkspaceParam("tracks", "no-luck")
    const trackSetId = isTrackSetId(trackSetParam) ? trackSetParam : "no-luck"
    const [widthParam, setWidth] = useWorkspaceParam("width", "auto")
    const [rowMenu, setRowMenu] = useState<RowMenu>("vault")
    const [controllerShown, setControllerShown] = useState(false)
    const showController = useCallback(() => setControllerShown(true), [])
    const [artParam, setArt] = useWorkspaceParam("art", "mark")
    const rowArt: RowArt = isRowArt(artParam) ? artParam : "mark"
    const [lengthParam, setLength] = useWorkspaceParam("list", "long")
    const listLength: ListLength = isListLength(lengthParam) ? lengthParam : "long"
    const [presetParam, setPreset] = useWorkspaceParam("parts", "vault")
    const preset: PartsPreset = isPartsPreset(presetParam) ? presetParam : "vault"
    const [customParts, setCustomParts] = useState<FaceParts>(() => ({ ...VAULT_FACE_PARTS }))
    const parts = preset === "custom" ? customParts : PRESET_PARTS[preset]
    // Flipping one part starts a custom mix from whatever was showing.
    const setPart = (part: keyof FaceParts, on: boolean) => {
        setCustomParts({ ...parts, [part]: on })
        setPreset("custom")
        append(`part “${part}” ${on ? "on" : "off"}`)
    }
    // Picking Custom starts from what is showing and opens the parts to change.
    const choosePreset = (next: PartsPreset) => {
        if (next === "custom") {
            setCustomParts({ ...parts })
            setPartsOpen(true)
        }
        setPreset(next)
    }
    const [wordsParam, setWords] = useWorkspaceParam("words", "vault")
    const words: Words = isWords(wordsParam) ? wordsParam : "vault"
    const [yearText, setYearText] = useState("2026")
    const releaseYear = parseYear(yearText)
    const [studioScout, setStudioScout] = useState(false)
    const [label, setLabel] = useState("Live Take")
    const [color, setColor] = useState("#e879f9")
    const [registered, setRegistered] = useState<Array<[string, VaultCategoryMeta]>>([])
    const { lines, append, clear } = useEventLog(40)

    // Rows rotate through the categories registered here first (so a new one
    // shows on row 1 right away), then every built-in.
    const categories = useMemo(
        () => [
            ...registered.map(([id]) => id),
            ...getAllVaultCategories()
                .map(([id]) => id)
                .filter((id) => !registered.some(([own]) => own === id)),
        ],
        [registered]
    )
    const tracks = useMemo(
        () =>
            decorateTracks(
                TRACK_SETS[trackSetId].tracks,
                rowArt,
                categories,
                releaseYear,
                listLength,
                words
            ),
        [trackSetId, rowArt, categories, releaseYear, listLength, words]
    )
    // A new picture, year, length or category list starts a fresh session (as
    // a new track set does), so the songs it plays match the rows.
    const sessionKey = `${trackSetId}:${rowArt}:${listLength}:${words}:${releaseYear ?? ""}:${categories.join("|")}`

    const register = () => {
        const name = label.trim()
        if (!name) return
        const id = categoryId(name)
        const meta = { label: name, color }
        registerVaultCategory(id, meta)
        setRegistered((prev) => [[id, meta], ...prev.filter(([existing]) => existing !== id)])
        append(`category “${name}” registered`)
    }

    return (
        <AudioSessionProvider key={sessionKey} initialQueue={tracks}>
            <MobileShell tabs={SHELL_TABS}>
                <SplitLayout
                    stage={
                        <>
                            <ShellPanel tab="face" fill>
                                <WidthFrame width={parseStageWidth(widthParam)}>
                                    <FacePartsProvider parts={parts}>
                                        <CompactFaceStage
                                            tracks={tracks}
                                            swipe={parts.swipe}
                                            rowMenu={rowMenu}
                                            studioScout={studioScout}
                                            controllerShown={controllerShown}
                                            onShowController={showController}
                                            append={append}
                                            hud={
                                                <div className="wk-mf-hud">
                                                    <div
                                                        className="wk-mf-hud__presets"
                                                        role="group"
                                                        aria-label="Parts preset"
                                                    >
                                                        {PARTS_OPTIONS.map((option) => (
                                                            <button
                                                                key={option.value}
                                                                type="button"
                                                                className="wk-mf-hud__preset"
                                                                aria-pressed={
                                                                    preset === option.value
                                                                }
                                                                onClick={() =>
                                                                    choosePreset(option.value)
                                                                }
                                                            >
                                                                {option.label}
                                                            </button>
                                                        ))}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="wk-mf-hud__parts"
                                                        aria-expanded={partsOpen}
                                                        aria-controls={sheetId}
                                                        aria-label="Parts"
                                                        onClick={() => setPartsOpen(!partsOpen)}
                                                    >
                                                        <SlidersGlyph />
                                                        <span className="wk-mf-hud__parts-text">
                                                            Parts
                                                        </span>
                                                    </button>
                                                </div>
                                            }
                                            sheet={
                                                partsOpen && (
                                                    <section
                                                        id={sheetId}
                                                        className="wk-mf-sheet"
                                                        aria-label="Parts shown"
                                                        onKeyDown={(event) => {
                                                            if (event.key === "Escape")
                                                                setPartsOpen(false)
                                                        }}
                                                    >
                                                        <header className="wk-mf-sheet__head">
                                                            <span className="wk-mf-sheet__title">
                                                                Parts shown
                                                            </span>
                                                            <button
                                                                type="button"
                                                                className="wk-mf-sheet__done"
                                                                onClick={() => setPartsOpen(false)}
                                                            >
                                                                Done
                                                            </button>
                                                        </header>
                                                        <p className="wk-mf-sheet__hint">
                                                            Tap a part to show or hide it. The
                                                            controller follows.
                                                        </p>
                                                        <div
                                                            className="wk-mf__parts"
                                                            role="group"
                                                            aria-label="Parts"
                                                        >
                                                            {PART_SWITCHES.map(
                                                                ({
                                                                    part,
                                                                    label: partLabel,
                                                                    hint,
                                                                }) => (
                                                                    <button
                                                                        key={part}
                                                                        type="button"
                                                                        className="wk-mf__part"
                                                                        aria-pressed={parts[part]}
                                                                        title={hint}
                                                                        onClick={() =>
                                                                            setPart(
                                                                                part,
                                                                                !parts[part]
                                                                            )
                                                                        }
                                                                    >
                                                                        {partLabel}
                                                                    </button>
                                                                )
                                                            )}
                                                        </div>
                                                    </section>
                                                )
                                            }
                                        />
                                    </FacePartsProvider>
                                </WidthFrame>
                            </ShellPanel>
                            <ShellPanel tab="state">
                                <Panel title="What's playing">
                                    <SessionReadout />
                                </Panel>
                                <Panel
                                    title="Events"
                                    actions={
                                        <Button variant="ghost" onClick={clear}>
                                            Clear
                                        </Button>
                                    }
                                >
                                    <EventLog
                                        lines={lines}
                                        empty="Tap a row, swipe one, or open a row's menu."
                                    />
                                </Panel>
                                <Note>
                                    This is the compact face from the Vault, in a list that scrolls
                                    like a music library. Tap a row to start it; the universal
                                    controller does the rest. Swipe a row right for Share and
                                    tagging, or left for Add to a playlist and Delete (the playlists
                                    screen isn&apos;t built yet, and Delete only lasts until the
                                    page reloads). The bar over the list picks which parts show: the
                                    Vault keeps them all, an SPP card drops the picture, menu and
                                    year and plays from each row, and Parts lets you mix your own.
                                    The controller always follows the rows.
                                </Note>
                            </ShellPanel>
                        </>
                    }
                    controls={
                        <ShellPanel tab="settings">
                            {/* One section at a time, so each fits a phone screen. */}
                            <div className="wk-mf-sections" role="tablist" aria-label="Settings">
                                {SETTINGS_SECTIONS.map((item) => (
                                    <button
                                        key={item.id}
                                        type="button"
                                        role="tab"
                                        id={`${sectionsId}-${item.id}`}
                                        className="wk-mf-sections__tab"
                                        aria-selected={section === item.id}
                                        aria-controls={`${sectionsId}-panel`}
                                        onClick={() => setSection(item.id)}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                            <div
                                className="wk-mf-section"
                                role="tabpanel"
                                id={`${sectionsId}-panel`}
                                aria-labelledby={`${sectionsId}-${section}`}
                            >
                                {section === "songs" && (
                                    <Panel title="Songs">
                                        {/* A phone already shows the face at its own width. */}
                                        <div className="wk-shell-wide-only">
                                            <Segmented
                                                label="Width"
                                                value={widthParam}
                                                options={STAGE_WIDTH_OPTIONS}
                                                onChange={setWidth}
                                            />
                                        </div>
                                        <SelectField
                                            label="Song set"
                                            value={trackSetId}
                                            options={TRACK_SET_OPTIONS}
                                            onChange={setTrackSet}
                                        />
                                        <Segmented
                                            label="List"
                                            value={listLength}
                                            options={LENGTH_OPTIONS}
                                            onChange={setLength}
                                        />
                                        <Segmented
                                            label="Picture"
                                            value={rowArt}
                                            options={ART_OPTIONS}
                                            onChange={setArt}
                                        />
                                        <TextField
                                            label="Release year"
                                            value={yearText}
                                            onChange={setYearText}
                                        />
                                        <Switch
                                            label="Universal controller"
                                            hint="Shows when you tap a row"
                                            checked={controllerShown}
                                            onChange={setControllerShown}
                                        />
                                    </Panel>
                                )}
                                {section === "menu" && (
                                    <Panel
                                        title="Menu"
                                        hint="The menu behind each row's action button. The controller opens the same one."
                                    >
                                        <Segmented
                                            label="Menu"
                                            value={rowMenu}
                                            options={[
                                                { value: "vault", label: "Vault app's" },
                                                { value: "canonical", label: "SAP's own" },
                                            ]}
                                            onChange={setRowMenu}
                                        />
                                        <Switch
                                            label="Studio Scout"
                                            hint="Off sends Agents › Scout to the free Demo Scout"
                                            checked={studioScout}
                                            onChange={setStudioScout}
                                        />
                                    </Panel>
                                )}
                                {section === "words" && (
                                    <Panel
                                        title="Words"
                                        hint="The word at the end of each row, in its own color."
                                    >
                                        <Segmented
                                            label="Words"
                                            value={words}
                                            options={WORDS_OPTIONS}
                                            onChange={setWords}
                                        />
                                        <TextField
                                            label="New category"
                                            value={label}
                                            onChange={setLabel}
                                        />
                                        <div className="wk-field__row">
                                            <label className="wk-field__label" htmlFor={colorId}>
                                                Color
                                            </label>
                                            <input
                                                id={colorId}
                                                type="color"
                                                value={color}
                                                onChange={(event) => setColor(event.target.value)}
                                            />
                                        </div>
                                        <Button
                                            onClick={register}
                                            variant="primary"
                                            disabled={!label.trim()}
                                        >
                                            Add category
                                        </Button>
                                        {registered.length > 0 && (
                                            <ul
                                                className="wk-chip-list"
                                                aria-label="Categories added here"
                                            >
                                                {registered.map(([id, meta]) => (
                                                    <li key={id} className="wk-mf__chip">
                                                        <span
                                                            className="wk-dot"
                                                            style={{ background: meta.color }}
                                                        />
                                                        {meta.label}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </Panel>
                                )}
                            </div>
                        </ShellPanel>
                    }
                />
            </MobileShell>
        </AudioSessionProvider>
    )
}
