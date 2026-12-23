# Bao's Chrome extension

The extension opens and drives Bao's own tabs in the owner's Chrome through `chrome.debugger`, for the desktop relay. A tab the owner opened is never a Bao tab. [Chrome extension](../docs/extension.md) covers install, the native host and what it can touch.

- An open native port keeps the service worker alive. The popup only says whether that port is open.
- Relay calls are not stored. A lost call fails with its client.
- No relay outlives the native port, so `releaseAll` hands tabs from an earlier one to the owner.

## `src/agent-tabs.ts`

- Each window has one gray Bao group. It sits right after the pinned tabs, so it does not drift as the owner opens tabs at the end.
- Chrome switches the owner to another tab when a group that holds his active tab collapses, so that group stays open.
- A handoff opens the group and holds it open. It never switches the owner's tab or raises his window. `show` takes `front` only when the owner himself asks to see the tab.
- `joining` holds the tabs between `tabs.create` and joining the group, so their first group change is not read as the owner's move.
- `activated` keeps each window's recent active tabs, newest last. When a Bao page opens a tab in front, the owner gets his own tab back.
- A new background tab that never navigated can leave page commands such as `Page.enable` unanswered. One navigation, even to `about:blank`, gives it a live document first.
- Focus emulation keeps a folded page painting, running timers and taking input. Sent to a fresh background `about:blank` tab, it leaves the first navigation stuck, so each page gets it once it commits.
- Ungrouping a group's last tab deletes the group. Closing that tab instead can leave a saved group behind.
- For a link opened from a background tab, `tabs.onCreated` names the owner's active tab as the opener. `webNavigation.onCreatedNavigationTarget` names the real one.
- Cancel on Chrome's debugging bar means the owner stopped Bao, so the tab becomes his. So does a tab he pins or moves out of the group.
