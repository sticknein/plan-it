# Plan-It

A live solar system of your Claude Code sessions. Your coordinator agent burns at
the center as a fiery sun; every subagent it spawns becomes a planet on a Keplerian
orbit around it, fed by a plasma stream that surges when messages flow. Subagents
of subagents settle in as moons around their parent planet. Click the sun or any
planet to follow its dialogue in the feed and re-scope the instrument panels to
it.

Built with Electron + Three.js. **Zero setup**: it watches `~/.claude/projects`
and detects local Claude Code sessions automatically — no hooks, no config. No
cloud, no accounts — everything runs on localhost.

## Quick start

**Just want to use it?** Grab the `.dmg` for your Mac from the
[Releases](../../releases) page — `arm64` for Apple Silicon, `x64` for Intel —
drag Plan-It to Applications, then
**right-click → Open** the first time (the app is unsigned, so macOS asks once —
see [Sharing it](#sharing-it) if it puts up a fight). Start a Claude Code
session anywhere on your machine and watch it appear.

**Hacking on it?**

```bash
cd plan-it
npm install
npm start        # opens the Mac app window
npm run dist     # builds the shareable .dmg / .zip into dist/
npm test         # server tests (plain Node, no Electron needed)
npm run lint
```

Press **Run demo flight** to see the whole thing animate without a live session.

## The scene

Rendered as photoreal as procedural assets allow — ACES tone mapping, and
every texture generated on canvas at load (no external assets):

- **The sun (coordinator)** — a custom shader with fbm-noise granulation that
  boils in real time, limb darkening at the rim, and three breathing corona
  layers. It brightens whenever the coordinator is working.
- **Planets (subagents)** — each new subagent forms as a terran, gas-giant,
  rocky, or ice world with its own procedurally generated surface (continents
  and polar caps, banded storms, craters, ice cracks), an atmosphere rim,
  slight axial tilt, and a Keplerian orbit — inner planets hustle, outer ones
  crawl. Terran worlds get a drifting cloud layer; some gas giants get rings.
  A plasma stream runs from the sun to each planet and surges when messages
  flow. Retired subagents go cold and grey but keep orbiting.
- **Moons (nested subagents)** — when a subagent spawns its own subagents,
  those form as moons orbiting the parent planet, with their own streams.
- **Shooting star (needs your input)** — when a session finishes its turn or
  blocks on a permission prompt, a shooting star streaks in from the right and
  detonates on that session's button in the rail, selecting it for you.
- **Selected subagent** — the world you pick wears a soft teal halo, and the
  saucer drops in from deep space to orbit it as an escort until you look
  somewhere else.
- **Deep space** — two grinding asteroid belts (thousands of instanced,
  individually deformed rocks), a milky-way band, three distant spiral
  galaxies… and if you watch the far background long enough, you may spot a
  tiny saucer with blinking lights going about its business.

## Ship console

The left rail is a live instrument cluster. It follows the selection: with the
sun (or the **all** chip) selected it reads the whole session, and picking a
planet or moon re-scopes every panel to that one subagent.

Session scope:

- **CTX RESERVE** — context-window pressure as a fuel gauge (green → amber →
  red as it fills), from the latest transcript usage, with a white tick marking
  the high-water mark since the last compaction, plus cumulative input / output
  / cache-read / cache-write token counters for the selected session. A
  compacted session also reports how many times it compacted and how many
  tokens that discarded.

  The denominator is the real context window, resolved from the `model` in your
  settings (`opus[1m]` → 1M) or from a reading too wide for a standard window;
  set `PLANIT_CONTEXT_WINDOW` to state it outright. When nothing says which
  window is in play, the gauge assumes 200k and marks the number with a `?`
  rather than pretending to know.
- **CTX HISTORY · SESSION** — context over time for the coordinator, with every
  subagent's curve drawn faintly behind it on the same clock, so one glance
  compares how much window each slice of work demanded.
- **SYSTEMS** — model, reasoning effort, permission mode, git branch, and
  Claude Code version.
- **OPS** — turns, messages, thinking blocks, tool calls (with the top tools
  and the last tool's duration), fleet count (live/total subagents), uptime,
  and a two-minute activity sparkline.

Subagent scope (the panels a planet swaps in):

- **CTX RESERVE · SUBAGENT** — that agent's own context window and token spend,
  read from its own transcript rather than the session's.
- **CTX HISTORY · SUBAGENT** — how that agent's context grew over its life. A
  curve that ramps hard and plateaus near the window says the slice of work was
  too wide for one agent; a low flat line says the boundary could have held
  more. This is the panel for tuning where you split work up.
- **SUBAGENT** — agent type, the task title the coordinator gave it, whether
  it's still live or has returned, its parent, its model, and its world type.
- **OPS · SUBAGENT** — its messages, thinking blocks, tool calls (with its own
  top tools and last tool), how many moons it spawned, how long it has been
  running, its share of the session's total token spend, and its own sparkline.

Below both scopes:

- **USAGE · CLAUDE ACCOUNT** — your real Claude account rate-limit meters (5 hr /
  7 day, with reset times), read from the same OAuth endpoint Claude Code's
  `/usage` command hits, using Claude Code's own token from the Keychain. That
  endpoint isn't a documented public API, so a change on Anthropic's side can
  break it. Until the first real meters arrive, the panel reads
  **USAGE · ESTIMATED (LOCAL)** and shows machine-wide token totals over rolling
  5-hour, 24-hour, and 7-day windows, aggregated from every transcript on disk
  and measured against the budgets in `USAGE_BUDGETS` (`renderer/app.js`).
  Once real meters land they stay: a failed refresh keeps the last-known-good
  numbers rather than reverting to estimates, and the local scan stops.

## How it works

```
~/.claude/projects/**/*.jsonl ──(watcher + tail)──▶ server.js (:4477) ──WebSocket──▶ Three.js scene
Claude Code HTTP hooks (optional) ──POST /event───▶      │
                                                          └── usage scan → rolling 5h/24h/7d totals
```

**Zero-setup discovery.** Claude Code writes every session's transcript to
`~/.claude/projects/<project>/<session-id>.jsonl`, and every subagent's to
`<session-id>/subagents/<agent>.jsonl`. The server watches that tree (with a
full rescan once a minute in case the watcher misses something), tails any file
that's recently active, and synthesizes the lifecycle from
content: a new transcript is a session, a `subagents/` file is a planet, a
`tool_use` block is a tool call, and an assistant message with
`stop_reason: end_turn` means "waiting on you" — which launches the shooting
star. Sessions quiet for 15 minutes are marked ended; sessions with hooks
installed end when Claude Code says so.

**Dialogue is live; instruments are not.** Each tail starts at the file's
current end, so the feed only ever shows new dialogue. Telemetry would be
useless under that rule — most subagents are short and have finished writing
before we ever notice them — so on discovery each transcript is read once to
backfill its instruments: tokens, context (with its high-water mark and the
timestamped growth curve), and a start time taken from the transcript's first
line rather than from when we happened to look.

**Hooks (optional, higher fidelity).** If you also merge `hooks.example.json`
into `~/.claude/settings.json`, those sessions get exact lifecycle events —
including permission-prompt `Notification`s, which can't be inferred from
transcripts — and the server automatically switches off synthesis for them so
nothing double-fires. Hook failures are non-blocking; Claude Code is unaffected
if Plan-It isn't running.

### Attribution notes

Subagent transcripts carry `agentId` on every line, which is how planets map to
bodies in zero-setup mode. With hooks, `agent_type` also names the planet.
Sidechain lines without an agent id fall back to the most recently started
subagent — right for typical fan-out, but it can mislabel when many subagents
write simultaneously. The mapping lives in `emitDialogue()` in `server.js`.

## Sharing it

```bash
npm run dist
```

produces `dist/Plan-It-<version>-arm64.dmg` / `.zip` for Apple Silicon and
`dist/Plan-It-<version>-x64.dmg` / `.zip` for Intel. Each is about half the size
a single universal build would be; send the one that matches the recipient's
Mac.

**What a recipient needs:** macOS, and Claude Code installed — Plan-It renders
their own `~/.claude/projects` transcripts, so a machine that has never run
Claude Code shows an empty sky.

**The unsigned-app ritual.** The build carries no Developer ID, and anything
downloaded from a browser, Slack, or Drive arrives quarantined, so a plain
double-click gets refused. Tell people:

1. Open the `.dmg`, drag Plan-It to Applications.
2. Right-click Plan-It → **Open** → **Open** in the dialog. (On macOS 15+ the
   first attempt may only offer *Done*; then go to **System Settings → Privacy
   & Security**, scroll to the blocked-app notice, and hit **Open Anyway**.)
3. Escape hatch if Gatekeeper is stubborn:
   `xattr -dr com.apple.quarantine /Applications/Plan-It.app`

Sending the `.zip` through a chat app avoids the .dmg mount step; the
quarantine ritual is identical either way.

**First launch also asks for the Keychain.** The usage gauges read Claude
Code's own OAuth token (Keychain item `Claude Code-credentials`) to fetch the
real account meters, so macOS prompts *"security wants to use your confidential
information."* Click **Always Allow** and the gauges go live; **Deny** and
everything still works, just with local token estimates instead of real meters.

**Other ways to hand it over**

- **From source** — `git clone && npm install && npm start`. No Gatekeeper, no
  quarantine, and they get updates with a `git pull`. Best for friends who
  already have Node.
- **GitHub Releases** — push the repo, attach the `.dmg` to a tagged release.
  Same unsigned ritual, but one stable link instead of files in DMs, and
  `dist/` and `node_modules/` stay out of the repo via `.gitignore`.
- **Signed + notarized** — the only way to get a clean double-click. Needs an
  Apple Developer ID ($99/yr), then `"notarize": true` under `build.mac` plus
  `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` in the build
  environment.

### What it touches (worth telling people)

Everything is local. Plan-It reads `~/.claude/projects` (transcripts, which
include session dialogue), reads the Claude Code OAuth token from the Keychain,
and makes exactly one outbound request — `api.anthropic.com/api/oauth/usage`,
once a minute, for the rate-limit meters. Fonts and every other asset ship
with the app. Nothing is uploaded, and there's no account or telemetry. It
writes only to `~/.plan-it/` (the last meters it saw, and an access token).

The local server listens on loopback only. A web page in another tab can't
read the feed or inject events: the WebSocket admits only the desktop window
(which presents the access token from `~/.plan-it/token`), pages this server
served to this machine, and local non-browser clients, and `POST /event`
refuses anything a browser sent. The HTTP server serves only the visualizer's
own files.

## Browser mode (no Electron)

```bash
npm run server
# then open http://localhost:4477
```

Same visualization, same live feed — handy for a second monitor.

## Customize

- **App name & branding** — `package.json`, `main.js`, and the wordmark in
  `renderer/index.html`.
- **Palette / fonts** — CSS variables at the top of `renderer/style.css`
  (`--void`, `--glacier`, `--ember`, `--signal`, `--moon`) and the `C` object
  in `renderer/app.js`.
- **Worlds** — `planetTexture()` in `app.js` generates the surfaces (terran,
  gas, rocky, ice); `makePlanetBody()` sets orbit spacing, sizes, and speeds.
  The sun's surface lives in the shader inside `makeSun()`.
- **Deep sky** — belt density in `makeBelt(...)` calls, galaxy placement in the
  array above them, and the visitor's flight path near the bottom of the
  render loop.
- **Usage budgets** — `USAGE_BUDGETS` in `renderer/app.js`.
- **Ports** — the packaged desktop app runs on **4478**; dev (`npm start` /
  `npm run server`) runs on **4477**, so both can run side by side. Coexisting
  also takes separate Electron user-data dirs, since that's where the
  single-instance lock lives and macOS folds `plan-it` onto `Plan-It` — dev
  therefore runs out of `Plan-It (dev)` (see `main.js`). Defaults live in
  `main.js` (`PORT`); optional hooks post to 4477 per `hooks.example.json` —
  point them at 4478 if you want them to reach the desktop app instead.
- **Stream feel** — `makeStream()` / `updateStream()`: particle count, arc
  height, burst speed.

## Roadmap ideas

- Signed + notarized builds (needs an Apple Developer ID)
- Sound design: a low solar hum, a chime on `SubagentStop`
- Timeline scrubber to replay a session's choreography

## License

MIT — see [LICENSE](LICENSE). The bundled three.js (`renderer/vendor/`) is MIT
and the fonts (`renderer/fonts/`) are under the SIL Open Font License 1.1.
