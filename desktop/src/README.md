# Bao's code

Each folder has its own README. A folder uses only folders below it, and `npm run deslop` fails on a circle.

```
app           window, server, bao command, doctor
mcp           tools, cards, run view
engines       agent_browser commands and the run they record
profiles      which Chrome and profile      extension     Running Chrome relay
login-import  one site's login, from asking to checking
cdp-live      the owner's running Chrome
chrome        where Chrome is, starting and stopping it
cdp           Chrome's debugging protocol   cookies       a profile's cookies and site storage
recording     the files of a run's steps    v1            the Library
```

## The Library home, `home.ts`

- A `split` notice names a second library that holds data. A `fallback` notice names the empty folder Bao skipped.
- `library-home.cjs` sits next to `home.js` in the app. In a checkout, `desktop/dist/desktop/src` reads it from `desktop/src`.
- `lastUpdated` is null when the files went away while Bao looked.
