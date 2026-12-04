import { useCallback, useId, useMemo, useState } from "react"
import {
    AudioSessionProvider,
    FaceGrid,
    SEISaveIcon,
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
import type { ShellTab } from "../../workshop/ui"
import { SessionController, SessionReadout } from "../shared/session"
import "./main-face.css"

/* The main face space: where the compact face is designed. It starts from the
   v4 Vault face (VaultRowPlayer), restored as the base, and looks like the row
   in the Vault app: the picture square, the select box, the flat row and the
   release year. The rows sit in the grid (FaceGrid), which scrolls like a
   music library's song list and lets a row slide aside for options. The face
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

/** The page's own picture for its Copy link option, as a host would bring one. */
function LinkGlyph() {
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
            <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
            <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
        </svg>
    )
}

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
    length: ListLength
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
            }
        })
    ).flat()
}

const SHELL_TABS: readonly ShellTab[] = [
    { id: "face", label: "Face" },
    { id: "controls", label: "Controls" },
    { id: "state", label: "State" },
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

/** Share commands for a row's menu: Email opens a mail draft, Copy link copies the song's link. */
function shareCommands(track: Track, append: Append): ArcCommandHost["commands"] {
    const url = track.audioFile ?? ""
    return {
        "share.email": () => {
            window.location.href = `mailto:?subject=${encodeURIComponent(
                `${track.title} by ${track.artist ?? ""}`
            )}&body=${encodeURIComponent(url)}`
        },
        "share.url": () => {
            if (!navigator.clipboard) {
                append("share.url → clipboard unavailable", "warn")
                return
            }
            navigator.clipboard.writeText(url).then(
                () => append(`share.url → link to “${track.title}” copied`, "ok"),
                () => append("share.url → copy failed", "error")
            )
        },
    }
}

function CompactFaceStage({
    tracks,
    rowMenu,
    studioScout,
    controllerShown,
    onShowController,
    append,
}: {
    tracks: readonly Track[]
    rowMenu: RowMenu
    studioScout: boolean
    controllerShown: boolean
    onShowController: () => void
    append: Append
}) {
    const s = useAudioSession()
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
    const [route, setRoute] = useState<WorkspaceRoute | null>(null)
    const entitlements = useMemo(() => ({ studioScout }), [studioScout])
    const vaultActions = useMemo(() => buildVaultTrackArcActions({ entitlements }), [entitlements])
    // Build each row's commands once, so a playback tick doesn't redraw every row.
    const rows = useMemo(
        () =>
            tracks.map((track) => ({
                key: track.id ?? track.title,
                track,
                commands: shareCommands(track, append),
            })),
        [tracks, append]
    )

    const toggleSelect = useCallback(
        (track: Track) => {
            const key = track.id ?? track.title
            setSelected((prev) => {
                const next = new Set(prev)
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
            })
            append(`select box on “${track.title}”`)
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
    // The options a row slides aside for. Swiping right keeps the grid's own
    // (Play Next, Play Later); swiping left shows these two from the page.
    const trailingActions = useMemo<readonly FaceGridAction[]>(
        () => [
            {
                id: "select",
                label: "Select",
                icon: <SEISaveIcon size={20} />,
                onAction: toggleSelect,
            },
            {
                id: "copy-link",
                label: "Copy link",
                icon: <LinkGlyph />,
                color: "#0a84ff",
                onAction: (track) => shareCommands(track, append)?.["share.url"]?.(),
            },
        ],
        [toggleSelect, append]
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
                    onToggleSelect={toggleSelect}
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
            <FaceGrid
                className="wk-mf__grid"
                label="Compact face rows"
                tracks={tracks}
                renderFace={renderFace}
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
                    Tap a row to start it. Swipe a row right or left for its options.
                </p>
            )}
            <SessionController route={route} onClose={() => setRoute(null)} />
        </div>
    )
}

export function MainFaceWorkspace() {
    const colorId = useId()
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
                listLength
            ),
        [trackSetId, rowArt, categories, releaseYear, listLength]
    )
    // A new picture, year, length or category list starts a fresh session (as
    // a new track set does), so the songs it plays match the rows.
    const sessionKey = `${trackSetId}:${rowArt}:${listLength}:${releaseYear ?? ""}:${categories.join("|")}`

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
                                    <CompactFaceStage
                                        tracks={tracks}
                                        rowMenu={rowMenu}
                                        studioScout={studioScout}
                                        controllerShown={controllerShown}
                                        onShowController={showController}
                                        append={append}
                                    />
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
                                        empty="Tap a row, or open a row's menu."
                                    />
                                </Panel>
                            </ShellPanel>
                        </>
                    }
                    controls={
                        <>
                            <ShellPanel tab="controls">
                                <Panel title="Stage">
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
                                        label="Tracks"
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
                                        hint="Appears when you tap a row"
                                        checked={controllerShown}
                                        onChange={setControllerShown}
                                    />
                                </Panel>
                                <Panel
                                    title="Row menu"
                                    hint="Each row keeps its action button, and the controller has the same one. The menu has its own space: Menu."
                                >
                                    <Segmented
                                        label="Menu"
                                        value={rowMenu}
                                        options={[
                                            { value: "vault", label: "Vault app's menu" },
                                            { value: "canonical", label: "SAP canonical" },
                                        ]}
                                        onChange={setRowMenu}
                                    />
                                    <Switch
                                        label="Studio Scout entitlement"
                                        hint="Off routes Agents › Scout to the free Demo Scout"
                                        checked={studioScout}
                                        onChange={setStudioScout}
                                    />
                                </Panel>
                                <Panel
                                    title="Categories"
                                    hint="A song's Vault category names its row at the end, and colors the playing row and the controller."
                                >
                                    <TextField label="Label" value={label} onChange={setLabel} />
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
                                        Register category
                                    </Button>
                                    {registered.length > 0 && (
                                        <ul
                                            className="wk-chip-list"
                                            aria-label="Categories registered here"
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
                                <Note>
                                    The base is the v4 Vault face (VaultRowPlayer), with the picture
                                    square, select box and flat row the Vault app gives it, and the
                                    release year on its quiet line. The rows sit in the grid
                                    (FaceGrid): it scrolls like a music library, and a row slides
                                    right for Play Next and Play Later or left for Select and Copy
                                    link. A long swipe runs the first option. The long list repeats
                                    the set so there is something to scroll; a blank release year
                                    hides that line. A tap on a row starts the song, and the
                                    universal controller does the rest. Registered categories last
                                    until this tab reloads.
                                </Note>
                            </ShellPanel>
                        </>
                    }
                />
            </MobileShell>
        </AudioSessionProvider>
    )
}
