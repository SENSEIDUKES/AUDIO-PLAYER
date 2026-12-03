// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AudioSessionProvider } from "../../session/AudioSessionContext"
import type { Track } from "../../types"
import { VaultRowPlayer } from "../VaultRowPlayer"

vi.mock("../../automix/silenceAnalysis", () => ({
    ensureSourceAnalysis: vi.fn(() => Promise.resolve(null)),
    ensureTrackAnalysis: vi.fn(() => Promise.resolve(null)),
    getTrackTrims: vi.fn(() => null),
}))

const FIRST: Track = { id: "one", title: "Angel Numbers", artist: "SENSEI", audioFile: "one.mp3" }
const SECOND: Track = { id: "two", title: "Forces", artist: "SENSEI", audioFile: "two.mp3" }

/* The compact face has no playback controls: a tap picks the song and hands
   off to the host's universal controller. It must never pause or skip. */
describe("VaultRowPlayer — no playback controls", () => {
    let pause: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
        vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
        pause = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
        vi.spyOn(window.HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    function renderRows(onSelect: (track: Track) => void) {
        return render(
            <AudioSessionProvider initialQueue={[FIRST, SECOND]}>
                <VaultRowPlayer track={FIRST} onSelect={onSelect} />
                <VaultRowPlayer track={SECOND} onSelect={onSelect} />
            </AudioSessionProvider>
        )
    }

    it("renders no play, pause or skip button on the row", () => {
        renderRows(() => {})
        expect(screen.queryByRole("button", { name: /^Pause/ })).not.toBeInTheDocument()
        expect(screen.queryByRole("button", { name: /next|previous|skip/i })).toBeNull()
        expect(document.querySelector(".ap-vr__play")).toBeNull()
    })

    it("picks the song on a tap and tells the host", async () => {
        const onSelect = vi.fn()
        renderRows(onSelect)

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play Forces" }))
        })

        expect(onSelect).toHaveBeenCalledWith(SECOND)
        expect(screen.getByRole("button", { name: /^Forces, / }).closest(".ap-vr")).toHaveAttribute(
            "aria-current",
            "true"
        )
    })

    it("keeps the artist line and the explicit mark in what a screen reader hears", () => {
        render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <VaultRowPlayer track={{ ...SECOND, explicit: true }} />
            </AudioSessionProvider>
        )
        const row = screen.getByRole("button", { name: "Play Forces, explicit" })
        expect(row).toHaveAccessibleDescription("SENSEI")
    })

    it("never pauses when the current song's row is tapped again", async () => {
        const onSelect = vi.fn()
        renderRows(onSelect)

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play Forces" }))
        })
        pause.mockClear()
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: /^Forces, / }))
        })

        expect(onSelect).toHaveBeenCalledTimes(2)
        expect(pause).not.toHaveBeenCalled()
        expect(screen.getByRole("button", { name: /^Forces, / }).closest(".ap-vr")).toHaveAttribute(
            "aria-current",
            "true"
        )
    })
})
