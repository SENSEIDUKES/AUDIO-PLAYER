/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import React from "react"
import { createRoot } from "react-dom/client"
import { AudioSessionProvider, useAudioSession } from "../AudioSessionContext"
import type { AudioPlayerPlugin } from "../../core/plugins/PluginInterface"
import type { SessionEngine, Track } from "../../types"

const TRACKS: Track[] = [
    { title: "One", artist: "A", audioFile: "one.mp3" },
    { title: "Two", artist: "A", audioFile: "two.mp3" },
    { title: "Three", artist: "A", audioFile: "three.mp3" },
]

/** Records the source the session says it is on, as a plugin sees it. */
function sourceProbe() {
    let read: () => string = () => ""
    const plugin: AudioPlayerPlugin = {
        name: "source-probe",
        init(context) {
            read = () => context.getSourceKey()
        },
        destroy() {},
    }
    return { plugin, sourceKey: () => read() }
}

async function withSession(
    plugin: AudioPlayerPlugin,
    run: (getSession: () => SessionEngine) => Promise<void>
) {
    let session: SessionEngine | null = null
    function Capture() {
        session = useAudioSession()
        return null
    }
    const container = document.createElement("div")
    const root = createRoot(container)
    await React.act(async () => {
        root.render(
            <AudioSessionProvider initialQueue={TRACKS} plugins={[plugin]}>
                <Capture />
            </AudioSessionProvider>
        )
    })
    try {
        await run(() => session!)
    } finally {
        root.unmount()
    }
}

describe("AudioSessionContext — removeFromQueue", () => {
    beforeEach(() => {
        vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
        vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
        vi.spyOn(window.HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    })
    afterEach(() => {
        vi.restoreAllMocks()
    })

    it("leaves the current song alone when it is the one asked to go", async () => {
        const probe = sourceProbe()
        await withSession(probe.plugin, async (get) => {
            await React.act(async () => {
                get().removeFromQueue(0)
            })
            expect(get().queue.map((t) => t.title)).toEqual(["One", "Two", "Three"])
        })
    })

    /* Taking out a song that sits before the current one moves the current
       song up a place. It is still the same song, mid-play: the session must
       not treat that as a new source, or the song would start over. */
    it("keeps the current song's source when an earlier song is removed", async () => {
        const probe = sourceProbe()
        await withSession(probe.plugin, async (get) => {
            await React.act(async () => {
                get().playTrack(2)
            })
            expect(get().currentTrack?.title).toBe("Three")
            const before = probe.sourceKey()
            expect(before).not.toBe("")

            await React.act(async () => {
                get().removeFromQueue(0)
            })
            expect(get().queue.map((t) => t.title)).toEqual(["Two", "Three"])
            expect(get().currentIndex).toBe(1)
            expect(get().currentTrack?.title).toBe("Three")
            expect(probe.sourceKey()).toBe(before)

            // A real change of song is still a new source.
            await React.act(async () => {
                get().playTrack(0)
            })
            expect(get().currentTrack?.title).toBe("Two")
            expect(probe.sourceKey()).not.toBe(before)
        })
    })
})
