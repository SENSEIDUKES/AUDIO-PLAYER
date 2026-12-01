/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import React from "react"
import { createRoot, type Root } from "react-dom/client"
import type { AudioPlayerPlugin, PluginPlayerContext } from "../../core/plugins/PluginInterface"
import type { AudioBackendKind } from "../../core/audio/AudioBackend"
import type { SessionEngine, Track } from "../../types"
import { sharedAudioBufferCache } from "../../core/audio/audioCaches"
import { AudioSessionProvider, useAudioSession } from "../AudioSessionContext"

const TRACKS: Track[] = [
    { id: "queue-a", title: "A", artist: "Artist", audioFile: "https://cdn.test/a.mp3" },
    {
        id: "queue-b",
        title: "B",
        artist: "Artist",
        sources: [{ url: "https://cdn.test/b.ogg" }, { url: "https://cdn.test/b.mp3" }],
    },
]

function fakeBuffer(): AudioBuffer {
    return { length: 10, numberOfChannels: 1, duration: 1 } as AudioBuffer
}

let root: Root | null = null

async function mount(audioBackend: AudioBackendKind, plugins: AudioPlayerPlugin[] = []) {
    let session: SessionEngine | null = null
    function Probe() {
        session = useAudioSession()
        return null
    }
    const container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    await React.act(async () => {
        root!.render(
            <AudioSessionProvider
                initialQueue={TRACKS}
                audioBackend={audioBackend}
                plugins={plugins}
            >
                <Probe />
            </AudioSessionProvider>
        )
    })
    return { container, session: () => session! }
}

describe("AudioSessionProvider engine element and decoded cache", () => {
    beforeEach(() => {
        vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
        vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
        vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
        sharedAudioBufferCache.clear()
    })

    afterEach(async () => {
        await React.act(async () => root?.unmount())
        root = null
        document.body.innerHTML = ""
        sharedAudioBufferCache.clear()
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it("keeps an idle <audio> mounted under Web Audio so runtime fallback has a target", async () => {
        vi.stubGlobal(
            "AudioContext",
            vi.fn(function () {
                return {}
            })
        )
        let pluginContext: PluginPlayerContext | null = null
        const plugin: AudioPlayerPlugin = {
            name: "probe",
            init: (context) => {
                pluginContext = context
            },
            destroy: () => {},
        }
        const { container, session } = await mount("webaudio", [plugin])

        expect(session().getBackendInfo().active).toBe("webaudio")
        const audio = container.querySelector("audio")
        expect(audio).not.toBeNull()
        // React never fetches for Web Audio; the backend decodes on its own.
        expect(audio!.getAttribute("src")).toBeNull()
        // Plugins only see an element while it is the one playing.
        expect(pluginContext!.getAudioElement()).toBeNull()
    })

    it("still lets React own src on the plain HTML5 backend", async () => {
        const { container } = await mount("html5")
        expect(container.querySelector("audio")!.getAttribute("src")).toBe("https://cdn.test/a.mp3")
    })

    it("prunes decoded audio by URL, keeping every source of every queued track", async () => {
        const { session } = await mount("html5")
        const kept = ["https://cdn.test/a.mp3", "https://cdn.test/b.ogg", "https://cdn.test/b.mp3"]
        for (const url of [...kept, "https://cdn.test/old.mp3"]) {
            sharedAudioBufferCache.set(url, fakeBuffer())
        }

        await React.act(async () => session().pruneAudioCache())

        expect(sharedAudioBufferCache.getStats().lruOrder.sort()).toEqual([...kept].sort())
    })
})
