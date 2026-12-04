// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { getAllVaultCategories } from "../../../../audio-player"
import { NO_LUCK_COVER } from "../../../data"
import { installBrowserStubs } from "../../../workshop/__tests__/browserStubs"
import { MainFaceWorkspace } from "../MainFaceWorkspace"

beforeEach(() => {
    installBrowserStubs()
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, "", "/")
})

function player(): HTMLElement {
    const section = document.querySelector<HTMLElement>('section[aria-label="Player"]')
    expect(section).not.toBeNull()
    return section!
}

/* The controller shows what the session plays, so the session has to play the
   same tagged songs the rows show: same category color, same picture. */
it("shows the tapped row's category and picture in the universal controller", async () => {
    window.history.replaceState(null, "", "/?art=cover")
    render(<MainFaceWorkspace />)

    // The first song is already the session's song, so this tap doesn't restart it.
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^Angel Numbers, paused/ }))
    })

    const [firstCategory] = getAllVaultCategories()[0]
    expect(player()).toHaveAttribute("data-vault-category", firstCategory)
    expect(player().querySelector(".ap-square__img")).toHaveAttribute("src", NO_LUCK_COVER)
})
