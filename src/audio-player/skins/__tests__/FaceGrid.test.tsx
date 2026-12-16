// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AudioSessionProvider, useAudioSession } from "../../session/AudioSessionContext"
import type { Track } from "../../types"
import { FaceGrid } from "../FaceGrid"
import type { FaceGridAction, FaceGridProps } from "../FaceGrid"
import { VaultRowPlayer } from "../VaultRowPlayer"

vi.mock("../../automix/silenceAnalysis", () => ({
    ensureSourceAnalysis: vi.fn(() => Promise.resolve(null)),
    ensureTrackAnalysis: vi.fn(() => Promise.resolve(null)),
    getTrackTrims: vi.fn(() => null),
}))

const FIRST: Track = { id: "one", title: "Angel Numbers", artist: "SENSEI", audioFile: "one.mp3" }
const SECOND: Track = { id: "two", title: "Forces", artist: "SENSEI", audioFile: "two.mp3" }
const THIRD: Track = { id: "three", title: "Tell Me", artist: "SENSEI", audioFile: "three.mp3" }
const TRACKS = [FIRST, SECOND, THIRD]

/** What the shared session's queue holds, by title. */
function QueueProbe() {
    const s = useAudioSession()
    return <output data-testid="queue">{s.queue.map((track) => track.title).join(",")}</output>
}

function rowOf(title: string): HTMLElement {
    const row = screen.getByText(title).closest<HTMLElement>(".ap-fg__row")
    if (!row) throw new Error(`no row for ${title}`)
    return row
}

function faceOf(title: string): HTMLElement {
    return rowOf(title).querySelector<HTMLElement>(".ap-vr__select")!
}

/** How far a row's face sits from its resting place, in px. */
function offsetOf(row: HTMLElement): number {
    const moved = /translate3d\((-?[\d.]+)px/.exec(
        row.querySelector<HTMLElement>(".ap-fg__face")!.style.transform
    )
    return moved ? Number(moved[1]) : 0
}

/** Whether a row looks slid aside or mid-swipe: what a stuck row would show. */
function looksMoved(row: HTMLElement): boolean {
    return (
        offsetOf(row) !== 0 ||
        row.classList.contains("ap-fg__row--dragging") ||
        row.querySelector(".ap-fg__face--aside, .ap-fg__tray--shown") !== null
    )
}

/** Drag a row's face sideways (and optionally up or down), one step at a time. */
function drag(title: string, dx: number, dy = 0, { release = true } = {}) {
    const face = faceOf(title)
    const steps = 8
    fireEvent.pointerDown(face, { pointerId: 1, pointerType: "touch", clientX: 200, clientY: 100 })
    for (let i = 1; i <= steps; i++) {
        fireEvent.pointerMove(face, {
            pointerId: 1,
            pointerType: "touch",
            clientX: 200 + (dx * i) / steps,
            clientY: 100 + (dy * i) / steps,
        })
    }
    if (release) {
        fireEvent.pointerUp(face, {
            pointerId: 1,
            pointerType: "touch",
            clientX: 200 + dx,
            clientY: 100 + dy,
        })
    }
}

describe("FaceGrid", () => {
    let width: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
        vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
        vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
        vi.spyOn(window.HTMLMediaElement.prototype, "load").mockImplementation(() => {})
        // jsdom lays nothing out; a row is as wide as a phone's.
        width = vi.spyOn(window.HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360)
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    function renderGrid(props: Partial<FaceGridProps> = {}) {
        return render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <FaceGrid tracks={TRACKS} {...props} />
                <QueueProbe />
            </AudioSessionProvider>
        )
    }

    it("leaves a row closed and usable when swipe is turned off in the middle of a swipe", async () => {
        const { rerender } = renderGrid()
        drag("Forces", 30, 0, { release: false })
        rerender(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <FaceGrid tracks={TRACKS} parts={{ swipe: false }} />
                <QueueProbe />
            </AudioSessionProvider>
        )
        const face = faceOf("Forces")
        fireEvent.pointerUp(face, {
            pointerId: 1,
            pointerType: "touch",
            clientX: 230,
            clientY: 100,
            timeStamp: performance.now() + 1000,
        })
        const row = rowOf("Forces")
        expect(looksMoved(row)).toBe(false)
        expect(row.querySelector(".ap-fg__action")).toBeNull()

        // The next tap (a moment later, as a finger would) picks the song,
        // rather than closing an invisible open row.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await act(async () => {
            fireEvent.click(face)
        })
        expect(
            screen.getByRole("button", { name: /^Forces, (playing|paused)$/ })
        ).toBeInTheDocument()
    })

    it("lists one compact face per song under the list's name", () => {
        renderGrid({ label: "Vault songs" })
        const list = screen.getByRole("list", { name: "Vault songs" })
        expect(list.querySelectorAll(".ap-fg__row")).toHaveLength(3)
        expect(list.querySelectorAll(".ap-vr")).toHaveLength(3)
    })

    it("gives the same song two rows when it is in the list twice", () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {})
        renderGrid({ tracks: [FIRST, SECOND, FIRST] })
        expect(document.querySelectorAll(".ap-fg__row")).toHaveLength(3)
        expect(errors).not.toHaveBeenCalled()
    })

    it("draws the host's face when it brings one", () => {
        renderGrid({
            renderFace: (track, index) => (
                <VaultRowPlayer track={track} number={index + 1} notes={["Host face"]} />
            ),
        })
        expect(screen.getAllByText("Host face")).toHaveLength(3)
    })

    it("keeps a row's options out of reach until the row is swiped", () => {
        renderGrid()
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        // Not in the accessibility tree, and not a tab stop.
        expect(screen.queryByRole("button", { name: "Play Next" })).toBeNull()
        const hidden = rowOf("Forces").querySelector(".ap-fg__tray--leading .ap-fg__action")
        expect(hidden).toHaveAttribute("tabindex", "-1")
        expect(rowOf("Forces").querySelector(".ap-fg__tray--trailing")).toBeNull()

        act(() => drag("Forces", 80))
        expect(screen.getByRole("button", { name: "Play Next" })).toHaveAttribute("tabindex", "0")
    })

    it("rests a row open on a short swipe right, showing Play Next and Play Later", () => {
        renderGrid()
        act(() => drag("Forces", 80))

        const row = rowOf("Forces")
        expect(row).toHaveAttribute("data-open", "leading")
        // Two options, each 56px wide with a 6px gap.
        expect(offsetOf(row)).toBe(124)
        const options = Array.from(row.querySelectorAll(".ap-fg__action")).map((el) =>
            el.getAttribute("aria-label")
        )
        expect(options).toEqual(["Play Next", "Play Later"])
    })

    it("closes again on a swipe that stops short", () => {
        renderGrid()
        act(() => drag("Forces", 30))
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(offsetOf(rowOf("Forces"))).toBe(0)
    })

    it("leaves an up-and-down drag to the list's scrolling", () => {
        renderGrid()
        act(() => drag("Forces", 30, 160))
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(rowOf("Forces").classList.contains("ap-fg__row--dragging")).toBe(false)
    })

    it("does not move toward a side with no options", () => {
        renderGrid()
        act(() => drag("Forces", -120))
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(offsetOf(rowOf("Forces"))).toBe(0)
    })

    it("adds the song to the end of the queue from Play Later", () => {
        renderGrid()
        act(() => drag("Tell Me", 80))
        act(() => {
            fireEvent.click(screen.getByRole("button", { name: "Play Later" }))
        })
        expect(screen.getByTestId("queue")).toHaveTextContent("Angel Numbers,Tell Me")
        expect(rowOf("Tell Me")).not.toHaveAttribute("data-open")
    })

    it("runs the side's first option on a swipe most of the way across", () => {
        renderGrid()
        act(() => drag("Forces", 260, 0, { release: false }))
        expect(rowOf("Forces")).toHaveAttribute("data-armed", "leading")
        act(() => {
            fireEvent.pointerUp(faceOf("Forces"), { pointerId: 1, pointerType: "touch" })
        })
        // Play Next: right after the current song.
        expect(screen.getByTestId("queue")).toHaveTextContent("Angel Numbers,Forces")
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(rowOf("Forces")).not.toHaveAttribute("data-armed")
    })

    it("shows the host's options on a swipe left, the first one at the edge", () => {
        const archive = vi.fn()
        const share = vi.fn()
        const trailingActions: FaceGridAction[] = [
            { id: "archive", label: "Archive", tone: "danger", onAction: archive },
            { id: "share", label: "Share", color: "#0a84ff", onAction: share },
        ]
        renderGrid({ trailingActions })
        act(() => drag("Forces", -80))

        const row = rowOf("Forces")
        expect(row).toHaveAttribute("data-open", "trailing")
        expect(offsetOf(row)).toBe(-124)
        // No icon, so each option shows its name.
        expect(screen.getByRole("button", { name: "Archive" })).toHaveTextContent("Archive")
        act(() => {
            fireEvent.click(screen.getByRole("button", { name: "Share" }))
        })
        expect(share).toHaveBeenCalledWith(SECOND)
        expect(archive).not.toHaveBeenCalled()
        expect(row).not.toHaveAttribute("data-open")
    })

    it("has no swipe at all when the host turns both sides off", () => {
        renderGrid({ leadingActions: [] })
        act(() => drag("Forces", 120))
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(document.querySelector(".ap-fg__tray")).toBeNull()
    })

    it("does not take the press that ends a swipe for a tap on the song", () => {
        const onSelect = vi.fn()
        renderGrid({
            renderFace: (track) => <VaultRowPlayer track={track} onSelect={onSelect} />,
        })
        act(() => drag("Forces", 30))
        act(() => {
            fireEvent.click(faceOf("Forces"))
        })
        expect(onSelect).not.toHaveBeenCalled()
    })

    it("keeps one row open at a time", () => {
        renderGrid()
        act(() => drag("Forces", 80))
        act(() => drag("Tell Me", 80))
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(rowOf("Tell Me")).toHaveAttribute("data-open", "leading")
    })

    it("closes an open row on a tap, without picking its song", async () => {
        const onSelect = vi.fn()
        renderGrid({
            renderFace: (track) => <VaultRowPlayer track={track} onSelect={onSelect} />,
        })
        act(() => drag("Forces", 80))
        // The press that ended the swipe is over before the next tap begins.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        act(() => {
            fireEvent.click(faceOf("Forces"))
        })
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(onSelect).not.toHaveBeenCalled()

        // Closed again, a tap picks the song as usual.
        act(() => {
            fireEvent.click(faceOf("Forces"))
        })
        expect(onSelect).toHaveBeenCalledWith(SECOND)
    })

    it("closes the open row when the list scrolls or something else is pressed", () => {
        renderGrid()
        act(() => drag("Forces", 80))
        act(() => {
            fireEvent.scroll(document.querySelector(".ap-fg")!)
        })
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")

        act(() => drag("Forces", 80))
        act(() => {
            fireEvent.pointerDown(document.body)
        })
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
    })

    it("opens the options from the keyboard and gives focus back on Escape", () => {
        const trailingActions: FaceGridAction[] = [
            { id: "archive", label: "Archive", onAction: () => {} },
        ]
        renderGrid({ trailingActions })
        const face = faceOf("Forces")
        face.focus()

        act(() => {
            fireEvent.keyDown(face, { key: "ArrowRight" })
        })
        expect(rowOf("Forces")).toHaveAttribute("data-open", "leading")
        expect(screen.getByRole("button", { name: "Play Next" })).toHaveFocus()

        act(() => {
            fireEvent.keyDown(document.activeElement!, { key: "Escape" })
        })
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(face).toHaveFocus()

        act(() => {
            fireEvent.keyDown(face, { key: "ArrowLeft" })
        })
        expect(rowOf("Forces")).toHaveAttribute("data-open", "trailing")
        expect(screen.getByRole("button", { name: "Archive" })).toHaveFocus()
    })

    /* A phone doesn't always report that a finger lifted in the way the row
       listens for. A row must never be left looking slid aside, or deaf to the
       next swipe, because of it. */
    it("finishes a swipe on the touch's own end when the lift is never reported", () => {
        renderGrid()
        const face = faceOf("Forces")
        act(() => {
            fireEvent.pointerDown(face, {
                pointerId: 1,
                pointerType: "touch",
                clientX: 200,
                clientY: 100,
            })
            // The phone names the finger's touch right after the press.
            fireEvent.touchStart(face, { changedTouches: [{ identifier: 5, target: face }] })
            for (let i = 1; i <= 8; i++) {
                fireEvent.pointerMove(face, {
                    pointerId: 1,
                    pointerType: "touch",
                    clientX: 200 + 10 * i,
                    clientY: 100,
                })
            }
        })
        expect(rowOf("Forces").classList.contains("ap-fg__row--dragging")).toBe(true)

        // A second finger landing on, then lifting from, the same face is not
        // the swipe's finger.
        act(() => {
            fireEvent.touchStart(face, { changedTouches: [{ identifier: 9, target: face }] })
            fireEvent.touchEnd(face, { changedTouches: [{ identifier: 9, target: face }] })
        })
        expect(rowOf("Forces").classList.contains("ap-fg__row--dragging")).toBe(true)

        // The swipe's own finger lifts, while another still rests on the screen.
        act(() => {
            fireEvent.touchEnd(face, {
                touches: [{ identifier: 7, target: document.body }],
                changedTouches: [{ identifier: 5, target: face }],
            })
        })
        const row = rowOf("Forces")
        expect(row).toHaveAttribute("data-open", "leading")
        expect(offsetOf(row)).toBe(124)
        expect(row.classList.contains("ap-fg__row--dragging")).toBe(false)
    })

    it("lets go of every unfinished swipe when a second finger pressed another row", () => {
        renderGrid()
        act(() => drag("Forces", 80, 0, { release: false }))
        // A second finger rests on another row: not a new press.
        act(() => {
            fireEvent.pointerDown(faceOf("Tell Me"), {
                pointerId: 2,
                pointerType: "touch",
                isPrimary: false,
                clientX: 200,
                clientY: 160,
            })
        })
        expect(rowOf("Forces").classList.contains("ap-fg__row--dragging")).toBe(true)

        // Neither end is reported. The next press lets go of both rows.
        act(() => {
            fireEvent.pointerDown(document.body, {
                pointerId: 3,
                pointerType: "touch",
                isPrimary: true,
            })
        })
        expect(looksMoved(rowOf("Forces"))).toBe(false)
        act(() => drag("Forces", 80))
        expect(rowOf("Forces")).toHaveAttribute("data-open", "leading")
        act(() => drag("Tell Me", 80))
        expect(rowOf("Tell Me")).toHaveAttribute("data-open", "leading")
    })

    it("lets go of a swipe that never ended once another press begins", () => {
        renderGrid()
        act(() => drag("Forces", 80, 0, { release: false }))

        // A new press somewhere else: the old one is over, heard or not.
        act(() => {
            fireEvent.pointerDown(document.body, {
                pointerId: 2,
                pointerType: "touch",
                isPrimary: true,
            })
        })
        expect(rowOf("Forces")).not.toHaveAttribute("data-open")
        expect(looksMoved(rowOf("Forces"))).toBe(false)

        // And the row still slides.
        act(() => {
            fireEvent.pointerDown(faceOf("Forces"), {
                pointerId: 3,
                pointerType: "touch",
                clientX: 200,
                clientY: 100,
            })
            for (let i = 1; i <= 8; i++) {
                fireEvent.pointerMove(faceOf("Forces"), {
                    pointerId: 3,
                    pointerType: "touch",
                    clientX: 200 + 10 * i,
                    clientY: 100,
                })
            }
            fireEvent.pointerUp(faceOf("Forces"), {
                pointerId: 3,
                pointerType: "touch",
                clientX: 280,
                clientY: 100,
            })
        })
        expect(rowOf("Forces")).toHaveAttribute("data-open", "leading")
    })

    it("leaves no trace on a row once it closes", () => {
        renderGrid()
        act(() => drag("Forces", 80))
        expect(looksMoved(rowOf("Forces"))).toBe(true)

        // Opening another row closes it.
        act(() => drag("Tell Me", 80))
        expect(looksMoved(rowOf("Forces"))).toBe(false)
        expect(rowOf("Tell Me")).toHaveAttribute("data-open", "leading")

        // And it opens again afterwards.
        act(() => drag("Forces", 80))
        expect(rowOf("Forces")).toHaveAttribute("data-open", "leading")
        expect(looksMoved(rowOf("Tell Me"))).toBe(false)
    })

    it("measures the row it is dragging", () => {
        renderGrid()
        act(() => drag("Forces", 80))
        expect(width).toHaveBeenCalled()
    })
})
