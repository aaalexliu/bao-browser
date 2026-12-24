# Bao's code

Each folder has its own README. A folder imports only from folders below it, types included. `npm run deslop` fails on a circle, but does not see a type written as `import("...")`, so import types at the top of the file. `cdp-live` also starts `app/cli.js` as a process of its own, by path.

```
app           window, server, bao command, doctor
mcp           tools, cards, run view
engines       agent_browser commands and the run they record
profiles      which Chrome and profile      extension     Running Chrome relay
login-import  one site's login, from asking to checking
cdp-live      the owner's running Chrome
chrome        where Chrome is, how it starts    proxy     the Mac helper, and bao mcp-ax
cdp           Chrome's debugging protocol   cookies       a profile's cookies and site storage
recording     the files of a run's steps    v1            the Library
home          Bao's folders and its app     mac           macOS grants
```
