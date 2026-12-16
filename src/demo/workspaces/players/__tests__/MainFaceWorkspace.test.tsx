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

/** Open a row's options from the keyboard, as a swipe would, and return its row. */
function openOptions(name: RegExp, key: "ArrowRight" | "ArrowLeft"): HTMLElement {
    const face = screen.getAllByRole("button", { name })[0]
    fireEvent.keyDown(face, { key })
    return face.closest<HTMLElement>(".ap-fg__row")!
}

function option(row: HTMLElement, name: string): HTMLElement {
    const found = Array.from(row.querySelectorAll<HTMLElement>(".ap-fg__action")).find(
        (button) => button.getAttribute("aria-label") === name
    )
    expect(found, `the row's “${name}” option`).toBeDefined()
    return found!
}

/* Tagging is out of the way until it is asked for: the boxes only show after
   the shelf option, behind a swipe to the right, turns tagging on. */
it("keeps the tagging boxes hidden until the shelf turns tagging on", async () => {
    render(<MainFaceWorkspace />)
    expect(screen.queryAllByRole("button", { name: /^Select / })).toHaveLength(0)

    const row = openOptions(/^Angel Numbers, paused/, "ArrowRight")
    await act(async () => {
        fireEvent.click(option(row, "Tag songs"))
    })

    // Every row shows its box, and the row the shelf was pressed on is ticked.
    const boxes = screen.getAllByRole("button", { name: /^Select / })
    expect(boxes.length).toBeGreaterThan(1)
    expect(boxes.filter((box) => box.getAttribute("aria-pressed") === "true")).toHaveLength(1)
    expect(row.querySelector(".ap-vr__check")).toHaveAttribute("aria-pressed", "true")

    // The shelf again puts the boxes away and lets the ticks go.
    openOptions(/^Angel Numbers, paused/, "ArrowRight")
    await act(async () => {
        fireEvent.click(option(row, "Stop tagging"))
    })
    expect(screen.queryAllByRole("button", { name: /^Select / })).toHaveLength(0)
    expect(document.querySelector(".ap-vr--selected")).toBeNull()
})

it("shares a song from the option beside the shelf", async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { share }))
    render(<MainFaceWorkspace />)

    const row = openOptions(/^Angel Numbers, paused/, "ArrowRight")
    await act(async () => {
        fireEvent.click(option(row, "Share"))
    })

    expect(share).toHaveBeenCalledTimes(1)
    expect(share.mock.calls[0][0]).toMatchObject({ title: "Angel Numbers" })
})

it("offers Add to a playlist and Delete behind a swipe to the left", async () => {
    render(<MainFaceWorkspace />)
    const rowsBefore = document.querySelectorAll(".ap-fg__row").length

    const row = openOptions(/^Play Forces/, "ArrowLeft")
    const names = Array.from(row.querySelectorAll(".ap-fg__tray--trailing .ap-fg__action")).map(
        (button) => button.getAttribute("aria-label")
    )
    // The plus is first: it sits at the edge, where a long swipe runs it.
    expect(names).toEqual(["Add to a playlist", "Delete"])

    await act(async () => {
        fireEvent.click(option(row, "Delete"))
    })
    expect(document.querySelectorAll(".ap-fg__row")).toHaveLength(rowsBefore - 1)
    expect(row).not.toBeInTheDocument()
})

/* A deleted song must not come back around: it leaves the queue as well as
   the list. The song that is playing is let play on, and leaves the queue
   once another song takes over. */
it("takes a deleted song out of what plays, the current one once it is no longer current", async () => {
    window.history.replaceState(null, "", "/?list=set")
    render(<MainFaceWorkspace />)
    // Delete the current song: its row goes, and it is still the session's song.
    const current = openOptions(/^Angel Numbers, paused/, "ArrowLeft")
    await act(async () => {
        fireEvent.click(option(current, "Delete"))
    })
    expect(current).not.toBeInTheDocument()

    // Another song takes over; going back does not reach the deleted one.
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^Play Forces/ }))
    })
    expect(player().querySelector(".ap-uc__title-text")).toHaveTextContent("Forces")
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Previous song" }))
    })
    expect(player().querySelector(".ap-uc__title-text")).toHaveTextContent("Forces")
})

/* The face is modular: the SPP card preset takes off the picture, the menu,
   the year and the swipe options, and puts a play button on every row. */
it("drops the picture, menu and year and adds play buttons with the SPP card parts", async () => {
    window.history.replaceState(null, "", "/?parts=card&list=set")
    const { container } = render(<MainFaceWorkspace />)

    expect(container.querySelector(".ap-vr__art")).toBeNull()
    expect(container.querySelector(".ap-vr__action")).toBeNull()
    expect(container.querySelector(".ap-vr__year")).toBeNull()
    expect(container.querySelectorAll(".ap-vr__play").length).toBeGreaterThan(1)

    // A row's options don't open with swipe off.
    const face = screen.getAllByRole("button", { name: /^Angel Numbers, paused/ })[0]
    fireEvent.keyDown(face, { key: "ArrowRight" })
    expect(container.querySelector(".ap-fg__action")).toBeNull()
})

it("starts a custom mix from what was showing when one part is flipped", async () => {
    window.history.replaceState(null, "", "/?parts=card&list=set")
    const { container } = render(<MainFaceWorkspace />)

    // The parts open in a sheet over the list, so the rows stay in view.
    expect(screen.queryByRole("button", { name: "Picture" })).toBeNull()
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Parts", expanded: false }))
    })
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Picture", pressed: false }))
    })
    expect(window.location.search).toContain("parts=custom")
    expect(container.querySelector(".ap-vr__art")).not.toBeNull()
    // Everything else stays as the card had it.
    expect(container.querySelector(".ap-vr__action")).toBeNull()
    expect(container.querySelector(".ap-vr__play")).not.toBeNull()
})

it("names each row with its own word in place of the Vault's", () => {
    window.history.replaceState(null, "", "/?words=own&list=set")
    const { container } = render(<MainFaceWorkspace />)
    const words = Array.from(container.querySelectorAll(".ap-vr__kind")).map(
        (word) => word.textContent
    )
    expect(words.slice(0, 3)).toEqual(["Dry", "Processed", "Live Take"])
})

it("picks a preset from the bar over the list, and Custom opens the parts", async () => {
    window.history.replaceState(null, "", "/?list=set")
    const { container } = render(<MainFaceWorkspace />)
    const presets = screen.getByRole("group", { name: "Parts preset" })
    const card = Array.from(presets.querySelectorAll("button")).find(
        (button) => button.textContent === "SPP card"
    )!
    await act(async () => {
        fireEvent.click(card)
    })
    expect(card).toHaveAttribute("aria-pressed", "true")
    expect(container.querySelector(".ap-vr__play")).not.toBeNull()

    const custom = Array.from(presets.querySelectorAll("button")).find(
        (button) => button.textContent === "Custom"
    )!
    await act(async () => {
        fireEvent.click(custom)
    })
    // Custom starts from the card's parts and opens them to change.
    expect(screen.getByRole("region", { name: "Parts shown" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Play", pressed: true })).toBeInTheDocument()

    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Done" }))
    })
    expect(screen.queryByRole("region", { name: "Parts shown" })).toBeNull()
})

it("shows Settings one section at a time", async () => {
    render(<MainFaceWorkspace />)
    expect(screen.getByRole("tab", { name: "Songs", selected: true })).toBeInTheDocument()
    expect(screen.getByLabelText("Release year")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Add category" })).toBeNull()

    await act(async () => {
        fireEvent.click(screen.getByRole("tab", { name: "Words" }))
    })
    expect(screen.getByRole("button", { name: "Add category" })).toBeInTheDocument()
    expect(screen.queryByLabelText("Release year")).toBeNull()
})
