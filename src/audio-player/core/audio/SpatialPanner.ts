import { rampParam, SMOOTHING_SECONDS } from "./parameterRamp"

/** Crossfade between the original stereo channels and the optional 3D path.
 * A centered player has no connected HRTF node, including after a pan home. */
export class SpatialPanner {
    private readonly dry: GainNode
    private wet: GainNode | null = null
    panner: PannerNode | null = null
    supported: boolean
    private releaseTimer: ReturnType<typeof setTimeout> | null = null

    constructor(
        private readonly ctx: AudioContext,
        private readonly input: AudioNode,
        private readonly output: AudioNode
    ) {
        this.supported = typeof ctx.createPanner === "function"
        this.dry = ctx.createGain()
        input.connect(this.dry)
        this.dry.connect(output)
    }

    setPosition(
        [x, y, z]: readonly [number, number, number],
        configure: (panner: PannerNode) => void,
        durationMs = 0
    ): void {
        const centered = x === 0 && y === 0 && z === 0
        if (!this.supported || (centered && !this.panner)) return
        this.cancelRelease()
        if (!this.panner) {
            try {
                const panner = this.ctx.createPanner()
                configure(panner)
                this.wet = this.ctx.createGain()
                this.wet.gain.value = 0
                panner.connect(this.wet)
                this.wet.connect(this.output)
                this.input.connect(panner)
                this.panner = panner
            } catch {
                // A failed spatial allocation must leave the playing stereo path audible.
                this.wet?.disconnect()
                this.wet = null
                this.supported = false
                return
            }
        }
        const seconds =
            durationMs > 0 || this.ctx.state === "running"
                ? Math.max(SMOOTHING_SECONDS, durationMs / 1000)
                : 0
        rampParam(this.ctx, this.panner.positionX, x, seconds)
        rampParam(this.ctx, this.panner.positionY, y, seconds)
        rampParam(this.ctx, this.panner.positionZ, z, seconds)
        rampParam(this.ctx, this.dry.gain, centered ? 1 : 0, seconds)
        const end = rampParam(this.ctx, this.wet!.gain, centered ? 0 : 1, seconds)
        if (centered) this.releaseWhenDry(end)
    }

    private cancelRelease(): void {
        if (this.releaseTimer !== null) clearTimeout(this.releaseTimer)
        this.releaseTimer = null
    }

    private releaseWhenDry(end: number): void {
        // Wall time can advance while the audio clock is stalled. Only retire
        // the branch once it is silent, or while the whole context is idle.
        const remaining = end - this.ctx.currentTime
        if (remaining > 0 && this.ctx.state === "running") {
            this.releaseTimer = setTimeout(
                () => this.releaseWhenDry(end),
                Math.min(2 ** 31 - 1, Math.ceil(remaining * 1000) + 1)
            )
            return
        }
        this.releaseTimer = null
        if (remaining > 0) rampParam(this.ctx, this.dry.gain, 1, 0)
        this.releasePanner()
    }

    private releasePanner(): void {
        if (this.panner) {
            this.input.disconnect(this.panner)
            this.panner.disconnect()
            this.wet?.disconnect()
        }
        this.panner = null
        this.wet = null
    }

    disconnect(): void {
        this.cancelRelease()
        this.releasePanner()
        this.input.disconnect(this.dry)
        this.dry.disconnect()
    }
}
