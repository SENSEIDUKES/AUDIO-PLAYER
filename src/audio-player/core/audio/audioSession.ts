/**
 * Whether this browser honors `HTMLMediaElement.volume` writes. iOS Safari
 * keeps every element at full volume and reads back 1. Without `Audio` (a
 * server render) the answer is unknown, so it is reported as supported.
 */
export function probeElementVolumeWrites(): boolean {
    if (typeof Audio === "undefined") return true
    try {
        const probe = new Audio()
        probe.volume = 0.5
        return Math.abs(probe.volume - 0.5) < 0.01
    } catch {
        return false
    }
}

type AudioSessionLike = { type: string }
const sessionOwners = new WeakMap<
    AudioSessionLike,
    { previous: string; owners: Map<object, string> }
>()

function getAudioSession(): AudioSessionLike | null {
    if (typeof navigator === "undefined") return null
    const session = (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession
    return session && typeof session === "object" ? session : null
}

/**
 * Set Safari's Audio Session type, returning a function that restores the
 * previous value. `"playback"` keeps Web Audio audible when the iPhone
 * ring/silent switch is on silent; plain media elements already are.
 *
 * Call it before the AudioContext exists: iOS fixes a context's sample rate
 * at creation, and switching the session under a live context can retune the
 * hardware so the audio plays sharp or flat until reload.
 */
export function applyAudioSessionType(type: string | null | undefined): () => void {
    if (!type) return () => {}
    const session = getAudioSession()
    if (!session) return () => {}
    let entry = sessionOwners.get(session)
    const owner = {}
    try {
        if (!entry) entry = { previous: session.type, owners: new Map() }
        // Rewriting the same type can still reconfigure the iOS session.
        if (session.type !== type) session.type = type
    } catch {
        return () => {}
    }
    entry.owners.set(owner, type)
    sessionOwners.set(session, entry)
    return () => {
        if (!entry.owners.has(owner)) return
        const before = [...entry.owners.values()]
        const currentType = before[before.length - 1]
        entry.owners.delete(owner)
        const remaining = [...entry.owners.values()]
        const nextType = remaining[remaining.length - 1] ?? entry.previous
        if (entry.owners.size === 0) sessionOwners.delete(session)
        try {
            if (session.type === currentType && currentType !== nextType) session.type = nextType
        } catch {
            // Restoring is best effort.
        }
    }
}
