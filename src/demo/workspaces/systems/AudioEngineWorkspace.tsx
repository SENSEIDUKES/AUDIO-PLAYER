import { AudioSessionProvider, SEIRetryIcon, useAudioSession } from "../../../audio-player"
import type { AudioBackendKind } from "../../../audio-player"
import { TRACK_SETS, TRACK_SET_OPTIONS, isTrackSetId } from "../../data"
import { useWorkspaceParam } from "../../workshop/routing"
import {
    Button,
    ButtonRow,
    EventLog,
    Note,
    Panel,
    RangeField,
    Readout,
    Segmented,
    SelectField,
    SplitLayout,
    Switch,
    useEventLog,
} from "../../workshop/ui"
import type { LogLine } from "../../workshop/ui"
import { SessionEventFeed, SessionReadout, useTicker } from "../shared/session"
import { TestControls } from "../shared/TestControls"

/* The engine underneath every face (useAudioPlayer) on any backend. The
   session exposes the whole engine API, so this workspace drives it directly:
   speed, fades, volume, retry, unload, and the backend's own report. */

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 4] as const

const BACKEND_LABELS: Record<AudioBackendKind, string> = {
    hybrid: "Automatic",
    html5: "HTML5",
    webaudio: "Web Audio",
}

function toBackendKind(value: string): AudioBackendKind {
    return value === "html5" || value === "webaudio" ? value : "hybrid"
}

function EngineControls({ append }: { append: (text: string, tone?: LogLine["tone"]) => void }) {
    const s = useAudioSession()
    useTicker(1000)
    const info = s.getBackendInfo()
    const decoded = s.getDecodedData()
    return (
        <>
            <Segmented
                label="Playback speed"
                value={String(s.playbackRate)}
                options={RATES.map((rate) => ({ value: String(rate), label: `${rate}×` }))}
                onChange={(value) => {
                    s.setPlaybackRate(Number(value))
                    append(`setPlaybackRate(${value})`)
                }}
            />
            <RangeField
                label="Volume"
                value={s.volume}
                min={0}
                max={1}
                step={0.05}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={s.setVolume}
            />
            {s.volumeUnsupported && (
                <Note tone="warn">
                    This browser ignores programmatic volume (e.g. iOS Safari). Mute still works.
                </Note>
            )}
            <ButtonRow>
                <Button onClick={s.toggleMute} pressed={s.isMuted}>
                    {s.isMuted ? "Unmute" : "Mute"}
                </Button>
                <Button
                    onClick={() => {
                        s.fade(0, 2000)
                        append("fade(0, 2000 ms)")
                    }}
                >
                    Fade out 2 s
                </Button>
                <Button
                    onClick={() => {
                        s.fade(1, 2000)
                        append("fade(1, 2000 ms)")
                    }}
                >
                    Fade in 2 s
                </Button>
                <Button
                    onClick={() => {
                        s.retry()
                        append("retry()")
                    }}
                >
                    <SEIRetryIcon size={16} />
                    Retry
                </Button>
                <Button
                    variant="danger"
                    onClick={() => {
                        s.unload()
                        append("unload() — source cleared", "warn")
                    }}
                >
                    Unload
                </Button>
            </ButtonRow>
            <Readout
                label="Backend"
                rows={[
                    ["Requested → active", `${info.requested} → ${info.active}`],
                    ["Routed through Web Audio", info.capabilities.reliableVolume ? "yes" : "no"],
                    ["Natural pitch at speed", info.capabilities.preservesPitch ? "yes" : "no"],
                    [
                        "Fell back",
                        info.didFallback ? `yes (${info.fallbackReason ?? "unknown"})` : "no",
                    ],
                    [
                        "Decoded audio",
                        decoded
                            ? `${decoded.duration.toFixed(1)} s · ${decoded.numberOfChannels} ch · ${decoded.sampleRate} Hz`
                            : "none (streams progressively)",
                    ],
                ]}
            />
            <pre className="wk-pre" aria-label="getBackendInfo() output">
                {JSON.stringify(info, null, 2)}
            </pre>
        </>
    )
}

function SpatialPanel() {
    const session = useAudioSession()
    const stereoSupported = session.getBackendInfo().capabilities.stereoPanning
    if (!session.spatialSupported && !stereoSupported)
        return <Note>Spatial controls need Web Audio for this track.</Note>
    const [x, y, z] = session.pos
    return (
        <>
            {stereoSupported && (
                <RangeField
                    label="Stereo balance"
                    value={session.stereo}
                    min={-1}
                    max={1}
                    step={0.05}
                    format={(v) =>
                        v === 0 ? "center" : `${v < 0 ? "L" : "R"} ${Math.round(Math.abs(v) * 100)}`
                    }
                    onChange={session.setStereo}
                />
            )}
            {session.spatialSupported && (
                <>
                    <RangeField
                        label="Position X (left ↔ right)"
                        value={x}
                        min={-10}
                        max={10}
                        step={0.5}
                        onChange={(v) => session.setPos(v, y, z)}
                    />
                    <RangeField
                        label="Position Y (down ↔ up)"
                        value={y}
                        min={-10}
                        max={10}
                        step={0.5}
                        onChange={(v) => session.setPos(x, v, z)}
                    />
                    <RangeField
                        label="Position Z (front ↔ back)"
                        value={z}
                        min={-10}
                        max={10}
                        step={0.5}
                        onChange={(v) => session.setPos(x, y, v)}
                    />
                    <Button
                        onClick={() => session.setPos(0, 0, 0)}
                        disabled={x === 0 && y === 0 && z === 0}
                    >
                        Center 3D position
                    </Button>
                    <Switch
                        label="Lite mode"
                        hint="Use equal-power panning for positioned audio"
                        checked={session.liteMode}
                        onChange={session.setLiteMode}
                    />
                </>
            )}
        </>
    )
}

export function AudioEngineWorkspace() {
    const [backend, setBackend] = useWorkspaceParam("backend", "hybrid")
    const [trackSetParam, setTrackSet] = useWorkspaceParam("tracks", "sample")
    const trackSetId = isTrackSetId(trackSetParam) ? trackSetParam : "sample"
    const backendKind = toBackendKind(backend)
    const { lines, append, clear } = useEventLog()

    return (
        <AudioSessionProvider
            key={`${backendKind}:${trackSetId}`}
            initialQueue={TRACK_SETS[trackSetId].tracks}
            audioBackend={backendKind}
        >
            <SessionEventFeed append={append} />
            <SplitLayout
                stage={
                    <>
                        <div className="wk-stage-card">
                            <p className="wk-stage-card__title">
                                Transport · {BACKEND_LABELS[backendKind]} backend
                            </p>
                            <TestControls />
                        </div>
                        <Note>
                            Automatic is the default and needs no setup: it streams like HTML5, and
                            on iPhone routes through Web Audio so volume, fades and the silent
                            switch work. Hosts that refuse Web Audio still play. HTML5 and Web Audio
                            are here for comparison only. The broken track exercises each error
                            path.
                        </Note>
                        <Panel title="Session">
                            <SessionReadout />
                        </Panel>
                        <Panel
                            title="Events"
                            actions={
                                <Button variant="ghost" onClick={clear}>
                                    Clear
                                </Button>
                            }
                        >
                            <EventLog lines={lines} />
                        </Panel>
                    </>
                }
                controls={
                    <>
                        <Panel
                            title="Backend"
                            hint="Fixed when an engine mounts; switching starts a fresh session."
                        >
                            <Segmented
                                label="Playback backend"
                                value={backendKind}
                                options={[
                                    { value: "hybrid", label: "Automatic" },
                                    { value: "html5", label: "HTML5 audio" },
                                    { value: "webaudio", label: "Web Audio" },
                                ]}
                                onChange={setBackend}
                            />
                            <SelectField
                                label="Tracks"
                                value={trackSetId}
                                options={TRACK_SET_OPTIONS}
                                onChange={setTrackSet}
                            />
                            <Note>{TRACK_SETS[trackSetId].note}</Note>
                        </Panel>
                        <Panel title="Engine">
                            <EngineControls append={append} />
                        </Panel>
                        <Panel title="Session spatial audio">
                            <SpatialPanel />
                        </Panel>
                    </>
                }
            />
        </AudioSessionProvider>
    )
}
