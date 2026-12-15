// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AudioSessionProvider, useAudioSession } from "../../session/AudioSessionContext"
import type { Track } from "../../types"
import { FaceGrid } from "../FaceGrid"
import { UniversalController } from "../UniversalController"
import { VaultRowPlayer } from "../VaultRowPlayer"
import {
    CARD_FACE_PARTS,
    FACE_PART_NAMES,
    FacePartsProvider,
    VAULT_FACE_PARTS,
    resolveFaceParts,
} from "../faceParts"
import { resolveTrackWord } from "../vaultCategories"

vi.mock("../../automix/silenceAnalysis", () => ({
    ensureSourceAnalysis: vi.fn(() => Promise.resolve(null)),
    ensureTrackAnalysis: vi.fn(() => Promise.resolve(null)),
    getTrackTrims: vi.fn(() => null),
}))

const DRY: Track = {
    id: "dry",
    title: "Dry",
    artist: "Raven",
    audioFile: "dry.mp3",
    releaseYear: 2026,
    vaultCategory: "demo",
}
const PROCESSED: Track = {
    id: "processed",
    title: "Processed",
    artist: "Raven",
    audioFile: "processed.mp3",
    releaseYear: 2026,
    badge: { text: "After", color: "#a855f7" },
}

/** Which song the shared session has on, and whether it plays. */
function NowProbe() {
    const s = useAudioSession()
    return (
        <output data-testid="now">
            {s.currentTrack?.title ?? ""}:{s.isPlaying ? "playing" : "paused"}
        </output>
    )
}

describe("face parts — presets", () => {
    it("the Vault keeps every part but the row play button", () => {
        for (const name of FACE_PART_NAMES) {
            expect(VAULT_FACE_PARTS[name]).toBe(name !== "play")
        }
    })

    it("a card drops the picture, menu, year, notes and swipe, and adds the play button", () => {
        expect(CARD_FACE_PARTS).toMatchObject({
            art: false,
            menu: false,
            year: false,
            notes: false,
            swipe: false,
            play: true,
            word: true,
        })
    })

    it("changes single parts over a preset, and ignores anything that isn't a switch", () => {
        const parts = resolveFaceParts(CARD_FACE_PARTS, {
            year: true,
            art: undefined,
            menu: "yes" as unknown as boolean,
        })
        expect(parts.year).toBe(true)
        expect(parts.art).toBe(false)
        expect(parts.menu).toBe(false)
        expect(resolveFaceParts(VAULT_FACE_PARTS)).toBe(VAULT_FACE_PARTS)
    })
})

describe("face parts — the word", () => {
    it("a song's own badge wins over its Vault category", () => {
        expect(resolveTrackWord({ badge: { text: "Dry" }, vaultCategory: "demo" })).toEqual({
            label: "Dry",
            color: undefined,
        })
    })

    it("falls back to the Vault category, and to nothing for a blank badge alone", () => {
        expect(resolveTrackWord({ vaultCategory: "demo" })?.label).toBe("Demo")
        expect(resolveTrackWord({ badge: { text: "  " }, vaultCategory: "mix" })?.label).toBe("Mix")
        expect(resolveTrackWord({ badge: { text: " " } })).toBeNull()
        expect(resolveTrackWord(undefined)).toBeNull()
    })

    it("falls back when host data sends a badge that isn't a word", () => {
        const odd = [{}, { text: 5 }, { text: "Dry", color: 7 }] as unknown as Track["badge"][]
        expect(resolveTrackWord({ badge: odd[0], vaultCategory: "mix" })?.label).toBe("Mix")
        expect(resolveTrackWord({ badge: odd[1], vaultCategory: "mix" })?.label).toBe("Mix")
        expect(resolveTrackWord({ badge: odd[2] })).toEqual({ label: "Dry", color: undefined })
    })
})

describe("face parts — on the row, the controller and the grid", () => {
    beforeEach(() => {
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

    it("draws the Vault's row by default: square, year, word and menu, no play button", () => {
        const { container } = render(
            <AudioSessionProvider initialQueue={[DRY]}>
                <VaultRowPlayer track={DRY} />
            </AudioSessionProvider>
        )
        expect(container.querySelector(".ap-vr__art")).not.toBeNull()
        expect(container.querySelector(".ap-vr__year")).toHaveTextContent("2026")
        expect(container.querySelector(".ap-vr__kind")).toHaveTextContent("Demo")
        expect(container.querySelector(".ap-vr__action")).not.toBeNull()
        expect(container.querySelector(".ap-vr__play")).toBeNull()
    })

    it("takes off each part the host switches off", () => {
        const { container } = render(
            <AudioSessionProvider initialQueue={[DRY]}>
                <VaultRowPlayer
                    track={DRY}
                    notes={["routed"]}
                    parts={{
                        art: false,
                        menu: false,
                        year: false,
                        notes: false,
                        word: false,
                        artist: false,
                    }}
                />
            </AudioSessionProvider>
        )
        expect(container.querySelector(".ap-vr__art")).toBeNull()
        expect(container.querySelector(".ap-vr__action")).toBeNull()
        expect(container.querySelector(".ap-vr__details")).toBeNull()
        expect(container.querySelector(".ap-vr__kind")).toBeNull()
        expect(container.querySelector(".ap-vr__artist")).toBeNull()
        expect(screen.getByText("Dry")).toBeInTheDocument()
        expect(container.querySelector(".ap-vr")).toHaveClass("ap-vr--bare")
    })

    it("shows the song's own word in its own color", () => {
        const { container } = render(
            <AudioSessionProvider initialQueue={[PROCESSED]}>
                <VaultRowPlayer track={PROCESSED} />
            </AudioSessionProvider>
        )
        expect(container.querySelector(".ap-vr__kind")).toHaveTextContent("After")
        expect(
            container
                .querySelector<HTMLElement>(".ap-vr")!
                .style.getPropertyValue("--ap-vault-accent")
        ).toBe("#a855f7")
    })

    it("plays, pauses and switches songs from the row's play button", async () => {
        render(
            <AudioSessionProvider initialQueue={[DRY, PROCESSED]}>
                <FacePartsProvider parts={CARD_FACE_PARTS}>
                    <VaultRowPlayer track={DRY} />
                    <VaultRowPlayer track={PROCESSED} />
                </FacePartsProvider>
                <NowProbe />
            </AudioSessionProvider>
        )
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play Dry" }))
        })
        expect(screen.getByTestId("now")).toHaveTextContent("Dry:playing")

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Pause Dry" }))
        })
        expect(screen.getByTestId("now")).toHaveTextContent("Dry:paused")

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play Processed" }))
        })
        expect(screen.getByTestId("now")).toHaveTextContent("Processed:playing")
    })

    it("still tells the host when the row is tapped, so the controller can show too", async () => {
        const onSelect = vi.fn()
        render(
            <AudioSessionProvider initialQueue={[DRY, PROCESSED]}>
                <VaultRowPlayer track={PROCESSED} parts={CARD_FACE_PARTS} onSelect={onSelect} />
            </AudioSessionProvider>
        )
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: /^Play Processed$/ }))
        })
        expect(onSelect).not.toHaveBeenCalled()
        await act(async () => {
            fireEvent.click(document.querySelector<HTMLElement>(".ap-vr__select")!)
        })
        expect(onSelect).toHaveBeenCalledWith(PROCESSED)
    })

    it("a row's own parts win over the provider's", () => {
        const { container } = render(
            <AudioSessionProvider initialQueue={[DRY]}>
                <FacePartsProvider parts={CARD_FACE_PARTS}>
                    <VaultRowPlayer track={DRY} parts={{ art: true }} />
                </FacePartsProvider>
            </AudioSessionProvider>
        )
        expect(container.querySelector(".ap-vr__art")).not.toBeNull()
        expect(container.querySelector(".ap-vr__action")).toBeNull()
    })

    it("the controller follows the same parts as the rows", () => {
        const { container } = render(
            <AudioSessionProvider initialQueue={[PROCESSED]}>
                <FacePartsProvider parts={CARD_FACE_PARTS}>
                    <UniversalController />
                </FacePartsProvider>
            </AudioSessionProvider>
        )
        expect(container.querySelector(".ap-uc__art")).toBeNull()
        expect(container.querySelector(".ap-uc__action")).toBeNull()
        expect(container.querySelector(".ap-uc__year")).toBeNull()
        expect(
            container
                .querySelector<HTMLElement>(".ap-uc")!
                .style.getPropertyValue("--ap-vault-accent")
        ).toBe("#a855f7")
        expect(screen.getByRole("button", { name: "Next song" })).toBeInTheDocument()
    })

    it("the grid's rows don't slide aside with swipe off, and its default face follows the parts", () => {
        const { container } = render(
            <AudioSessionProvider initialQueue={[DRY, PROCESSED]}>
                <FaceGrid tracks={[DRY, PROCESSED]} parts={CARD_FACE_PARTS} />
            </AudioSessionProvider>
        )
        expect(container.querySelector(".ap-fg__action")).toBeNull()
        expect(container.querySelector(".ap-vr__art")).toBeNull()
        expect(container.querySelectorAll(".ap-vr__play")).toHaveLength(2)
    })
})
