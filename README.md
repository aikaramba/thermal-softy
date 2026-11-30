# Thermal Studio

Cross-platform (macOS / Windows / Linux) replacement for the Windows-only
*Uncooled Infrared Camera Application* used with Guide uncooled thermal camera modules.
Electron + TypeScript + React.

## Supported cameras

| Camera | USB id | Video | Commands |
|---|---|---|---|
| "InfraredCamera" | `04b4:f8f8` | UVC (via ffmpeg) | CDC serial, 115200 8N1 |
| "Mars" | `04b4:f7f7` (older: `0525:a4a0`) | bulk endpoint `0x81` (libusb) | bulk `0x02` / `0x83` |

macOS and Linux need no driver. On Windows the Mars camera needs the WinUSB driver.

## Develop

```bash
cd app
npm install
npm run dev        # run the app
npm test           # protocol, translated-logic and algorithm tests
npm run dist       # build installers for this OS
```

## How the port works

The original app's behaviour is reproduced from its own code rather than rewritten by hand:

- `reverse/tools/` — generators that read the decompiled original (kept locally, not in this repo)
  and emit `app/src/shared/*.generated.*`: the command table, screens, readback rules,
  translated setter / button / event logic, and the algorithm debug windows.
- `app/src/renderer/src/state/overrides.ts` — hand-written ports where the original depends on
  things the generators cannot translate.
- `PORTING-STATUS.md` — what is ported and what is left (`npm run coverage`).
- `FEATURES.md` — feature checklist per original screen.

Interface languages: English and Ukrainian.
