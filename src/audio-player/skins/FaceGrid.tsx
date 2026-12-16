import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type {
    CSSProperties,
    KeyboardEvent as ReactKeyboardEvent,
    MouseEvent as ReactMouseEvent,
    PointerEvent as ReactPointerEvent,
    ReactNode,
    TouchEvent as ReactTouchEvent,
} from "react"
import type { AudioPlayerTheme, Track } from "../types"
import { useAudioSession } from "../session/AudioSessionContext"
import { trackKey } from "../utils/trackKey"
import { buildThemeVars } from "./themeVars"
import { NextIcon, QueueIcon } from "./icons"
import { VaultRowPlayer } from "./VaultRowPlayer"
import { useFaceParts } from "./faceParts"
import type { FaceParts } from "./faceParts"
import "./face-grid.css"

/** One option revealed by swiping a row of the grid sideways. */
export interface FaceGridAction {
    /** Stable id, unique on its side of the row. */
    id: string
    /** The option's name: what a screen reader hears, and its text when it has no icon. */
    label: string
    /** The option's picture. Without one, the label is drawn instead. */
    icon?: ReactNode
    /**
     * How the option is colored: `"accent"` (the default) is the theme's accent,
     * `"neutral"` is quiet glass, `"danger"` is red for something that removes.
     */
    tone?: "accent" | "neutral" | "danger"
    /** A CSS color for the option, over its tone. */
    color?: string
    /** Runs when the option is pressed, or when its side is swiped all the way. */
    onAction: (track: Track) => void
}

export interface FaceGridProps extends AudioPlayerTheme {
    /** The songs, one row each, in order. */
    tracks: readonly Track[]
    /**
     * Draws one row's face. Defaults to the compact face (`VaultRowPlayer`)
     * with the grid's theme. Return the face only: the grid adds the row, its
     * swipe options and the scrolling around it.
     */
    renderFace?: (track: Track, index: number) => ReactNode
    /**
     * The options at the start of a row, shown by swiping it to the right. The
     * first is the main one: it sits at the edge and runs on a full swipe.
     * Defaults to Play Next and Play Later on the shared session. Pass an
     * empty list for none.
     */
    leadingActions?: readonly FaceGridAction[]
    /**
     * The options at the end of a row, shown by swiping it to the left. The
     * first is the main one: it sits at the edge and runs on a full swipe.
     * None by default.
     */
    trailingActions?: readonly FaceGridAction[]
    /** The list's accessible name. Defaults to "Songs". */
    label?: string
    /**
     * Which parts show, over the nearest `FacePartsProvider`. With `swipe`
     * off the rows don't slide aside at all; the rest go to the default face.
     */
    parts?: Partial<FaceParts>
    className?: string
    style?: CSSProperties
}

type Side = "leading" | "trailing"

/** The width of one swipe option, and the space between options, in px. */
const ACTION_SIZE = 56
const ACTION_GAP = 6
/** How far a finger moves before the grid decides it is a swipe or a scroll. */
const SLOP = 10
/** A flick faster than this (px/ms) opens or closes a row whatever its position. */
const FLICK = 0.35
/** Speed is read over at least this long (ms); shorter samples are mostly noise. */
const SPEED_WINDOW = 8
/** A finger that rested this long (ms) before lifting was placing the row, not flicking it. */
const FLICK_REST = 90

const NO_ACTIONS: readonly FaceGridAction[] = Object.freeze([])

/** Controls a swipe should never start on: they use sideways movement themselves. */
const OWN_DRAG = "input, textarea, select, [role='slider'], [contenteditable='true']"

/** Give a tray the room the face has left, and hide it once it has none. */
function showTray(tray: HTMLElement | null, width: number) {
    if (!tray) return
    tray.style.width = `${width}px`
    tray.classList.toggle("ap-fg__tray--shown", width > 0)
}

function trayWidth(count: number): number {
    return count > 0 ? count * (ACTION_SIZE + ACTION_GAP) : 0
}

/** Keeps one row open at a time, and closes it when the list moves on. */
interface OpenRowHub {
    claim: (close: () => void, row: HTMLElement) => void
    release: (close: () => void) => void
    closeUnless: (target: EventTarget | null) => void
    closeAll: () => void
    /** A row has a finger on it; `letGo` drops that touch if its end is never heard. */
    press: (letGo: () => void) => void
    lift: (letGo: () => void) => void
    /** A new press began somewhere, so any earlier one is over, heard or not. */
    newPress: () => void
}

function createOpenRowHub(): OpenRowHub {
    let current: { close: () => void; row: HTMLElement } | null = null
    // Every row with a finger on it: two fingers can rest on two rows.
    const pressed = new Set<() => void>()
    return {
        press(letGo) {
            pressed.add(letGo)
        },
        lift(letGo) {
            pressed.delete(letGo)
        },
        newPress() {
            const stale = [...pressed]
            pressed.clear()
            for (const letGo of stale) letGo()
        },
        claim(close, row) {
            if (current && current.close !== close) current.close()
            current = { close, row }
        },
        release(close) {
            if (current?.close === close) current = null
        },
        closeUnless(target) {
            if (!current) return
            if (target instanceof Node && current.row.contains(target)) return
            const { close } = current
            current = null
            close()
        },
        closeAll() {
            if (!current) return
            const { close } = current
            current = null
            close()
        },
    }
}

interface Drag {
    pointerId: number
    /** What the finger came down on, to tell its touch from another finger's. */
    target: EventTarget
    /** The finger's own touch, once the phone has named it. */
    touchId?: number
    /** Where the pointer was when the swipe (or the wait for one) began. */
    startX: number
    startY: number
    /** The row's offset when the drag began: 0, or an open tray's width. */
    base: number
    swiping: boolean
    /** The row's offset now. */
    x: number
    /** For the release flick: the last sample's offset, time and speed (px/ms). */
    lastX: number
    lastT: number
    velocity: number
    rowWidth: number
}

function FaceGridRow({
    track,
    leading,
    trailing,
    hub,
    children,
}: {
    track: Track
    leading: readonly FaceGridAction[]
    trailing: readonly FaceGridAction[]
    hub: OpenRowHub
    children: ReactNode
}) {
    const rowRef = useRef<HTMLLIElement>(null)
    const faceRef = useRef<HTMLDivElement>(null)
    const leadTrayRef = useRef<HTMLDivElement>(null)
    const trailTrayRef = useRef<HTMLDivElement>(null)
    const [open, setOpen] = useState<Side | null>(null)
    const openRef = useRef<Side | null>(null)
    const drag = useRef<Drag | null>(null)
    const swallowClick = useRef(false)
    const focusTray = useRef<Side | null>(null)
    /** Where focus was when the keyboard opened the options, to give it back. */
    const returnFocus = useRef<HTMLElement | null>(null)

    const leadWidth = trayWidth(leading.length)
    const trailWidth = trayWidth(trailing.length)
    const swipeable = leadWidth > 0 || trailWidth > 0

    const restFor = useCallback(
        (side: Side | null) =>
            side === "leading" ? leadWidth : side === "trailing" ? -trailWidth : 0,
        [leadWidth, trailWidth]
    )

    /**
     * Move the row. Written straight onto the face and the trays, as plain
     * values, so a drag never waits on React and where the row sits never
     * depends on the stylesheet catching up with it.
     */
    const paint = useCallback((x: number, armed: Side | null = null) => {
        const row = rowRef.current
        const face = faceRef.current
        if (!row || !face) return
        // At rest the face has no transform at all, so it never becomes the
        // anchor for anything a face positions against the page.
        face.style.transform = x ? `translate3d(${x}px, 0, 0)` : ""
        face.classList.toggle("ap-fg__face--aside", x !== 0)
        showTray(leadTrayRef.current, Math.max(0, x))
        showTray(trailTrayRef.current, Math.max(0, -x))
        if (armed) row.dataset.armed = armed
        else delete row.dataset.armed
    }, [])

    const close = useCallback(() => {
        openRef.current = null
        setOpen(null)
        paint(0)
    }, [paint])

    /** Rest the row open on one side, or closed. */
    const settle = useCallback(
        (side: Side | null) => {
            const row = rowRef.current
            // A side with no options never opens: a swipe whose options went
            // away mid-drag (the host turned swipe off) settles closed, so the
            // row isn't left open with nothing showing.
            if (side && row && restFor(side) !== 0) {
                openRef.current = side
                setOpen(side)
                paint(restFor(side))
                hub.claim(close, row)
            } else {
                close()
                hub.release(close)
            }
        },
        [close, hub, paint, restFor]
    )

    // An open row follows its options if the host changes them, and closes if
    // its side loses them all.
    useEffect(() => {
        const side = openRef.current
        if (!side) return
        if (restFor(side) === 0) settle(null)
        else paint(restFor(side))
    }, [restFor, paint, settle])

    useEffect(() => () => hub.release(close), [hub, close])

    // Drop the touch this row is following, as if it had been cancelled. The
    // hub keeps this one callback, which reaches the newest `finishDrag`
    // through a ref.
    const finishDragRef = useRef<(cancelled: boolean, timeStamp: number) => void>(() => {})
    const letGo = useCallback(() => finishDragRef.current(true, 0), [])
    useEffect(() => () => hub.lift(letGo), [hub, letGo])

    // Opened from the keyboard: put focus on the first option that appeared.
    useEffect(() => {
        if (!open || focusTray.current !== open) return
        focusTray.current = null
        rowRef.current
            ?.querySelector<HTMLElement>(`.ap-fg__tray--${open} .ap-fg__action`)
            ?.focus({ preventScroll: true })
    }, [open])

    const run = useCallback(
        (action: FaceGridAction) => {
            action.onAction(track)
            settle(null)
        },
        [track, settle]
    )

    const onPointerDown = (event: ReactPointerEvent<HTMLLIElement>) => {
        if (!swipeable || drag.current) return
        if (event.pointerType === "mouse" && event.button !== 0) return
        const target = event.target as Element
        if (!faceRef.current?.contains(target) || target.closest(OWN_DRAG)) return
        const base = restFor(openRef.current)
        drag.current = {
            pointerId: event.pointerId,
            target: event.target,
            startX: event.clientX,
            startY: event.clientY,
            base,
            swiping: false,
            x: base,
            lastX: base,
            lastT: event.timeStamp,
            velocity: 0,
            rowWidth: event.currentTarget.offsetWidth,
        }
        hub.press(letGo)
    }

    const onPointerMove = (event: ReactPointerEvent<HTMLLIElement>) => {
        const d = drag.current
        if (!d || d.pointerId !== event.pointerId) return
        const row = event.currentTarget
        if (!d.swiping) {
            const dx = event.clientX - d.startX
            const dy = event.clientY - d.startY
            // Up and down belongs to the list: let it scroll and stand aside.
            if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) {
                finishDrag(true, event.timeStamp)
                return
            }
            if (Math.abs(dx) < SLOP || Math.abs(dx) <= Math.abs(dy)) return
            // A closed row only moves toward a side that has options.
            if (d.base === 0 && (dx > 0 ? leadWidth === 0 : trailWidth === 0)) {
                finishDrag(true, event.timeStamp)
                return
            }
            d.swiping = true
            // Start from here, so the row doesn't jump by the distance it took
            // to tell a swipe from a scroll.
            d.startX = event.clientX
            row.setPointerCapture?.(event.pointerId)
            row.classList.add("ap-fg__row--dragging")
            hub.claim(close, row)
        }
        const max = leadWidth > 0 ? d.rowWidth : 0
        const min = trailWidth > 0 ? -d.rowWidth : 0
        const x = Math.min(max, Math.max(min, d.base + event.clientX - d.startX))
        const dt = event.timeStamp - d.lastT
        if (dt >= SPEED_WINDOW) {
            d.velocity = 0.6 * ((x - d.lastX) / dt) + 0.4 * d.velocity
            d.lastX = x
            d.lastT = event.timeStamp
        }
        d.x = x
        paint(x, armedSide(x, d.rowWidth))
    }

    /** Past this point a release runs the side's main option. */
    const armedSide = (x: number, rowWidth: number): Side | null => {
        const side: Side | null = x > 0 ? "leading" : x < 0 ? "trailing" : null
        if (!side) return null
        const tray = side === "leading" ? leadWidth : trailWidth
        return Math.abs(x) >= Math.max(tray + 56, rowWidth * 0.58) ? side : null
    }

    /**
     * End the touch this row is following: rest the row where the swipe left
     * it, or put it back if the swipe was `cancelled`. Safe to call when there
     * is no touch, so every way a touch can end may call it.
     */
    const finishDrag = (cancelled: boolean, timeStamp: number) => {
        const d = drag.current
        if (!d) return
        drag.current = null
        hub.lift(letGo)
        if (!d.swiping) return
        const row = rowRef.current
        if (row) {
            row.classList.remove("ap-fg__row--dragging")
            try {
                if (row.hasPointerCapture?.(d.pointerId)) row.releasePointerCapture(d.pointerId)
            } catch {
                // The pointer is already gone; there is nothing left to release.
            }
        }
        if (cancelled) {
            settle(openRef.current)
            return
        }
        // The press that ends a swipe is not a tap on the song.
        swallowClick.current = true
        setTimeout(() => {
            swallowClick.current = false
        }, 0)

        const armed = armedSide(d.x, d.rowWidth)
        if (armed) {
            const main = (armed === "leading" ? leading : trailing)[0]
            if (main) main.onAction(track)
            settle(null)
            return
        }
        const side: Side | null = d.x > 0 ? "leading" : d.x < 0 ? "trailing" : null
        if (!side) {
            settle(null)
            return
        }
        const tray = side === "leading" ? leadWidth : trailWidth
        // Speed toward the open position, whichever side that is.
        const speed = timeStamp - d.lastT > FLICK_REST ? 0 : d.velocity
        const outward = side === "leading" ? speed : -speed
        const opens = outward > FLICK ? true : outward < -FLICK ? false : Math.abs(d.x) > tray / 2
        settle(opens ? side : null)
    }
    finishDragRef.current = finishDrag

    const endDrag = (event: ReactPointerEvent<HTMLLIElement>, cancelled: boolean) => {
        if (drag.current?.pointerId !== event.pointerId) return
        finishDrag(cancelled, event.timeStamp)
    }

    // Some phones don't always say a finger lifted in the way the row is
    // listening for. The touch's own end always arrives, so it ends the swipe
    // too; when the usual signal came first there is nothing left to do. Only
    // the finger that began the swipe counts, so the row learns that finger's
    // touch as it lands (right after the press) and ends on that touch alone:
    // another finger lifting, on this row or anywhere else, changes nothing.
    const onTouchStart = (event: ReactTouchEvent<HTMLLIElement>) => {
        const d = drag.current
        if (!d || d.touchId !== undefined || event.target !== d.target) return
        d.touchId = event.changedTouches[0]?.identifier
    }
    const onTouchEnd = (event: ReactTouchEvent<HTMLLIElement>, cancelled: boolean) => {
        const touchId = drag.current?.touchId
        if (touchId === undefined) return
        const lifted = Array.from(event.changedTouches).some(
            (touch) => touch.identifier === touchId
        )
        if (lifted) finishDrag(cancelled, event.timeStamp)
    }

    // A tap on the face of an open row closes it; it doesn't pick the song.
    const onClickCapture = (event: ReactMouseEvent<HTMLLIElement>) => {
        const onFace = faceRef.current?.contains(event.target as Node)
        if (!onFace) return
        if (swallowClick.current) {
            swallowClick.current = false
            event.preventDefault()
            event.stopPropagation()
            return
        }
        if (openRef.current) {
            event.preventDefault()
            event.stopPropagation()
            settle(null)
        }
    }

    // The keyboard's way to the same options: from the face, the right and
    // left arrows open the start and end options; Escape closes them.
    const onKeyDown = (event: ReactKeyboardEvent<HTMLLIElement>) => {
        if (event.defaultPrevented || !swipeable) return
        const target = event.target as Element
        // A menu the face opened is drawn elsewhere; its keys are its own.
        if (!event.currentTarget.contains(target)) return
        if (event.key === "Escape") {
            if (!openRef.current) return
            event.preventDefault()
            const focusInTray = !faceRef.current?.contains(document.activeElement)
            settle(null)
            // The options are about to hide; focus goes back to where it came from.
            if (focusInTray) {
                const back =
                    returnFocus.current ??
                    faceRef.current?.querySelector<HTMLElement>(
                        "button, [href], [tabindex]:not([tabindex='-1'])"
                    )
                back?.focus({ preventScroll: true })
            }
            returnFocus.current = null
            return
        }
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return
        if (!faceRef.current?.contains(target) || target.closest(OWN_DRAG)) return
        const toward: Side = event.key === "ArrowRight" ? "leading" : "trailing"
        const current = openRef.current
        if (current && current !== toward) {
            event.preventDefault()
            settle(null)
            return
        }
        if (current || restFor(toward) === 0) return
        event.preventDefault()
        focusTray.current = toward
        returnFocus.current = target instanceof HTMLElement ? target : null
        settle(toward)
    }

    const tray = (side: Side, actions: readonly FaceGridAction[]) =>
        actions.length > 0 && (
            // Out of reach until this side is open: the stylesheet hides the
            // tray, and these keep it from the keyboard and screen readers.
            <div
                ref={side === "leading" ? leadTrayRef : trailTrayRef}
                className={`ap-fg__tray ap-fg__tray--${side}`}
                aria-hidden={open !== side}
            >
                {actions.map((action) => (
                    <button
                        key={action.id}
                        type="button"
                        className={`ap-fg__action ap-fg__action--${action.tone ?? "accent"}${
                            action.color ? " ap-fg__action--custom" : ""
                        }`}
                        style={
                            action.color
                                ? ({ "--ap-fg-action-color": action.color } as CSSProperties)
                                : undefined
                        }
                        aria-label={action.label}
                        title={action.label}
                        tabIndex={open === side ? 0 : -1}
                        onClick={() => run(action)}
                    >
                        {action.icon ?? <span className="ap-fg__action-text">{action.label}</span>}
                    </button>
                ))}
            </div>
        )

    return (
        <li
            ref={rowRef}
            className="ap-fg__row"
            data-open={open ?? undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => endDrag(event, false)}
            onPointerCancel={(event) => endDrag(event, true)}
            // The row losing the pointer ends the swipe; a control inside it
            // handing the pointer over to the row (as a swipe starts) does not.
            onLostPointerCapture={(event) => {
                if (event.target === event.currentTarget) endDrag(event, false)
            }}
            onTouchStart={onTouchStart}
            onTouchEnd={(event) => onTouchEnd(event, false)}
            onTouchCancel={(event) => onTouchEnd(event, true)}
            onClickCapture={onClickCapture}
            onKeyDown={onKeyDown}
            // A mouse drag that starts on the picture is a swipe, not a
            // drag-and-drop of the image.
            onDragStart={(event) => event.preventDefault()}
        >
            {tray("leading", leading)}
            <div ref={faceRef} className="ap-fg__face">
                {children}
            </div>
            {tray("trailing", trailing)}
        </li>
    )
}

/**
 * The grid for the player's faces: one scrolling list of songs, a row each,
 * that behaves like the song list in a music library.
 *
 * - **It scrolls on its own.** Give it a bounded height (it fills its parent)
 *   and it scrolls inside itself, up and down, with the browser's own
 *   momentum. A sideways drag never fights that: the grid only takes a
 *   gesture once it is clearly sideways.
 * - **A row slides aside for options.** Swipe a row right for the options at
 *   its start (`leadingActions`, by default Play Next and Play Later on the
 *   shared session), or left for the options at its end (`trailingActions`).
 *   A short swipe rests the row open; a swipe most of the way across runs the
 *   side's first option. One row is open at a time, and it closes when the
 *   list scrolls, when another row opens, or on a tap anywhere else.
 * - **The keyboard reaches the same options.** With focus on a row's face,
 *   the right and left arrows open the start and end options and move focus
 *   onto them; Escape closes them.
 *
 * Each row draws the compact face (`VaultRowPlayer`) unless `renderFace` draws
 * something else. The grid has no playback controls: the host places the
 * universal controller, and can leave room for it under the last row with the
 * `--ap-fg-end-space` CSS variable.
 */
export function FaceGrid({
    tracks,
    renderFace,
    leadingActions,
    trailingActions = NO_ACTIONS,
    label = "Songs",
    parts: ownParts,
    className,
    style,
    ...theme
}: FaceGridProps) {
    const parts = useFaceParts(ownParts)
    const session = useAudioSession()
    // The queue callbacks change identity as the session moves; the default
    // options read them through a ref so the rows don't rebuild with them.
    const sessionRef = useRef(session)
    sessionRef.current = session
    const hub = useMemo(createOpenRowHub, [])

    const defaultLeading = useMemo<readonly FaceGridAction[]>(
        () => [
            {
                id: "play-next",
                label: "Play Next",
                icon: <NextIcon />,
                onAction: (track) => sessionRef.current.playNext(track),
            },
            {
                id: "play-later",
                label: "Play Later",
                icon: <QueueIcon />,
                tone: "neutral",
                onAction: (track) => sessionRef.current.enqueue(track),
            },
        ],
        []
    )
    const leading = parts.swipe ? (leadingActions ?? defaultLeading) : NO_ACTIONS
    const trailing = parts.swipe ? trailingActions : NO_ACTIONS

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

    // The same song can sit in a list twice; its second row still needs its own key.
    const keys = useMemo(() => {
        const seen = new Map<string, number>()
        return tracks.map((track) => {
            const key = trackKey(track)
            const count = seen.get(key) ?? 0
            seen.set(key, count + 1)
            return count === 0 ? key : `${key}#${count}`
        })
    }, [tracks])

    // A press anywhere but the open row closes it, as does Escape from
    // anywhere (the row's own handler covers focus inside it).
    useEffect(() => {
        const onPointerDown = (event: PointerEvent) => {
            // A second finger is not a new press; the first is still down.
            if (event.isPrimary !== false) hub.newPress()
            hub.closeUnless(event.target)
        }
        document.addEventListener("pointerdown", onPointerDown, true)
        return () => document.removeEventListener("pointerdown", onPointerDown, true)
    }, [hub])

    return (
        <div
            className={`ap-fg${className ? ` ${className}` : ""}`}
            style={
                {
                    ...themeVars,
                    "--ap-fg-action-size": `${ACTION_SIZE}px`,
                    "--ap-fg-action-gap": `${ACTION_GAP}px`,
                    ...style,
                } as CSSProperties
            }
            onScroll={hub.closeAll}
        >
            <ul className="ap-fg__list" role="list" aria-label={label}>
                {tracks.map((track, index) => (
                    <FaceGridRow
                        key={keys[index]}
                        track={track}
                        leading={leading}
                        trailing={trailing}
                        hub={hub}
                    >
                        {renderFace ? (
                            renderFace(track, index)
                        ) : (
                            <VaultRowPlayer track={track} parts={ownParts} {...theme} />
                        )}
                    </FaceGridRow>
                ))}
            </ul>
        </div>
    )
}

export default FaceGrid
