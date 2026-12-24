# Where Bao keeps things on this machine

The Library folder, the installed app's bundle, and the short folders for Unix sockets. This folder uses nothing else in `desktop/src`.

## The Library home, `home.ts`

- A `split` notice names a second library that holds data. A `fallback` notice names the empty folder Bao skipped.
- `stage-runtime.sh` puts `library-home.cjs` and `print-home.cjs` in the app's `bao/src`, one folder above `home.js`, because the Mac launcher starts `print-home.cjs` there. In a checkout, the build reads them from `desktop/src/home`.
- `lastUpdated` is null when the files went away while Bao looked.
