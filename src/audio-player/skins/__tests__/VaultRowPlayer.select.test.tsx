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

    it("adds the release year and notes to what a screen reader hears", () => {
        render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <VaultRowPlayer track={{ ...SECOND, releaseYear: 2026 }} notes={["Hook"]} />
            </AudioSessionProvider>
        )
        const row = screen.getByRole("button", { name: "Play Forces" })
        expect(row).toHaveAccessibleDescription("SENSEI 2026 Hook")
    })

    it("adds the category word to what a screen reader hears", () => {
        render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <VaultRowPlayer track={{ ...SECOND, releaseYear: 2026, vaultCategory: "mix" }} />
            </AudioSessionProvider>
        )
        const row = screen.getByRole("button", { name: "Play Forces" })
        expect(row).toHaveAccessibleDescription("SENSEI 2026 Mix")
    })

    it("puts the level bars before the category word while the song plays", async () => {
        const track: Track = { ...SECOND, vaultCategory: "mix" }
        vi.mocked(window.HTMLMediaElement.prototype.play).mockImplementation(function (
            this: HTMLMediaElement
        ) {
            this.dispatchEvent(new Event("play"))
            return Promise.resolve()
        })
        render(
            <AudioSessionProvider initialQueue={[FIRST, track]}>
                <VaultRowPlayer track={track} />
            </AudioSessionProvider>
        )
        expect(document.querySelector(".ap-vr__eq")).toBeNull()

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play Forces" }))
        })

        const bars = document.querySelector(".ap-vr__eq")
        const kind = document.querySelector(".ap-vr__kind")
        expect(bars).not.toBeNull()
        expect(kind).toHaveTextContent("Mix")
        // The bars come first: toward the middle of the row, the word at its end.
        expect(bars!.compareDocumentPosition(kind!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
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

    it("toggles the select box without starting the song", async () => {
        const onSelect = vi.fn()
        const onToggleSelect = vi.fn()
        const play = vi.mocked(window.HTMLMediaElement.prototype.play)
        render(
            <AudioSessionProvider initialQueue={[FIRST, SECOND]}>
                <VaultRowPlayer
                    track={SECOND}
                    onSelect={onSelect}
                    onToggleSelect={onToggleSelect}
                />
            </AudioSessionProvider>
        )
        play.mockClear()

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Select Forces" }))
        })

        expect(onToggleSelect).toHaveBeenCalledWith(SECOND)
        expect(onSelect).not.toHaveBeenCalled()
        expect(play).not.toHaveBeenCalled()
        expect(document.querySelector(".ap-vr")).not.toHaveAttribute("aria-current")
    })
})

describe("VaultRowPlayer — picture square fallbacks", () => {
    afterEach(() => cleanup())

    it("falls back to the mark when the song's artwork fails, then to the plain square", () => {
        render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <VaultRowPlayer track={{ ...SECOND, artwork: "https://example.com/missing.jpg" }} />
            </AudioSessionProvider>
        )
        const cover = document.querySelector(".ap-square__img")
        expect(cover).not.toBeNull()
        fireEvent.error(cover!)

        const mark = document.querySelector(".ap-square__mark")
        expect(document.querySelector(".ap-square__img")).toBeNull()
        expect(mark).not.toBeNull()
        fireEvent.error(mark!)

        expect(document.querySelector(".ap-vr__art img")).toBeNull()
        expect(document.querySelector(".ap-vr__art")).not.toBeNull()
    })
})

describe("VaultRowPlayer — notes", () => {
    afterEach(() => {
        cleanup()
    })

    function notesShown(): string[] {
        return Array.from(document.querySelectorAll(".ap-vr__detail")).map(
            (el) => el.textContent ?? ""
        )
    }

    it("keeps repeated notes and drops the old ones when the list changes", () => {
        const track: Track = { ...FIRST, vaultCategory: "mix", releaseYear: 2025 }
        const { rerender } = render(
            <AudioSessionProvider initialQueue={[track]}>
                <VaultRowPlayer track={track} notes={["Hook", "Hook", "Radio"]} />
            </AudioSessionProvider>
        )
        expect(notesShown()).toEqual(["2025", "Hook", "Hook", "Radio"])

        rerender(
            <AudioSessionProvider initialQueue={[track]}>
                <VaultRowPlayer track={track} notes={["Radio", "Hook"]} />
            </AudioSessionProvider>
        )
        expect(notesShown()).toEqual(["2025", "Radio", "Hook"])
    })
})
