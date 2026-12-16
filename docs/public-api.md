# Public API map

`@seihouse/audio-player` has a core JavaScript entry point and an optional
reader UI entry, each with its own stylesheet:

```ts
import { AudioSessionProvider, useAudioSession } from "@seihouse/audio-player"
import "@seihouse/audio-player/styles.css"
// React 19 hosts using the approved settings panel:
import { ReaderMixerPanel } from "@seihouse/audio-player/reader-ui"
import "@seihouse/audio-player/reader-ui/styles.css"
```

The root entry point is intentionally broad. This guide groups its public
exports by integration purpose so consumers can start at the right boundary
without deep-importing implementation files. The authoritative export list and
TypeScript signatures live in
[`src/audio-player/index.ts`](../src/audio-player/index.ts) and
[`src/reader-ui/index.ts`](../src/reader-ui/index.ts).

## Integration rules

- Import core runtime values and types from `@seihouse/audio-player`; use `import
  type` for type-only imports.
- Do not import from `src/`, `dist/`, or a package-internal directory. The
  package exports `.`, `./styles.css`, `./reader-ui` and `./reader-ui/styles.css`.
- Import the panel and its label/prop types from `@seihouse/audio-player/reader-ui`.
  This ESM-only entry requires React 19, universal UI 0.10.1, Tailwind and the UI
  peers; the core keeps React >=18 without them. See [Reader UI setup](#reader-ui-entry).
- Choose one playback ownership model for a screen: a shared
  `AudioSessionProvider`, or the headless `useAudioPlayer` hook. Everything that
  shows or controls playback belongs under one shared session; do not create
  multiple competing engines for the same queue.
- Treat the package as actively developed. Use a reviewed published release,
  pin an exact version when reproducibility matters, and validate an upgrade
  before moving that version.

## Start here

| Integration need | Start with | Notes |
| --- | --- | --- |
| One queue, any controls | `AudioSessionProvider`, `useAudioSession`, `useAudioTime`, `Track` | The default. One provider owns the audio element and queue; every control reads that same session. |
| Fully custom controls | `useAudioPlayer` or `useSAPPropGetters` | Use `useAudioPlayer` for a standalone engine, or the prop getters over an existing session. |
| Extensible lifecycle behavior | `createAutomixPlugin`, `createKeyboardShortcutPlugin`, or `AudioPlayerPlugin` | Pass a memoized plugin array to `AudioSessionProvider` (or `useAudioPlayer`). |
| Timed scene or reader audio | `CueManifestPlugin`, `CueRuntime`, `useNarrativeAudio`, or `SceneMixEngine` | Use the cue/narrative contracts instead of manipulating a skin's internals. |
| A story reader's music, atmosphere, sound cues and voice together | `createReaderMixer`, `ReaderMixerProvider`, `ReaderSettingsAudio`, `ReaderMixerPanel`, `ReaderMixerVoice`, `ReaderNoteFace`, `ReaderMixerNote` | Four layers with availability, soundtrack master, source leveling and session stop policies. See [`reader-mixer.md`](./reader-mixer.md). |

## API families

| Family | Key exports | Use it for |
| --- | --- | --- |
| Playback and track data | `useAudioPlayer`, `Track`, `TrackSource`, `AudioPlayerEngine`, `AudioPlayerProps` | Standard playback, source fallback, private-source resolution, and UI state. |
| Backends and advanced playback | `createAudioBackend`, `AudioBackend`, `HTML5AudioBackend`, `HybridAudioBackend`, `WebAudioBackend`, `AudioSpriteEngine` | Custom backend integrations, codec checks, sprites, and low-level capability work. [`AUDIO_BACKEND_GUIDE.md`](../AUDIO_BACKEND_GUIDE.md) explains the supported backend choices. |
| Shared sessions | `AudioSessionProvider`, `useAudioSession`, `useAudioTime`, `SessionEngine`, `serializeSession`, `deserializeSession` | A single queue and audio element shared by multiple React surfaces. |
| Skins and reusable UI | `ReaderNoteFace`, `VaultRowPlayer`, `VaultRowPlayerProps`, `UniversalController`, `UniversalControllerProps`, `FaceGrid`, `FaceGridProps`, `FaceGridAction`, `NarrativeFace` (deprecated) | `ReaderNoteFace` is the narrator face SEN's reader ships: a music note that mutes on tap and opens a quick master volume on hold. `VaultRowPlayer` is the compact face, restored from the v4 Vault face as its base and drawn like the Vault app's song row: a flat list row with a picture square (the track's `artwork`, or the SEA mark filling a plain dark square; `artworkMark` changes or removes the mark), the track's `releaseYear` on a quiet line under the artist with any `notes` after it, a select box when the host passes `onToggleSelect` and `selected`, the category's name (Mix, Demo, Master) in its own color at the end of the row, and its action button centered beside that. While the song plays, its level bars sit just before the category's name, toward the middle of the row. It has no playback controls: a tap starts the song and calls `onSelect` so the host shows the universal controller. `UniversalController` is that controller, the one place playback lives. Its top line is the current song as its row shows it (square, title, artist, `releaseYear`) with the same action button at the end; it takes the face's menu props (`actions`, `menuProfile`, `menuCapabilities`, `activePluginIds`, `entitlements`, `commands`, `onOpenWorkspace`) so it opens the same menu for that song. Under it sit play and pause, previous and next, centered, then the shared position line with the time on either side, all in the song's category color. It renders nothing until the session has a song; the host places it (`label` names it, `artworkMark` as on the face). `FaceGrid` is the grid the faces sit in: give it `tracks` and a bounded height and it scrolls on its own like a music library's song list, one compact face per row (or whatever `renderFace` draws). A row swipes right for `leadingActions` (Play Next and Play Later on the shared session by default; an empty list turns them off) and left for `trailingActions` (none by default). Each `FaceGridAction` has an `id`, a `label`, an optional `icon`, a `tone` (`"accent"`, `"neutral"` or `"danger"`) or `color`, and `onAction(track)`. A short swipe rests the row open, a swipe most of the way across runs the side's first option, and one row is open at a time. From the keyboard, the right and left arrows on a row's face open the same options and Escape closes them. The `--ap-fg-end-space` CSS variable leaves room under the last row for a controller floated over the list. `NarrativeFace` is deprecated in 5.1.0; no reader uses it. The other v4 music faces (`AudioPlayer`, `FullCardPlayer`, `StickyBottomPlayer`, `MiniSidebarPlayer`, `SeaCardPlayer`) were archived in 5.0.0 while one new player face is designed. |
| Face parts | `FaceParts`, `FacePartsProvider`, `FacePartsProviderProps`, `useFaceParts`, `resolveFaceParts`, `VAULT_FACE_PARTS`, `CARD_FACE_PARTS`, `FACE_PART_NAMES`, `TrackBadge`, `resolveTrackWord`, `TrackWord` | Keep or take off each part of the compact face, the universal controller and the grid, per app. The parts are `art` (the song square), `play` (a round play and pause button at the start of the row), `artist`, `year`, `notes`, `time`, `levels`, `word`, `menu` and `swipe`. Wrap a page in `<FacePartsProvider parts={CARD_FACE_PARTS}>` to set them once, or pass `parts` to one `VaultRowPlayer`, `UniversalController` or `FaceGrid`; a component's own `parts` change single switches over the provider's. With neither, the Vault's parts apply (`VAULT_FACE_PARTS`: everything but `play`), so existing hosts change nothing. `CARD_FACE_PARTS` is a card with a few clips, such as an SPP card: no picture, menu, year, notes or swipe, with the play button on each row; it plays alongside the universal controller, and a tap on the row still calls `onSelect`. The word at the end of a row is the song's own `badge` (`{ text: "Dry", color: "#c084fc" }`) when it has one, otherwise its `vaultCategory` through the Vault's words; its color also tints the playing row and the controller. `resolveTrackWord(track)` gives that word and color. |
| Plugins | `PluginManager`, `AudioPlayerPlugin`, `createAutomixPlugin`, `createKeyboardShortcutPlugin`, `createAnalyticsPlugin`, `createLyricsPlugin`, `createSleepTimerPlugin`, `createWaveformPlugin` | Optional lifecycle behavior without changing a skin. See [`PLUGIN_DEVELOPMENT_GUIDE.md`](../PLUGIN_DEVELOPMENT_GUIDE.md). |
| Cues | `CueManifestPlugin`, `createReaderMixerCuePlugin`, `CueRuntime`, `parseCueManifest`, `validateCueManifest`, `useNarrativeCueController`, `useAudioSessionCueTarget`, `CUE_ACTION_SUPPORT`, `CueManifest` | Validated events that coordinate a player with host UI or a narrative experience. Time cues fire only while playing; events travel on a per-session channel. See [`CUE_MANIFEST_V1.md`](./CUE_MANIFEST_V1.md). |
| Narrative engines | `useNarrativeAudio`, `SceneMixEngine`, `createSceneMixEngine`, `OneShotEngine`, `createOneShotEngine`, `MediaGainSink` | Narration, ambience, one-shots, and scene-score transitions independent of a visible player skin. Both engines accept an optional `createGainSink` (Web Audio gain) and an `unlock()` for gesture-unlocked spare elements; `SceneMixEngine` adds `pause()`/`resume()`. |
| Reader mixer | `createReaderMixer`, `ReaderMixer`, `ReaderMixerProvider`, `useReaderMixer`, `useReaderMixerState`, `ReaderNoteFace`, `ReaderMixerNote`, `ReaderMixerVoice`, `ReaderMixerVoiceOutput`, `ReaderMixerPreferences`, `computeReaderMixerGain`, `loadReaderMixerPreferences`, `saveReaderMixerPreferences` | Core soundtrack/narration engines and chapter note. See [`reader-mixer.md`](./reader-mixer.md). |
| Reader UI (`/reader-ui`) | `ReaderSettingsAudio`, `ReaderAudioPresets`, `ReaderMixerPanel`, `DEFAULT_READER_MIXER_LABELS`, `ReaderSettingsAudioProps`, `ReaderAudioPresetsProps`, `ReaderMixerPanelProps`, `ReaderMixerLabels`, `ReaderMixerLabelOverrides` | Approved universal SEIHouse UI controls, isolated from the core. `ReaderSettingsAudio` is SEN's Settings › Audio page as the reader ships it. |
| Loudness measurement | `measureLoudness`, `measureLoudnessPcm`, `computeLoudnessGain`, `DEFAULT_LOUDNESS_LEVELING`, `LoudnessMeasurement`, `LoudnessMeasureOptions`, `LoudnessLevelingOptions`, `LoudnessGain` | Offline browser/PCM measurement, integrated beds and momentary-max cues, sample peak and source gain before reader sliders. |
| Reader session policies | `READER_MIXER_SLEEP_TIMERS`, `ReaderMixerSleepTimerChoice`, `ReaderMixerSleepTimerState`, `ReaderMixerSleepEvent`, `ReaderMixerLayerAvailability`, `ReaderMixerNoteProps`, `ReaderMixerNoteLabels`, `DEFAULT_READER_MIXER_NOTE_LABELS` | Host-defined use, sleep events, activity holds and accessible chapter note. |
| Automix and analysis | `createAutomixPlugin`, `ensureTrackAnalysis`, `ensureProTrackAnalysis`, `planTransition`, `bpmCompatibility` | Progressive crossfades with a conservative fallback when analysis is unavailable. See [`automix.md`](./automix.md). |
| Headless, surfaces, and visual slots | `useSAPPropGetters`, `useMediaSessionObserver`, `usePlayerSurface`, `VisualSlotsProvider`, `registerVisualComponent`, `PROPERTY_REGISTRY` | Custom controls, canvas/render zones, visual extensions, and editable surface properties. |
| Player actions and menus | `resolvePlayerMenu`, `PlayerMenuProfile`, `buildVaultTrackArcActions`, `buildStandardTrackArcActions`, `buildCanonicalPlayerActions`, `ArcActionButton`, `SAPController`, `routeArcAction` | Host-owned menu composition over SAP's shared routing. See [Menu architecture](#menu-architecture). |
| Workspaces and Agent Scout contracts | `WorkspaceShell`, `WORKSPACE_ROUTES`, `AgentQueueDirectorWorkspace`, `AgentScoutRequest`, `AgentScoutResponse` | Host-owned workspace routing and typed Agent Scout client contracts. The server endpoint and credentials are not part of the browser package. |
| Diagnostics | `ActivityLogProvider`, `useActivityLog`, `ActivityLogPanel`, `ActivityLogWorkspace`, `createActivityLogStore` | Bounded playback/activity diagnostics for host applications. |
| Shared components and utilities | `ProgressBar`, `VolumeControl`, `WaveformProgress`, `TrackMetadata`, `formatTime`, `trackKey`, `getTrackSources` | Compose a custom UI from shared primitives. |

## Menu architecture

There are exactly two connected menu surfaces, and they are two halves of one
system:

1. **`SAPController`** — the three-dot controller and workspace shell. Every
   settings destination in the player renders inside it, at a `WorkspaceRoute`.
2. **The radial action menu** (`ArcActionButton`, presented by
   `SEICanvasActionMenu`) — a shortcut launcher whose settings leaves open their
   destination *inside that same controller*.

Nothing else is a menu destination. A leaf resolves to a controller workspace, a
genuinely immediate command (skip, queue, copy link, favorite), or an honest
entitlement lock — there is no drawer, pop-out, or face-specific menu to reach.

`buildCanonicalPlayerActions()` is the single hierarchy a music face builds:

```
Plugins  › Audio / Visual / Analytics   (active plugins, + Canvas)
Playback › Previous / Next / Controls / Debug
Queue    › Up Next / Play Next / Play Later / Director
Share    › Link / Add to / Favorite
Agents   › Scout / Memoir
Vault    › Tag / Rename / Playlist / Radio     (vault capability)
```

Faces may place and style the trigger however they like; the actions, their ids,
and their destinations are identical everywhere. The only thing that varies is
what survives capability filtering. `pruneDeadArcActions()` drops an action when

- a capability it declares (`requires: ["canvas"]`, `["vault"]`) is not present
  on the host,
- the workspace host isn't wired, or
- the immediate command it names isn't implemented.

Anything else — layout, density, taste — is not a reason to hide an action, so a
visible node always does something real. Transient unavailability (nothing to
skip back to) renders the action dimmed rather than removing it.

```tsx
const actions = buildCanonicalPlayerActions({ activePluginIds })

<ArcActionButton
    actions={actions}
    commands={{ "track.next": session.next }}
    capabilities={{ canvas: true, vault: false }}
    onOpenWorkspace={setControllerRoute}
/>
```

`describeArcRoutes(actions)` returns the route matrix — every leaf paired with
its destination — which is how the tests audit that nothing is dead and nothing
escapes the contract.

### Who owns what

The routing machinery is SAP's. **What is in the menu is the consuming
product's.** The canonical hierarchy is the default, not a mandate.

The v4 faces that exposed the radial menu were archived in 5.0.0; the routing,
builders and `resolvePlayerMenu` remain for the new face. A face that exposes
the menu takes the same three props:

| Prop | Effect |
| --- | --- |
| `actions` | Renders exactly this tree. No canonical category is merged in, appended, or reordered around it. |
| `menuProfile.categories` | Keeps the canonical arms, but only these, in this order. |
| `menuProfile.extraActions` | Keeps the canonical arms and adds yours (`placement: "append" \| "prepend"`). |

Omit all three and the face renders SAP's canonical hierarchy, unchanged.

```ts
// A product shipping its own categories:
resolvePlayerMenu({ actions: buildVaultTrackArcActions() })

// Or keeping SAP's, minus the ones this surface has no use for:
resolvePlayerMenu({ menuProfile: { categories: ["playback", "queue", "share"] } })

// Or SAP's plus your own:
resolvePlayerMenu({ menuProfile: { extraActions: [buyArm] } })
```

Host trees are not second-class: they go through the same router, the same
capability pruning, and open in the same controller. Wire immediate commands
through `commands` (they merge over the face's own, host winning) and declare
custom gates with `requires` + `menuCapabilities`.

### Pre-consolidation builders

`buildVaultTrackArcActions()` and `buildStandardTrackArcActions()` return the
trees they always returned — the Vault menu is still exactly Vault / Playback /
Share / Agents — so a product that shipped one keeps the menu it shipped.
`buildLegacyPlaybackArcBranch()` is the Up Next / Controls / Debug arm those
composites use; the canonical `buildPlaybackArcBranch()` carries transport
instead, so compose from the legacy one if you want the original leaves.

## Ownership boundaries

### Shared playback

`AudioSessionProvider` owns one audio element and its queue. Render any number
of faces or custom controls under it. Use `useAudioSession()` for state and
commands rather than passing engine internals between skins.

### Headless and low-level playback

`useAudioPlayer` owns a standalone engine. `useSAPPropGetters` adapts an
existing engine or session for accessible custom controls. `AudioBackend` and
the backend classes are advanced contracts: `AudioSessionProvider` accepts
backend selection through `audioBackend`, while the engine/session exposes
status through `getBackendInfo()`. Neither exposes a mutable raw backend
instance. See the backend guide before integrating one directly.

Both `useAudioPlayer()` and `useAudioSession()` expose `stereo`, `pos` and
`liteMode`. Call `setStereo(-1…1)` for balance and `setPos(x, y, z, durationMs?)`
for 3D position. At the origin the 3D processor is bypassed. Use
`spatialSupported` for 3D controls and `getBackendInfo().capabilities.stereoPanning`
for balance. `setLiteMode(true)` selects equal-power panning for positioned audio.
The advanced backend also supports source orientation, cone and distance settings.
[Spatial audio guide](../SPATIAL_AUDIO_GUIDE.md)

## Plugins and Automix

Plugins receive a `PluginPlayerContext`, not React component internals. Keep a
plugin array stable with `useMemo`, then pass it through the player or session:

```tsx
const plugins = useMemo(() => [createAutomixPlugin()], [])

return (
    <AudioSessionProvider initialQueue={tracks} plugins={plugins}>
        {children}
    </AudioSessionProvider>
)
```

The `automix` prop is a simpler built-in switch. If a host passes its own
`AutomixPlugin`, it takes precedence so only one Automix controller can run.
There is no public `useAutomix` hook in the current package surface.

`PluginRegistryProvider` manages the optional built-in registry UI; it does not
accept a `plugins` prop. Read its active instances with
`useActivePluginInstances()` and pass that array to a player or session when a
host needs registry-managed plugins.

## Focused guides

- [Backend choices and fallback behavior](../AUDIO_BACKEND_GUIDE.md)
- [Plugin development](../PLUGIN_DEVELOPMENT_GUIDE.md)
- [Automix behavior and limits](./automix.md)
- [CueManifest v1](./CUE_MANIFEST_V1.md)
- [Reader mixer: soundtrack, Voice and reading policies](./reader-mixer.md)
- [Playback resilience and Media Session behavior](./playback-resilience-and-media-session.md)
- [Browser and mobile quality matrix](./browser-mobile-quality-matrix.md)
- [Visual-slot importing](../src/audio-player/visual-slots/IMPORTING.md)

The Wavesurfer planning files and `PACKAGE_SETUP_COMPLETE.md` are historical
records, not current consumer API references. Use this guide, the README, and
the focused guides above for new integrations.

### Host-owned Vault workspaces

The `renderWorkspace` prop on `<SAPController renderWorkspace={...} />` supplies host content inside the existing controller shell. Return `undefined` to use the built-in workspace; `null` intentionally leaves the body empty. Hosts own the selected attachment and asynchronous work outside the sheet lifecycle. Existing consumers are unchanged. The opt-in `vault:details` and `vault:route` destinations can be included in a host-provided `actions` tree; they are not added to the default menu.

## Reader UI entry

Version **4.0.0** moves the panel and its label/prop types from the root to
`@seihouse/audio-player/reader-ui`. The entry exports `ReaderMixerPanel`,
`DEFAULT_READER_MIXER_LABELS`, `ReaderMixerPanelProps`, `ReaderMixerLabels` and
`ReaderMixerLabelOverrides`; 5.1.0 adds `ReaderSettingsAudio` and
`ReaderAudioPresets` with their prop types. It is ESM-only and shares the root mixer/provider;
it does not create another playback engine. The core remains React >=18 with
ESM and CommonJS exports.

The optional panel needs React/React DOM **19**, universal `@seihouse/ui`
**0.10.1**, `@base-ui/react ^1.5.0`, `react-aria-components ^1.18.0`,
`tailwind-merge ^3.6.0`, `tailwind-variants ^3.2.2`, `vaul ^1.1.2`,
`clsx ^2.1.1`, `lucide-react ^0.546.0 || ^1.17.0`, and host Tailwind **4.3.3+**
within major 4. These UI peers are optional in the player manifest so a core-only
install needs none of the added peers; lucide-react was already a root dependency.

Use the exact `vendor/seihouse-ui-0.10.1.tgz` artifact from UI PR #87, commit
`d3c630181b5fb35cbb9be50847c96fff2dbd5e4a`, with integrity recorded in
[`vendor/ui-artifacts.json`](../vendor/ui-artifacts.json). Import
`@seihouse/ui/styles.css` (which includes its tokens and own Tailwind scan),
`@seihouse/audio-player/styles.css`, and
`@seihouse/audio-player/reader-ui/styles.css` into the host's Tailwind stylesheet.
Scan the shipped reader UI JavaScript as well. Choose `data-experience` and
`data-theme` on a host ancestor; the controls and root note use universal tokens.
See the complete [setup and migration example](./reader-mixer.md#reader-ui-setup-and-400-migration).

## Reader mixer

`createReaderMixer()` coordinates **Soundscapes**, **Atmosphere**, **Sound Cues**
and caller-owned **Voice**. Package 3.0.0 makes the master the soundtrack switch:
it gates the first three layers and leaves narration to its own Voice row.
Saved preference versions 1/2 normalize to version 3; an old master-off save also
migrates Voice to off so its previously silent output stays silent.

```ts
const mixer = createReaderMixer({ atmospheres, initialPreferences: saved, onPreferencesChange: save })
mixer.setLayerAvailability({ soundscapes: !!chapterScore, atmosphere: true, cues: chapterCueUrls.length > 0 })
if (chapterScore) mixer.playSoundscape(chapterScore, { scene: chapterId })
mixer.startAtmosphere()
mixer.playCue(growlUrl, { loudness: growlMeasurement })
mixer.stopCues() // cancel playing/loading cues on narration pause or seek (5.2.0)
mixer.setSleepTimer("chapter-end")
mixer.notifyChapterEnd() // actual host chapter-end signal
mixer.stopAll() // required when leaving the reader
```

`ReaderMixerProvider`, `useReaderMixer`, `useOptionalReaderMixer` and
`useReaderMixerState` share one instance. `ReaderMixerPanel` shows only layers
in use, preserves an interacting row, and exposes a collapsed native Atmosphere
picker and sleep controls. `ReaderMixerNote` is the small host-placed soundtrack
button; it shares master state, handles unlock/sleep resume, scroll opacity,
long-press Settings and accessible mute announcements. Labels and CSS variables
are host-overridable. Only Atmosphere can be auditioned; outside the reading
lifetime its saved selection previews for 10 seconds with fades.

Session methods are `setLayerAvailability`, `setSleepTimer`, `cancelSleepTimer`,
`notifyChapterEnd`, `subscribeSleep`, `retainActivity` and `resumeAudio`.
`getState()` includes `availability`, `sleepTimer`, `idle`, `soundscapePlays`,
`atmospherePreviewing` and `leveling`. Scores report `resting` after two plays
and restart on a new scene. Idle pauses after ten minutes without activity and
resumes in place on input. Sleep fades for twenty seconds and stays stopped
until explicit intent. These policies change no saved layer settings.

`NarrativeFace` shares the mixer's atmosphere and Voice settings and ducks beds
while audible narration plays. Connect one `ReaderMixerVoice` inside both
providers or `connectVoice(output)` headlessly. Voice uses the session's own
backend; decoded TTS files can use `audioBackend="webaudio"` for real iPhone
volume. Browser speech cannot be routed through the mixer: Listen uses
`retainActivity()`, `retainDuck()` and a sleep-event subscription instead.

Optional `loudness` metadata is supported on `Track`, `ReaderAtmosphereOption`
and `PlayCueOptions`. `measureLoudness` and `measureLoudnessPcm` export browser
and decoded-PCM measurement; `computeLoudnessGain` exports capped source gain.
Loops target −20 LUFS integrated and cues −14 LUFS momentary maximum, capped at
+12 dB and −1 dBFS sample peak. The browser filters are calibrated generic
K-weighting Biquads with BS.1770 gates; see the focused guide for their accuracy
boundary. `leveling` defaults on and `setLeveling()` changes it live. Auto uses
Web Audio while leveling is on, with a summed safety limiter; element routing
only attenuates and volume-locked iPhone fallback cannot level.

See [reader-mixer.md](./reader-mixer.md) for the API, configurable policies,
measurement CLI, defaults, migrations, source provenance and physical-device
checklist. The SEN import, note placement, Listen generation and publishing
remain host/owner work.


## Audio cache and resource controls

The root exports `invalidateAudioCache`, `configureAudioCacheRetention`,
`configureAudioResources`, `getAudioResourcePolicy`, `getAudioCacheStats`, and
`recommendAudioBackend`, plus `AudioResourcePolicy` and `AudioCacheRetention`.
Controls apply to the shared WebAudioBackend caches/load scheduler. Other
decoded sprite loads share these limits; media-element narrative and sprite playback streams instead of decoding whole assets.

```ts
import {
    configureAudioResources,
    configureAudioCacheRetention,
    invalidateAudioCache,
    getAudioCacheStats,
    recommendAudioBackend,
} from "@seihouse/audio-player"

configureAudioResources({ maxConcurrentLoads: 1, maxEncodedBytes: 16 * 1024 * 1024 })
await configureAudioCacheRetention({ maxEntries: 16, maxAgeMs: 24 * 60 * 60 * 1000 })
await invalidateAudioCache("https://media.example/chapter.mp3")
const audioBackend = recommendAudioBackend({ durationSeconds: 600 }) // "html5"
// Pass audioBackend to useAudioPlayer or AudioSessionProvider before mounting.
const stats = getAudioCacheStats()
```

See [cache recovery and loading limits](./playback-hardening.md) for defaults,
invalidation semantics, memory-estimate limitations and device checks.


### Cue lifecycle and mixer adapter

`createCueManifestPlugin(options?)` and `createReaderMixerCuePlugin(mixer, options?)`
accept `CueRuntimeOptions` (`onStatus`, `onOutcome`, `maxSpritePacks`, default 4). `CueStatusEvent`,
`CueOutcomeEvent` and `CuePackState` describe their diagnostics. Loading cues skip
immediately; named packs preload independently. See [cue lifecycle](./CUE_MANIFEST_V1.md#runtime-readiness-and-replacement).

`PluginSoundLayer.createScope?()` returns a `PluginSoundScope` with `dispose()`;
`loadSpritePack(manifest, pack?)` and `playSprite(clip, { pack, ...options })`
address independent packs within that scope. Existing default-pack calls remain
valid. `getLastSkipReason?()` exposes policy rejections. `AudioSpritePlayOptions`
adds optional `onStarted`, `onEnded`, and `onError` observers. `AudioSpriteEngineOptions`
adds host output connection, active-count observation, and an optional start deadline.
The mixer adapter configures these internally; hosts need no raw audio nodes.
