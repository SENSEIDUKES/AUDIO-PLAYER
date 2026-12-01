/** Keep level and pan changes short enough to follow a live control. */
export const SMOOTHING_SECONDS = 0.015

type Ramp = { from: number; to: number; start: number; end: number }
const ramps = new WeakMap<AudioParam, Ramp>()

/** Replace an in-flight linear ramp at its current level, including on browsers
 * without cancelAndHoldAtTime. All times are on the audio rendering clock. */
export function rampParam(
    ctx: AudioContext,
    param: AudioParam,
    to: number,
    seconds = ctx.state === "running" ? SMOOTHING_SECONDS : 0
): number {
    const now = ctx.currentTime
    if (typeof param.linearRampToValueAtTime !== "function") {
        param.value = to
        return now
    }
    const previous = ramps.get(param)
    if (seconds === 0) {
        param.cancelScheduledValues(now)
        param.setValueAtTime(to, now)
        ramps.delete(param)
        return now
    }
    if (previous?.to === to && (previous.end <= now || previous.end === previous.start + seconds))
        return previous.end
    let from = previous?.to ?? param.value
    param.cancelScheduledValues(now)
    if (previous && now < previous.end) {
        const fraction = (now - previous.start) / (previous.end - previous.start)
        from = previous.from + (previous.to - previous.from) * fraction
        // Keep the portion of the cancelled ramp leading up to this instant.
        if (now > previous.start) param.linearRampToValueAtTime(from, now)
        else param.setValueAtTime(from, now)
    } else {
        param.setValueAtTime(from, now)
    }
    const end = now + seconds
    param.linearRampToValueAtTime(to, end)
    ramps.set(param, { from, to, start: now, end })
    return end
}
