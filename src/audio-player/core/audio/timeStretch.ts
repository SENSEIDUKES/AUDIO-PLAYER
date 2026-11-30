/**
 * Pitch-preserving time stretch (WSOLA) for decoded Web Audio buffers.
 *
 * `AudioBufferSourceNode.playbackRate` is varispeed: 1.5x raises the pitch
 * like a tape played fast. Media elements keep the natural pitch instead.
 * This produces a copy of the buffer that plays at 1x for `duration / rate`
 * seconds with the original pitch, so the Web Audio backend can match.
 *
 * WSOLA overlap-adds Hann-windowed frames read at `rate` times the write
 * hop, nudging each read within a small tolerance to the offset whose
 * waveform best continues the previous frame. That alignment is what keeps
 * voices free of the phasey echo a plain overlap-add leaves behind.
 *
 * The work runs in short slices that yield to the event loop, so a 45 s clip
 * never blocks input; an abort signal cancels it between slices.
 */

/** Frame length; ~40 ms spans a voiced pitch period at every sample rate. */
const FRAME_SECONDS = 0.04
/** How far a frame may move to line up with the last one. */
const TOLERANCE_SECONDS = 0.01
/** Correlation reads every Nth sample; alignment needs shape, not detail. */
const CORRELATION_STRIDE = 4
/** Coarse search step before the exact refinement around the best match. */
const COARSE_STEP = 4
/** Longest uninterrupted slice of work before yielding to the event loop. */
const SLICE_MS = 8

export interface TimeStretchOptions {
    signal?: AbortSignal
    /** Upper bound on the stretched copy's PCM bytes; larger results are skipped. */
    maxBytes?: number
}

type BufferFactory = Pick<BaseAudioContext, "createBuffer">

function now(): number {
    return typeof performance !== "undefined" ? performance.now() : Date.now()
}

function yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Normalized cross-correlation between the natural continuation at `a` and
 * a candidate frame at `b`, over `length` samples of the mono guide signal.
 */
function similarity(guide: Float32Array, a: number, b: number, length: number): number {
    let dot = 0
    let energy = 0
    for (let i = 0; i < length; i += CORRELATION_STRIDE) {
        const candidate = guide[b + i]
        dot += guide[a + i] * candidate
        energy += candidate * candidate
    }
    return energy > 0 ? dot / Math.sqrt(energy) : 0
}

/**
 * Time-stretch `input` so it plays `rate` times faster at the original pitch.
 * Resolves null when stretching is unavailable or pointless (rate 1, a clip
 * shorter than one frame, a buffer without PCM access, a result over
 * `maxBytes`) or when the signal aborts. Callers keep varispeed playback then.
 */
export async function timeStretchBuffer(
    context: BufferFactory,
    input: AudioBuffer,
    rate: number,
    options: TimeStretchOptions = {}
): Promise<AudioBuffer | null> {
    const { signal, maxBytes = Number.POSITIVE_INFINITY } = options
    if (!Number.isFinite(rate) || rate <= 0 || Math.abs(rate - 1) < 1e-6) return null
    if (typeof context.createBuffer !== "function") return null
    if (typeof input.getChannelData !== "function") return null

    const sampleRate = input.sampleRate
    const channels = input.numberOfChannels
    const length = input.length
    if (!(sampleRate > 0) || !(channels > 0) || !(length > 0)) return null

    const frame = 2 * Math.max(64, Math.round((sampleRate * FRAME_SECONDS) / 2))
    const hop = frame / 2
    const tolerance = Math.max(1, Math.round(sampleRate * TOLERANCE_SECONDS))
    if (length < frame + tolerance) return null

    const outputLength = Math.max(1, Math.ceil(length / rate))
    if (outputLength * channels * Float32Array.BYTES_PER_ELEMENT > maxBytes) return null

    const sources: Float32Array[] = []
    for (let c = 0; c < channels; c++) sources.push(input.getChannelData(c))

    // A mono guide drives alignment so every channel moves together.
    let guide: Float32Array
    if (channels === 1) {
        guide = sources[0]
    } else {
        guide = new Float32Array(length)
        for (const channel of sources) {
            for (let i = 0; i < length; i++) guide[i] += channel[i]
        }
    }

    // Periodic Hann at 50 % overlap sums to exactly 1, so levels are unchanged.
    const window = new Float32Array(frame)
    for (let n = 0; n < frame; n++) window[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / frame)

    const outputs: Float32Array<ArrayBuffer>[] = []
    for (let c = 0; c < channels; c++) outputs.push(new Float32Array(outputLength + frame))

    const analysisHop = hop * rate
    const lastStart = length - frame
    let previous = 0
    let sliceStart = now()

    for (let k = 0; k * hop < outputLength; k++) {
        const nominal = Math.min(lastStart, Math.round(k * analysisHop))
        let start = nominal
        const natural = previous + hop
        if (k > 0 && natural + hop <= length) {
            const low = Math.max(0, nominal - tolerance)
            const high = Math.min(lastStart, nominal + tolerance)
            let best = nominal
            let bestScore = Number.NEGATIVE_INFINITY
            for (let candidate = low; candidate <= high; candidate += COARSE_STEP) {
                const score = similarity(guide, natural, candidate, hop)
                if (score > bestScore) {
                    bestScore = score
                    best = candidate
                }
            }
            const refineLow = Math.max(low, best - COARSE_STEP + 1)
            const refineHigh = Math.min(high, best + COARSE_STEP - 1)
            for (let candidate = refineLow; candidate <= refineHigh; candidate++) {
                const score = similarity(guide, natural, candidate, hop)
                if (score > bestScore) {
                    bestScore = score
                    best = candidate
                }
            }
            start = best
        }
        previous = start

        const writeAt = k * hop
        const span = Math.min(frame, length - start)
        for (let c = 0; c < channels; c++) {
            const source = sources[c]
            const output = outputs[c]
            for (let n = 0; n < span; n++) output[writeAt + n] += source[start + n] * window[n]
        }

        if ((k & 15) === 15 && now() - sliceStart > SLICE_MS) {
            await yieldToEventLoop()
            if (signal?.aborted) return null
            sliceStart = now()
        }
    }
    if (signal?.aborted) return null

    // The first half-frame has no left neighbour; restore its full level.
    for (let c = 0; c < channels; c++) {
        const output = outputs[c]
        for (let n = 0; n < hop && n < outputLength; n++) {
            const weight = window[n]
            if (weight > 1e-3) output[n] /= weight
        }
    }

    let result: AudioBuffer
    try {
        result = context.createBuffer(channels, outputLength, sampleRate)
    } catch {
        return null
    }
    for (let c = 0; c < channels; c++) {
        const samples = outputs[c].subarray(0, outputLength)
        if (typeof result.copyToChannel === "function") result.copyToChannel(samples, c)
        else result.getChannelData(c).set(samples)
    }
    return result
}
