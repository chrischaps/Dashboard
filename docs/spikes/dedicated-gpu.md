# Spike #234: can Signal run on the dedicated GPU, and should it?

2026-11-01 · WebView2 156.0.4314.58 · Windows 11 · Lenovo Legion 83KY: Intel Graphics (0x7D67) and
RTX 5070 Laptop · built on main with #232 and #233 merged. The harness and raw results are in
[`dedicated-gpu/`](dedicated-gpu/). Nothing here ships in the product.

## Verdict

**It can. It shouldn't, at least not by default.** Adding `--force_high_performance_gpu` to the
window's browser arguments moves Signal to the RTX 5070, and so does a Windows graphics preference
set on the WebView2 runtime. A preference set on Signal's own exe does nothing.

The move makes Signal's number in Task Manager smaller without saving energy. While the Field
moves, Intel's graphics domain draws about **0.3 W** for Signal, and the RTX draws about **2.9 W
more** than it does idle, roughly ten times as much. That compares against a card that was already
awake. If the card would otherwise be asleep, Signal would also be paying its 4.5 W idle draw.

Tickets a and b took the part worth taking: hidden Signal costs 0.00% on either GPU, and a still
Field costs about half a percent. Only moving traces still cost anything, and they are cheap on
Intel. The panel is also wired to Intel, so every RTX frame has to be copied back to it anyway.

**Recommendation: leave Signal on Intel.** Build the opt-in setting ([#239](https://github.com/chrischaps/Dashboard/issues/239)) only if Chris wants
one. It is worth having when Intel is saturated by something else and he is on mains power.

## The routes

One launch each. The renderer string comes from the running WebView2 over DevTools, and the
utilisation from the `GPU Engine` counters, filtered to Signal's process tree.

| Route | Renders on | Intel 3D | RTX 3D |
| --- | --- | --- | --- |
| Default | **Intel** | 13.5% | 0% |
| `--force_high_performance_gpu` on `additional_browser_args` | **RTX 5070** | 3.3% | 2.1% |
| Windows preference, high performance, on Signal's exe | **Intel** (no effect) | 13.9% | 0% |
| Windows preference, high performance, on `…\156.0.4314.58\msedgewebview2.exe` | **RTX 5070** | 0% | 8.6% |
| Flag, plus a Windows preference of power saving on `msedgewebview2.exe` | **Intel** (Windows wins) | 13.2% | 0% |

Each row is a single 12-second sample, so read these as which GPU, not how much. Further browser
arguments, from [`data/flags.jsonl`](dedicated-gpu/data/flags.jsonl):

| Argument | Renders on |
| --- | --- |
| `--force_high_performance_gpu` (in the GPU process's own command line) | RTX 5070 |
| `--force-high-performance-gpu` | RTX 5070 |
| `--force_low_power_gpu` | Intel |
| `--use-adapter-luid=0,78999` (decimal) | RTX 5070 |
| `--use-adapter-luid=0,13397` (hex) | Intel: silently ignored |
| `--use-adapter-luid=0,0x13397` | **`Disabled`**: GL off altogether |

### What each route means for shipping

- **The flag is the only route Signal could own.** It applies to Signal alone, needs no registry
  write and takes effect at launch, so it suits a setting. `additional_browser_args` *replaces*
  wry's defaults (`wry-0.57.1/src/webview2/mod.rs:308`), so a build that sets it must repeat
  `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`. WebView2 also keeps one set of
  arguments per user-data folder, so changing the setting needs a full restart of Signal.
- **The Windows preference is the wrong tool.**
  - The GPU process is `msedgewebview2.exe`, so a preference on `Signal.exe` can't reach it. The
    exe tested here was the spike's `signal-desktop.exe`, in the same position.
  - The preference is keyed only on the runtime's path, and nothing ties that path to Signal.
    Windows Search runs on the same runtime on this machine, so any WebView2 app launched from that
    folder is affected too. That follows from the key; I didn't test another app.
  - The path has the version in it. The runtime updated itself during this session: Search was on
    `156.0.4314.50` when I started, while Signal launched from `156.0.4314.58`, a folder created
    that morning. So a preference should stop applying at the next update, and an NSIS step or a
    first-run write wouldn't help. I didn't watch an update happen with a preference set.
- **`--use-adapter-luid` isn't worth it.** LUIDs change across boots, so the shell would have to
  enumerate adapters at each launch, and one malformed value turns GL off.

## What it costs

Same seeded Field throughout: ten projects, nine working sessions, six links (`seed.mts`), on a
`--fake` signald, in a real WebView2 at 1440×900. The two arms alternated. Rounds 1 and 2 are
averaged below, 9 to 10 samples per segment after 15 s of settling, all at 60 fps.

| Signal's window | On Intel: Intel 3D | On Intel: card | On RTX: Intel 3D | On RTX: RTX 3D | On RTX: card |
| --- | --- | --- | --- | --- | --- |
| No Signal running | – | **4.54 W** | – | – | – |
| Field, moving | 13.3–19.2% | 4.45 W | 3.5–4.0% | 2.4% | **7.37 W** |
| Field, still | 0.3–0.6% | 4.38 W | 0.2% | 0.1% | **5.55 W** |
| Hidden to tray | 0.00% | 4.52 W | 0.00% | 0.00–0.01% | 4.55 W |

Card watts are `nvidia-smi`, on a card that stayed awake through these rounds for reasons of its
own. While the Field moves it reports 27–30% utilisation, and its copy engine sat at 27% in round 1.
That copy traffic fits the frames crossing to the panel, though I didn't trace it further.

Intel's side is RAPL's graphics domain (PP1), readable only when nothing else was using Intel:
**0.28 W** with the Field moving, 0.01 W still, 0.00 W hidden (round 2). I'm taking PP1 to be
Intel's graphics rail because it tracks that way here; it may not count everything the GPU pulls,
such as memory traffic.

### Why percentages don't compare

Utilisation measures time busy at whatever clock the GPU is running, not work done:

- The same Field on Intel reads **21.5%** with Intel quiet and **8.9%** with Chrome keeping Intel
  busy (`cause.jsonl`), probably because a busy GPU runs at a higher clock. So the 13.3–19.2% range
  in the table is one workload.
- A drop from 19% to 4% looks like a saving, yet the watts above go the other way.

### Against tickets a and b

| Field on Intel, moving | Before #233 | After #233 | On RTX |
| --- | --- | --- | --- |
| Intel 3D, Chrome busy on Intel (round 1) | 13.0% | 13.3% | 4.0% |
| Intel 3D, Intel quiet (round 2) | 21.1% | 19.2% | not measured quiet |
| Intel's graphics domain, Intel quiet (round 2) | 0.27 W | 0.28 W | – |

One round each, so #233's own alternating measurement ([#237](https://github.com/chrischaps/Dashboard/pull/237))
remains the better figure for it. Hidden fell from 3.6% to 0.00% in #232 and stays there on both GPUs.

## What I couldn't measure

- **Does Signal on the RTX stop a sleeping card from sleeping? [H]** This was the main worry in the
  ticket, and it's still open. A read through PnP (`DEVPKEY_Device_PowerData`, which doesn't wake
  the card) showed **D3** at the start of the session, on battery, with Warp and Notepad holding
  contexts on it. Then the laptop was plugged in and the card stayed in **D0** through every round,
  and through the wait below, including stretches with nothing of mine on it. Whether mains power or
  another client held it up, I can't say. `wake.ps1` waits for D3 and then logs the D-state each
  second through both arms. It waited, the card never slept, and the system stopped it for low memory.
  Moving traces at 60 fps on the card can hardly let it sleep, but that's reasoning, not a reading.
- **Whole-machine power, battery life and fan noise.** Only the start of the session was on battery
  (about 48–51 W under other load), and the mains-powered rounds have no discharge reading.
  Package power swung between 30 and 63 W with other work. I'd expect no audible change from 3 W,
  but I didn't measure it.
- **Task Manager's own window. [H]** I read the `GPU Engine` performance counters that its GPU
  column is built from, split by process and adapter. The open Task Manager is elevated and was
  covered by Chris's work, so I didn't capture it. To check it by hand: quit Signal from the tray,
  add the `GPU engine` column on the Details tab, and look at `msedgewebview2.exe` under Signal.
- **Other machines.** Windows chooses per machine, and this panel is wired to Intel (`QueryDisplayConfig`).
  A machine with the panel on the dedicated GPU, or in dGPU-only MUX mode, is a different case.

## An open question: 165 fps

At 13:48:28 a `love.exe` window titled Fishbowl started on the RTX. The last Field probe before it
read 60 fps; the probes while it ran read **170 and 161 fps**, against a panel reporting 60 Hz, and
Signal's Intel share reached **39.8%**, or **45.3%** on the pre-#233 bundle. Once Fishbowl had gone,
the Field read 60 fps again.

That 45% is close to the "about half my integrated GPU" that started this work, so it may be part
of the answer. But the cause isn't established. A scratch LÖVE window on the same GPU, vsync on or
off, left the Field at 60 fps across two rounds (`cause.jsonl`). I didn't launch Fishbowl myself.
Round 3 was left out of the tables above for this reason.

It also corrects an earlier explanation. #236 said this machine showed a small figure *because* it
has a dedicated GPU. By default Signal renders on Intel here, so this machine is the integrated case.

## Method notes

- The patched shell is a copy of `apps/desktop/src-tauri` with its own identifier
  (`dev.chaps.signal.spike234`, so its own lock and profile) and
  `.additional_browser_args(&std::env::var("SPIKE_BROWSER_ARGS")…)` after `.visible(!hidden)`.
- Run `signald --fake --port 4421` with `SIGNAL_HOME` set to a scratch folder, and set `SPIKE_DIR`
  to the folder holding the shell's `target\`. The adapter LUIDs at the top of `lib.ps1` change each
  boot. The WebView2 profile is deleted for each launch, because a cached bundle has misled earlier
  measurements, and each row in `data/rounds.jsonl` records the stylesheet it loaded.
- The spike window stayed topmost without taking focus while measuring, since a covered window stops
  drawing.
- **A bug that reversed the answer.** The first flag run said the flag did nothing. The harness had a
  PowerShell parameter named `$Args`, which is an automatic variable, so no argument reached the
  browser. Reading the GPU process's real command line showed it; the void runs are not in `data/`.
- Two counter samples returned absurd values (about 10^13). They show as `treeCopyNv` in round 2 and
  `sysN` in `cause.jsonl`, and neither is used here.
- Every registry value the route test added was removed (`registry unchanged: True`), and only a
  preference for `flint-player.exe` remains, which was there before.
