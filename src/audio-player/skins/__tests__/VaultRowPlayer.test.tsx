import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AudioSessionProvider } from "../../session/AudioSessionContext"
import type { Track } from "../../types"
import { VaultRowPlayer } from "../VaultRowPlayer"

const TRACK: Track = {
    title: "Angel Numbers",
    artist: "SENSEI",
    audioFile: "test.mp3",
}

function render(node: React.ReactElement): string {
    return renderToStaticMarkup(
        <AudioSessionProvider initialQueue={[TRACK]}>{node}</AudioSessionProvider>
    )
}

describe("VaultRowPlayer — action surface", () => {
    it("renders the shared action menu trigger, not a legacy three-dot menu", () => {
        const html = render(<VaultRowPlayer track={TRACK} onOpenWorkspace={() => {}} />)
        // The trigger uses the surface-button shell, scoped with the row class.
        expect(html).toContain("ap-surface-btn")
        expect(html).toContain("ap-vr__action")
        // The old dots-only icon button must be gone.
        expect(html).not.toContain("ap-icon-btn ap-vr__action")
    })

    it("keeps the trigger on a host that only wires the row's queue commands", () => {
        // Play Next / Play Later are wired to the shared session by the row
        // itself, so the Queue arm survives even with no controller routing.
        const html = render(<VaultRowPlayer track={TRACK} />)
        expect(html).toContain("ap-vr__action")
    })

    it("renders no trigger at all when every leaf is dead on this host", () => {
        // Override the row's built-in queue commands with nothing, and wire no
        // controller: every leaf prunes and the trigger disappears rather than
        // rendering an empty wheel.
        const html = render(
            <VaultRowPlayer
                track={TRACK}
                commands={{
                    "queue.insertAfterCurrent": undefined,
                    "queue.append": undefined,
                }}
            />
        )
        expect(html).not.toContain("ap-vr__action")
    })
})

describe("VaultRowPlayer — compact face", () => {
    it("is one tap target with no play button of its own", () => {
        const html = render(<VaultRowPlayer track={TRACK} />)
        expect(html).toContain("ap-vr__select")
        // The only track in the queue is the current one, paused: the row says
        // so, but offers no control for it.
        expect(html).toContain('aria-label="Angel Numbers, paused"')
        expect(html).not.toContain("ap-vr__play")
        expect(html).not.toContain("ap-btn--play")
    })
})

describe("VaultRowPlayer — release year and classification color", () => {
    it("shows the release year on the row's quiet line, where the kind word was", () => {
        const html = render(
            <VaultRowPlayer track={{ ...TRACK, vaultCategory: "beat", releaseYear: 2026 }} />
        )
        expect(html).toContain("ap-vr__details")
        expect(html).toContain('class="ap-vr__detail ap-vr__year">2026</span>')
        // The quiet line holds the year alone; the kind word is not in it.
        const details = html.slice(html.indexOf("ap-vr__details"), html.indexOf("ap-vr__kind"))
        expect(details).not.toContain("Beat")
        // Still no boxed chip and no dot.
        expect(html).not.toContain("ap-vr__chip")
        expect(html).not.toContain("ap-vr__cat")
    })

    it("names the category at the end of the row, after the text and before the action button", () => {
        const html = render(
            <VaultRowPlayer track={{ ...TRACK, vaultCategory: "beat", releaseYear: 2026 }} />
        )
        const meta = html.indexOf("ap-vr__details")
        const kind = html.indexOf('class="ap-vr__kind"')
        const action = html.indexOf("ap-vr__action")
        expect(html).toContain(">Beat</span>")
        expect(kind).toBeGreaterThan(meta)
        expect(action).toBeGreaterThan(kind)
    })

    it("has no kind word for a song with no category", () => {
        const html = render(<VaultRowPlayer track={{ ...TRACK, releaseYear: 2026 }} />)
        expect(html).not.toContain("ap-vr__kind")
    })

    it("draws no year for a song without one, even when it has a category", () => {
        const html = render(<VaultRowPlayer track={{ ...TRACK, vaultCategory: "beat" }} />)
        expect(html).not.toContain("ap-vr__details")
        expect(html).not.toContain("ap-vr__year")
        expect(html).toContain("ap-vr__kind")
    })

    it("sets the classification accent CSS variable on the row", () => {
        const html = render(<VaultRowPlayer track={{ ...TRACK, vaultCategory: "beat" }} />)
        // #22D3A6 is the built-in "beat" color.
        expect(html.toLowerCase()).toContain("--ap-vault-accent:#22d3a6")
    })

    it("draws no quiet line for a track with no year and no notes", () => {
        const html = render(<VaultRowPlayer track={TRACK} />)
        expect(html).not.toContain("ap-vr__details")
    })

    it("puts the host's notes after the release year", () => {
        const html = render(
            <VaultRowPlayer
                track={{ ...TRACK, vaultCategory: "mix", releaseYear: 2024 }}
                notes={["Vault Radio", "Hook"]}
            />
        )
        const year = html.indexOf(">2024</span>")
        const radio = html.indexOf(">Vault Radio</span>")
        const hook = html.indexOf(">Hook</span>")
        expect(year).toBeGreaterThan(-1)
        expect(radio).toBeGreaterThan(year)
        expect(hook).toBeGreaterThan(radio)
    })

    it("keeps the action button beside the text, so it centers on the whole row", () => {
        const html = render(
            <VaultRowPlayer track={{ ...TRACK, releaseYear: 2026 }} notes={["Hook"]} />
        )
        // The year and notes sit inside the text's tap target; the button is
        // the text's sibling in the row's body, not stacked above a second line.
        const select = html.indexOf("ap-vr__select")
        const details = html.indexOf("ap-vr__details")
        const action = html.indexOf("ap-vr__action")
        expect(select).toBeGreaterThan(-1)
        expect(details).toBeGreaterThan(select)
        expect(action).toBeGreaterThan(details)
        expect(html).not.toContain("ap-vr__main")
    })
})

describe("VaultRowPlayer — picture square", () => {
    it("shows the SEA mark on the square when the song has no artwork", () => {
        const html = render(<VaultRowPlayer track={TRACK} />)
        expect(html).toContain("ap-vr__art")
        expect(html).toContain("ap-square__mark")
        expect(html).toContain("SEA%20LOGO.png")
        expect(html).not.toContain("ap-square__img")
    })

    it("shows the song's own artwork when it has some", () => {
        const html = render(
            <VaultRowPlayer track={{ ...TRACK, artwork: "https://example.com/cover.jpg" }} />
        )
        expect(html).toContain("ap-square--cover")
        expect(html).toContain('src="https://example.com/cover.jpg"')
        expect(html).not.toContain("ap-square__mark")
    })

    it("keeps the plain square alone when the host turns the mark off", () => {
        const html = render(<VaultRowPlayer track={TRACK} artworkMark={null} />)
        expect(html).toContain("ap-vr__art")
        expect(html).not.toContain("<img")
    })
})

describe("VaultRowPlayer — select box", () => {
    it("has no select box unless the host asks for one", () => {
        const html = render(<VaultRowPlayer track={TRACK} />)
        expect(html).not.toContain("ap-vr__check")
    })

    it("shows the select box and its state when the host keeps a selection", () => {
        const off = render(<VaultRowPlayer track={TRACK} onToggleSelect={() => {}} />)
        expect(off).toContain('aria-label="Select Angel Numbers"')
        expect(off).toContain('aria-pressed="false"')
        expect(off).not.toContain("ap-vr--selected")

        const on = render(<VaultRowPlayer track={TRACK} onToggleSelect={() => {}} selected />)
        expect(on).toContain('aria-pressed="true"')
        expect(on).toContain("ap-vr--selected")
    })
})

describe("VaultRowPlayer — layout and metadata structure", () => {
    it("renders title text inside a truncating wrapper span with explicit badge support", () => {
        const html = render(
            <VaultRowPlayer
                track={{ ...TRACK, title: "Forces", versionLabel: "VIP Mix", explicit: true }}
                number={2}
            />
        )
        expect(html).toContain("ap-vr__title-text")
        expect(html).toContain("Forces (VIP Mix)")
        expect(html).toContain("ap-explicit-badge")
        expect(html).toContain("ap-vr__num")
        expect(html).toContain("2")
    })

    it("applies custom className and style props while preserving theme variables", () => {
        const html = render(
            <VaultRowPlayer
                track={TRACK}
                className="custom-vault-row"
                style={{ opacity: 0.9 }}
                accentColor="#ff0055"
            />
        )
        expect(html).toContain("custom-vault-row")
        expect(html).toContain("opacity:0.9")
        expect(html.toLowerCase()).toContain("--ap-accent:#ff0055")
    })
})
