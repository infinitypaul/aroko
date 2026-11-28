# macOS notification binary (legacy / opt-in only)

**S24-3B:** Default Aroko delivery on macOS uses native `osascript`
(`display notification`) and does **not** launch this binary.

This folder still ships `terminal-notifier.app` based on MIT
[julienXX/terminal-notifier](https://github.com/julienXX/terminal-notifier) **3.0.0**,
historically rebranded as **PairMesh** (`com.pairmesh.notifier`).

## Why it is not the default

The bundled app is **adhoc-signed** (`Signature=adhoc`, no Team ID, not notarized).
After `npm install -g @arokodev/cli`, Gatekeeper may warn or block when Aroko
executes it — even when Homebrew `terminal-notifier` is absent.

Do **not**:

- Disable Gatekeeper
- Clear quarantine attributes as a “fix”
- Ask users to manually trust this binary for normal usage
- Require Homebrew for notifications

## Opt-in (diagnostic / Developer ID builds only)

```bash
export AROKO_USE_BUNDLED_MAC_NOTIFIER=1
```

Only use this when you control a properly signed/notarized notifier build.

## Cross-platform

| Platform | Default delivery |
| --- | --- |
| macOS | `osascript` (no click deep-link; use Control Center / `aroko open`) |
| Linux | `notify-send` |
| Windows | not implemented (`none`) |

Notification failure never interrupts collaboration.
