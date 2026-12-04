// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AudioSessionProvider } from "../../session/AudioSessionContext"
import type { Track } from "../../types"
import { UniversalController } from "../UniversalController"

vi.mock("../../automix/silenceAnalysis", () => ({
    ensureSourceAnalysis: vi.fn(() => Promise.resolve(null)),
    ensureTrackAnalysis: vi.fn(() => Promise.resolve(null)),
    getTrackTrims: vi.fn(() => null),
}))

const FIRST: Track = {
    id: "one",
    title: "Angel Numbers",
    artist: "SENSEI",
    audioFile: "one.mp3",
    vaultCategory: "beat",
}
const SECOND: Track = { id: "two", title: "Forces", artist: "SENSEI", audioFile: "two.mp3" }

/* The universal controller is the one place playback lives: the compact face
   has none. It must carry play and pause, previous and next, and seeking, and
   look like the face that brought it up. */
describe("UniversalController", () => {
    beforeEach(() => {
        // The element reports what it did, as a browser would, so the session's
        // play state follows the controller's presses.
        vi.spyOn(window.HTMLMediaElement.prototype, "play").mockImplementation(function (
            this: HTMLMediaElement
        ) {
            this.dispatchEvent(new Event("play"))
            return Promise.resolve()
        })
        vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(function (
            this: HTMLMediaElement
        ) {
            this.dispatchEvent(new Event("pause"))
        })
        vi.spyOn(window.HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    function renderController(queue: Track[] = [FIRST, SECOND]) {
        return render(
            <AudioSessionProvider initialQueue={queue}>
                <UniversalController />
            </AudioSessionProvider>
        )
    }

    it("renders nothing until the session has a song", () => {
        renderController([])
        expect(screen.queryByRole("region", { name: "Player" })).toBeNull()
    })

    it("shows the current song the way the compact face does", () => {
        renderController()
        const player = screen.getByRole("region", { name: "Player" })
        expect(player).toHaveTextContent("Angel Numbers")
        expect(player).toHaveTextContent("SENSEI")
        // The same square as the row: no cover, so the SEA mark fills it.
        expect(player.querySelector(".ap-square.ap-uc__art .ap-square__mark")).not.toBeNull()
        // The song's category color carries into the controller.
        expect(player.getAttribute("style")?.toLowerCase()).toContain("--ap-vault-accent: #22d3a6")
    })

    it("shows the song's release year under the artist", () => {
        renderController([{ ...FIRST, releaseYear: 2026 }, SECOND])
        const player = screen.getByRole("region", { name: "Player" })
        expect(player.querySelector(".ap-uc__year")).toHaveTextContent("2026")
    })

    it("has no year line for a song without one", () => {
        renderController()
        expect(document.querySelector(".ap-uc__year")).toBeNull()
    })

    it("carries the song's action button, as its row does", () => {
        renderController()
        const menu = screen.getByRole("button", { name: "Actions for Angel Numbers" })
        expect(menu).toHaveClass("ap-surface-btn", "ap-uc__action")
        // It sits on the song's line, not among the playback controls.
        expect(menu.closest(".ap-uc__head")).not.toBeNull()
        expect(menu.closest(".ap-uc__transport")).toBeNull()
    })

    it("drops the action button when the host leaves the menu nothing to do", () => {
        render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <UniversalController
                    commands={{
                        "queue.insertAfterCurrent": undefined,
                        "queue.append": undefined,
                    }}
                />
            </AudioSessionProvider>
        )
        expect(document.querySelector(".ap-uc__action")).toBeNull()
    })

    it("keeps the playback controls together on their own centered line", () => {
        renderController()
        const transport = document.querySelector(".ap-uc__transport")!
        const names = Array.from(transport.querySelectorAll("button")).map((button) =>
            button.getAttribute("aria-label")
        )
        expect(names).toEqual(["Previous song", "Play Angel Numbers", "Next song"])
        // Its own line: after the song, before the position line.
        expect(transport.previousElementSibling).toHaveClass("ap-uc__head")
        expect(transport.nextElementSibling).toHaveClass("ap-uc__seek")
    })

    it("plays and pauses the current song", async () => {
        renderController()
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play Angel Numbers" }))
        })
        expect(screen.getByRole("button", { name: "Pause Angel Numbers" })).toBeInTheDocument()

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Pause Angel Numbers" }))
        })
        expect(screen.getByRole("button", { name: "Play Angel Numbers" })).toBeInTheDocument()
    })

    it("moves to the next song and back", async () => {
        renderController()
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Next song" }))
        })
        expect(screen.getByRole("region", { name: "Player" })).toHaveTextContent("Forces")

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Previous song" }))
        })
        expect(screen.getByRole("region", { name: "Player" })).toHaveTextContent("Angel Numbers")
    })

    it("can't skip when there is only one song and it has just started", () => {
        renderController([FIRST])
        expect(screen.getByRole("button", { name: "Previous song" })).toBeDisabled()
        expect(screen.getByRole("button", { name: "Next song" })).toBeDisabled()
    })

    it("carries the shared position line for seeking", () => {
        renderController()
        const seek = screen.getByRole("slider")
        expect(seek).toHaveClass("ap-progress")
        // No duration yet: seeking waits until the song has loaded.
        expect(seek).toHaveAttribute("aria-disabled", "true")
    })

    it("takes a host label", () => {
        render(
            <AudioSessionProvider initialQueue={[FIRST]}>
                <UniversalController label="Vault player" />
            </AudioSessionProvider>
        )
        expect(screen.getByRole("region", { name: "Vault player" })).toBeInTheDocument()
    })
})
