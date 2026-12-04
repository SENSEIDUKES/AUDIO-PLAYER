# SEIHouse Audio Player

A custom audio playback foundation for expanded music experiences.

**SEIHouse Audio Player** is a portable React + TypeScript audio player created by **SEIHouse Productions LLC** for the **SEA expanded music ecosystem**. It is being built as the shared playback layer for SEIHouse album worlds, SEA cards, artist portals, Arc Notes, Vault experiences, and future expanded music formats.

This is not just a demo player. It is the beginning of a reusable audio system designed to support music with context: lyrics, credits, references, archives, alternate versions, hosted listening modes, visual album environments, and artist-approved expanded experiences beyond traditional streaming.

---

## Ecosystem role

The goal of this repository is to give SEIHouse one consistent, custom-controlled audio foundation across its apps instead of relying on scattered native players or one-off embedded widgets.

| SEIHouse surface | Role of the player |
| --- | --- |
| **SEA Portal** | Listener-facing playback for tap-card and album-world entry points. |
| **SEA Cards** | Portable playback access for physical/digital expanded album experiences. |
| **SEIHouse Vault** | Large-catalog playback for demos, masters, alternates, archives, and recovered songs. |
| **Vault Radio** | Hosted contextual listening sessions using approved tracks, transitions, and commentary. |
| **Arc Notes** | Song-linked playback alongside lyrics, credits, references, outcomes, and creation context. |
| **Artist pages** | Embeddable playback for release pages, artist sites, and future SEIHouse-powered portals. |
| **Future SEA apps** | Shared playback engine for new expanded music tools, skins, and interfaces. |

The long-term purpose is simple: **one source of truth for audio playback across the SEIHouse ecosystem, with many possible skins and experiences on top.**

---

## Current capabilities

The player currently supports:

- Portable **React + TypeScript** component architecture.
- Custom, headless audio playback logic instead of relying on native browser controls.
- Vite-powered development Workshop (the demo) for exercising each piece, plus production builds and preview smoke tests.
- Play / pause, previous / next, seeking, and playlist progression.
- Sequential playback by default.
- Shuffle support.
- Repeat modes: off, all, and one.
- Legacy `loop` compatibility.
- Loading, buffering, and playback-state handling.
- Browser and mobile quality checks documented in the repo.
- Opt-in **Automix Lite** transitions with conservative silence trimming.
- One shared session (one audio element, one queue) that any player face reads through public hooks.
- The narrator face (`ReaderNoteFace`) for reading apps, following Development's working note and quick volume. The older `NarrativeFace` is deprecated; the v4 music faces are archived while one new face is designed from scratch.
- A four-layer **reader mixer** (music score, ambient atmosphere, sound cues, recorded/generated TTS voice) with per-layer switches and volume and an inline mixer view.

---

## Install in another app

**Public npm package:** [@seihouse/audio-player](https://www.npmjs.com/package/@seihouse/audio-player)

Use the published npm release in every app. It gives each integration a
versioned dependency and a lockfile-backed upgrade path; do not point a
production app at the moving `main` branch.

### Install or update

```bash
npm install @seihouse/audio-player
```

For an existing app, move to the newest published release:

```bash
npm install @seihouse/audio-player@latest
```

Commit the resulting `package.json` and lockfile together. To confirm what an
app resolved:

```bash
npm ls @seihouse/audio-player
```

### Pin a release when needed

Use `@latest` for normal upgrades. When an app needs a deliberately reviewed,
fully reproducible release, pin its published version instead:

```bash
npm install --save-exact @seihouse/audio-player@<version>
```

Git and local-link installs are reserved for testing **unreleased** player
changes. See the
[distribution and publishing guide](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/PUBLISHING_GUIDE.md)
for those development workflows and the release-owner process.

The **5.1.0** package brings in the reader audio UI SEN actually ships. The root
adds `ReaderNoteFace`, the narrator face: a music note that mutes the story
audio on tap and opens a quick master volume on hold. The `/reader-ui` entry
adds `ReaderSettingsAudio`, the Reader Settings › Audio page (levels, sleep
timer, preset pills) in SEN's colors, and `ReaderAudioPresets`. `NarrativeFace`
is deprecated (no reader uses it) but still exported. See
[the reader mixer guide](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/reader-mixer.md#the-narrator-face-sen-ships-readernoteface).

The **5.0.0** package archives the v4 music faces so one new player face can be
designed from scratch on the same engine. The root no longer exports
`AudioPlayer` (or a default export), `FullCardPlayer`, `SeaCardPlayer`,
`StickyBottomPlayer`, `MiniSidebarPlayer`, or `VaultRowPlayer`, nor their prop
types. The engine, `AudioSessionProvider` and its hooks, plugins, cues, the
narrative engines, the reader mixer, and `NarrativeFace` are unchanged. Until
the new face ships, build controls on `useAudioSession` as shown below.

The next release brings `VaultRowPlayer` back as the base for the new
**compact face**. It no longer has a play button or any other playback
control: tapping a row starts that song in the shared session and calls
`onSelect`, so the host can show the universal controller, which owns play,
pause, skip and seek. It looks like the Vault app's song row: a flat list row
with a picture square (the song's artwork, or the SEA mark filling a plain dark
square), the song's `releaseYear` on a quiet line under the artist, an optional
select box, the category's name (Mix, Demo, Master) in its color at the end of
the row, and its action button centered beside that. Its radial menu is
unchanged. `UniversalController` is the controller itself: the current song
with its year and the same action button, then play and pause, previous and
next centered under it, and the position line, drawn to match the face. The
host shows it after a tap. `FaceGrid` is the grid the faces sit
in: a list that scrolls on its own like a music library's song list, where a
row swipes right or left for options (Play Next and Play Later by default).

The **4.0.0** package moves `ReaderMixerPanel` and its label/prop exports to the
ESM-only `@seihouse/audio-player/reader-ui` entry, rebuilt with the approved
universal `@seihouse/ui` **0.10.1** used by SEN. Panel hosts need React 19,
Tailwind and UI peers; the root keeps React >=18 without those optional peers.
See [reader UI setup and migration](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/reader-mixer.md#reader-ui-setup-and-400-migration)
for the exact vendored artifact, dependencies, stylesheet imports and tokens.

The reader mixer includes layer availability, atmosphere auditions, sleep timers,
music rests, idle pause, automatic loudness leveling and a ghost audio note.
The master now mutes the soundtrack while Voice stays independent. Old preference
versions 1/2 migrate to version 3; old master-off saves keep Voice off to preserve
silence. Auto now uses Web Audio with leveling enabled, including a safety limiter.
Presets keep their existing values. This version is prepared here; npm publishing
is an owner action. The [reader mixer guide](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/reader-mixer.md)
covers host APIs, measurement, migration and required desktop/iPhone checks.

### Use it in React

Import from the package root and import the stylesheet once in the host
application. One `AudioSessionProvider` owns the audio element and queue; any
controls inside it read and drive that session:

```tsx
import { AudioSessionProvider, useAudioSession, type Track } from "@seihouse/audio-player"
import "@seihouse/audio-player/styles.css"

const tracks: Track[] = [
  {
    id: "demo-track",
    title: "Demo Track",
    artist: "SEIHouse",
    audioFile: "https://example.com/audio/demo-track.mp3",
    artwork: "https://example.com/art/demo-cover.jpg",
  },
]

function Controls() {
  const session = useAudioSession()
  return (
    <button type="button" onClick={session.toggle}>
      {session.isPlaying ? "Pause" : "Play"} {session.currentTrack?.title}
    </button>
  )
}

export function PlayerExample() {
  return (
    <AudioSessionProvider initialQueue={tracks}>
      <Controls />
    </AudioSessionProvider>
  )
}
```

A track needs `title`, `artist`, and either `audioFile` or `sources`. Use a
stable `id` whenever possible so the player can reliably distinguish tracks.

### Managed offline or private sources

`useAudioPlayer` and `AudioSessionProvider` accept an optional
`sourceResolver`. It runs before the active URL reaches the playback backend and
receives the declared `TrackSource` plus an `AbortSignal`. Return a URL string,
or return `{ url, release }` when the URL owns a resource such as an object URL:

```tsx
<AudioSessionProvider
  initialQueue={tracks}
  sourceResolver={async (source, signal) => {
    const blob = await narrationStore.get(source.url, { signal })
    const url = URL.createObjectURL(blob)
    return { url, release: () => URL.revokeObjectURL(url) }
  }}
>
  {children}
</AudioSessionProvider>
```

Changing sources aborts stale work, and the player releases managed results on
fallback, replacement, unload, and unmount. Preloading intentionally bypasses
the resolver and warms declared URLs only; resolver-owned resources are acquired
only for the active playback source. Automix and waveform pre-analysis keep
their existing declared-URL behavior.

---

## Public API and integration boundaries

Use the root entry (`@seihouse/audio-player`) and its stylesheet
(`@seihouse/audio-player/styles.css`) for the core player. Reader settings use
`@seihouse/audio-player/reader-ui` and
`@seihouse/audio-player/reader-ui/styles.css`, with the React 19/Tailwind setup
described above. Do not deep-import files from `src/` or
`dist/`; those paths are implementation details and are not package exports.

[The public API map](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/public-api.md)
is the canonical map of playback, sessions, skins, plugins, cues, narrative
engines, diagnostics, workspaces, agents, Automix, and advanced utilities. It
links each family to its focused guide and identifies the appropriate entry
point for a new integration.

---

## Planned direction

This repo is still in active development. Planned and ongoing directions include:

- One new player face, designed from scratch, with its variations (compact bar, card, library row) as settings on that one face rather than separate players.
- More robust shared session state: one audio source behind every face.
- Improved waveform/scrubber behavior.
- SEA Portal and tap-card integration.
- Arc Notes-aware playback.
- Vault Radio station mode.
- Automix-lite refinements.
- Animated album/hero support.
- Expanded metadata and lyric display modes.
- Better mobile-first playback recovery and touch behavior.
- Future artist-facing embed options once the project reaches a stable public shape.

---

## Architecture overview

Primary source locations:

- Public package entry point: `src/audio-player/index.ts`
- Narrator face: `src/audio-player/skins/NarrativeFace.tsx`
- Archived v4 faces and Workshop tools (not built or published): `archive/faces-v4/`
- Hook / audio engine: `src/audio-player/useAudioPlayer.ts`
- Development Workshop (demo only, never published): `src/demo/main.tsx`, with the
  home, routing, and card catalog in `src/demo/workshop/` and one workspace per
  piece in `src/demo/workspaces/`
- Demo styling: `src/demo/audio-player-lab.css` (shared lab styles) and
  `src/demo/workshop/workshop.css` (Workshop chrome)

The intended architecture is:

```text
Audio engine / session state
        ↓
Reusable player logic
        ↓
One player face (with variations) + the narrator face
        ↓
SEA Portal, Vault, Arc Notes, Vault Radio, artist pages, and future SEA apps
```

This allows SEIHouse to keep the playback behavior consistent while designing different visual experiences for different contexts.

---

## Playback modes

`AudioSessionProvider` (and `useAudioPlayer`) support sequential playback by default plus richer playlist controls:

- `shuffle` — starts playlist mode with a shuffled playback order while keeping the active track anchored.
- `repeatMode="off"` — stops advancing at the end of the current playback order.
- `repeatMode="all"` — wraps from the end of the playback order back to the beginning.
- `repeatMode="one"` — loops the active track without advancing.
- `loop` — legacy `useAudioPlayer` option for single-source playback; it loops the one source.

---

## Automix

**Automix** is an opt-in transition system for smoother playlist movement. It is
a single plugin (`createAutomixPlugin()`) with automatic fallback: it crossfades
between tracks and, when per-track BPM/beat/energy analysis is confident, steers
fade timing and length from that metadata — otherwise every transition degrades
gracefully to **light mode** (a conservative, silence-trimmed equal-power fade).

The built-in light-mode crossfade is also available without the plugin via the
`automix` prop on `AudioSessionProvider`, and can be toggled programmatically
through `SessionEngine.toggleAutomix()`.

With Automix off, normal playback behavior is unchanged.

See the [Automix guide](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/automix.md)
for details, fallbacks, and known limits.

---

## Agent Scout audio analysis

Agent Scout analyzes the active audio before it asks the language model for a
review. The browser downloads and decodes the resolved track source, then
extracts sample peak and RMS levels, crest factor, RMS-window range, clipping
and silence ratios, stereo correlation, a compact waveform envelope, duration,
channel/sample-rate data, BPM confidence, and energy. If the audio cannot be
decoded, Scout stops instead of substituting metadata-only sonic feedback.

The audio file and its URL are not sent to the agent endpoint. Only the bounded
measurement report, track metadata, lyrics, and chat messages are posted to the
same-origin `/api/agent-scout` function. That function owns the OpenRouter key,
model presets, prompt, input validation, and upstream call. Its request limit is
enforced by Vercel Firewall rather than process-local function memory.

Copy `.env.example` to `.env.local` and set `OPENROUTER_API_KEY` in the server
environment. Never use a `VITE_` prefix for this credential because Vite
variables are browser-visible. The optional preset overrides are also
server-only:

- `OPENROUTER_PRESET_DEMO_SCOUT`
- `OPENROUTER_PRESET_STUDIO_SCOUT`
- `OPENROUTER_PRESET_MEMOIR`

Before enabling Scout on Vercel, publish a WAF rate-limit rule whose
`@vercel/firewall` ID is `agent-scout`: use a fixed 60-second window, allow six
requests per source IP, and return 429 after the limit. The function fails
closed with 503 if that rule is missing or the shared limiter is unavailable.
See [Vercel's Rate Limiting SDK setup](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting-sdk).

Use `vercel dev` when exercising the complete local Scout flow; the plain Vite
development server does not execute files in `api/`. Installed-package hosts
must provide the same-origin `/api/agent-scout` server boundary and keep their
provider credentials outside the browser bundle.

---

## Playback resilience & Media Session API

Details on error recovery, retry flow, autoplay-blocked handling, token-based
stale-callback protection, and the Media Session API integration (lock-screen
metadata, hardware media keys) are in the
[playback resilience and Media Session guide](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/playback-resilience-and-media-session.md).

---

## Browser / mobile quality matrix

The officially supported browser and mobile behavior is documented in the
[browser and mobile quality matrix](https://github.com/SENSEIDUKES/AUDIO-PLAYER/blob/main/docs/browser-mobile-quality-matrix.md).

Use it to verify:

- autoplay-blocked recovery,
- iOS volume limitations,
- pointer/touch scrubbing,
- reduced-motion behavior,
- playlist shuffle/repeat modes,
- and preview smoke coverage before merging player changes.

---

## Local development

### Prerequisites

- Node.js `^20.19.0` or `>=22.12.0` required by Vite 8.
- npm.
- Use the committed `package-lock.json` for reproducible installs.

### Setup

From the repository root:

```bash
npm ci
npm run build
npm run preview
```

Open the printed Vite preview URL to inspect the production build. The preview script binds to `0.0.0.0` so browser-based preview tools and remote containers can reach it.

### Available scripts

- `npm run dev` — start the Vite dev server on `0.0.0.0`.
- `npm run typecheck` — run TypeScript without emitting files.
- `npm run build` — type-check and build the production demo into `dist/`.
- `npm run build:lib` — build the package version for installing into other apps.
- `npm run test:package` — pack and install the library in a clean consumer, then verify its CommonJS entry and Automix worker asset.
- `npm run preview` — serve the built `dist/` output with Vite preview.
- `npm run preview:smoke` — start Vite preview on `127.0.0.1:4173`, fetch the demo page, and verify referenced built assets return HTTP 200.
- `npm test` — run type-checking, unit and installed-package tests, the production build, and the preview smoke test.

---

## Documentation checks

Run `npm run test:docs` to verify the canonical repository metadata, public API
map, supported consumer imports, local Markdown links, and the type-checked
consumer example.

## Development status and demo

This project is currently in active internal development. The repository does
not designate a hosted demo URL; the canonical demonstration surface is the
local development Workshop:

```bash
npm run dev
```

The Workshop home has four categories: **Players** (the individual faces, plus
**New Face**, a blank surface for assembling your own from the package's pieces),
**Systems** (playback, sessions, menus, queue, Automix, cues, and other
underlying behavior), **Customization** (plugins, themes, presets, scrubbers,
waveforms, visuals, and other interchangeable pieces), and **Testing Lab**.
Each card opens one workspace with a live view, its controls, and an honest
list of what works and what is still a placeholder. Every workspace has its own
link (for example `?workspace=automix`), and leaving a workspace stops its
audio. The Testing Lab's Mix & Match workspace places players inside an app
shell, marketplace, reader, and other contexts at real viewport sizes, and runs
the mobile, error, stress, and playback checks; a New Face composition can be
placed there too. The earlier Showcase and Surfaces pages remain available
there as a fixture. The Workshop uses the package only through its public
entry, so it never changes what is published.

The repository should be treated as an evolving SEIHouse infrastructure
component, not a finished public package. APIs, file structure, player
surfaces, and internal playback behavior may change as the player is refined
for SEA Portal, Vault, Arc Notes, Vault Radio, and other SEIHouse use cases.

---

## License / usage restrictions

This repository is **not open source at this time**.

The code, documentation, designs, styles, demos, audio-player logic, and related materials are proprietary to **SEIHouse Productions LLC / SEIHOUSE** unless a separate written agreement says otherwise.

Public visibility, private review access, or repository access does **not** grant permission to copy, reuse, redistribute, modify, publish, sell, host, embed, repackage, or create derivative works from any part of this project.

All rights are reserved. See [`LICENSE`](./LICENSE) for the full proprietary license terms before using any code from this repository.

### Future licensing intent

The current all-rights-reserved status exists because the player is still being shaped as part of the larger SEIHouse ecosystem.

Once the project reaches a stable release stage, SEIHouse may introduce a more open license or source-available model so other artists, builders, or music projects can use the player while preserving proper attribution, authorship, and SEIHouse ecosystem identity.

Until a new license is published, no usage rights are granted.

---

## Attribution

Created by **SEIHouse Productions LLC**.

Built for the **SEA expanded music ecosystem** by **SENSEI / SEIHouse**.

### 2026-10-10 — Reader soundtrack master fader

Reader Mixer adds an independent 0–100% Master volume slider and setMasterLevel(level). Saved masterLevel defaults to 1 for older preferences, scales Soundscapes, Atmosphere and Sound Cues, and leaves the layer balance and Master switch unchanged. Voice retains its existing independent control. At zero the switch remains on; hosts can keep the Reader note visible. Physical iPhone listening remains to be verified: check gain on music, atmosphere and cues, zero then restore, Master off/on, background playback, and device-volume fallback.

### 2026-10-10 — Independent floating-note mute

ReaderMixerNote supports opt-in muteMode=soundtrack-mute. Tapping sets masterMuted without changing masterEnabled or masterLevel; unmuting restores the retained level. At zero, setMasterMuted(false) restores the saved last nonzero masterRestoreLevel, including after preferences reload; older preferences default to 100% when no earlier level exists. Changing Master volume clears the tap mute and leaves the enable switch untouched, including at zero. Legacy note consumers retain their existing master-switch mode. Hosts own the mini slider presentation through the note hold callback and use setMasterLevel for the same state as the Settings Master fader.
