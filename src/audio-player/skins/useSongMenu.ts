import { useMemo } from "react"
import type { Track } from "../types"
import { useAudioSession } from "../session/AudioSessionContext"
import { faceSupportsSEICanvas } from "../surfaces/faceCapabilities"
import type { ArcAction, ArcCommandHost } from "../surfaces/ArcActionButton"
import { resolvePlayerMenu } from "../menu/menuProfile"
import type { PlayerMenuProfile } from "../menu/menuProfile"
import type { ArcMenuEntitlements } from "../menu/canonicalActions"

/** What a host can say about a song's action menu, on the compact face and the controller alike. */
export interface SongMenuOptions {
    /** A complete host-provided menu. When set, the wheel is exactly this tree. */
    actions?: ArcAction[]
    /** Structured control over the canonical hierarchy. Ignored when `actions` is set. */
    menuProfile?: PlayerMenuProfile
    /** Extra capabilities for host actions that declare `requires`. */
    menuCapabilities?: ArcCommandHost["capabilities"]
    /** Ids of the plugins currently active on this player. */
    activePluginIds?: readonly string[]
    /** Entitlements gating the menu's Agents branch (Scout tier). */
    entitlements?: ArcMenuEntitlements
    /** Extra immediate command implementations, merged over the built-in queue commands. */
    commands?: ArcCommandHost["commands"]
}

/** A song on the compact face is a vault-managed track, and can't host the canvas. */
const SONG_MENU_CAPABILITIES: ArcCommandHost["capabilities"] = Object.freeze({
    vault: true,
    canvas: faceSupportsSEICanvas("vaultRow"),
})

/**
 * The action menu for one song, shared by the compact face and the universal
 * controller so both open the same menu for the same song.
 *
 * The built-in immediate commands bind the arc's queue leaves to the shared
 * session for *this* track: Play Next inserts right after the active track,
 * Play Later appends. Host `commands` merge over them, so a host can add (or
 * override) commands like share.email/share.url per song.
 */
export function useSongMenu(
    track: Track | null | undefined,
    {
        actions,
        menuProfile,
        menuCapabilities,
        activePluginIds,
        entitlements,
        commands,
    }: SongMenuOptions
) {
    // Depend on the two queue callbacks, not the whole session object — the
    // session value changes on every playback tick, which would re-memoize
    // this map on each render across a long list of rows.
    const { playNext, enqueue } = useAudioSession()
    const songCommands = useMemo<ArcCommandHost["commands"]>(
        () => ({
            "queue.insertAfterCurrent": () => {
                if (track) playNext(track)
            },
            "queue.append": () => {
                if (track) enqueue(track)
            },
            ...commands,
        }),
        [playNext, enqueue, track, commands]
    )
    const songActions = useMemo(
        () => resolvePlayerMenu({ actions, menuProfile, activePluginIds, entitlements }),
        [actions, menuProfile, activePluginIds, entitlements]
    )
    // The frozen module constant covers the common case, so a long list
    // allocates nothing here; only a host adding its own gates pays for a merge.
    const capabilities = useMemo(
        () =>
            menuCapabilities
                ? { ...SONG_MENU_CAPABILITIES, ...menuCapabilities }
                : SONG_MENU_CAPABILITIES,
        [menuCapabilities]
    )
    return { actions: songActions, commands: songCommands, capabilities }
}
