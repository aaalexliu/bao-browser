# macOS grants

This folder uses nothing else in `desktop/src`.

## Permissions, `mac-permissions.ts`

[What Bao asks permission for](../../../docs/permissions.md) covers the grants.

- The window runs in a copy of Bao that answers to macOS for itself, so macOS asks about Bao and not about the app that started it.
- When a window is already open, the new process prints one line and exits. `PERMISSION_ALREADY_OPEN` must match `kAlreadyOpen` in `desktop/packaging/macos/bao-permissions.m` word for word.
- With a grant named, as the welcome tour does, only that grant's System Settings pane and its drag guide open.
- The tour also names where its Allow button is in Bao's window (`--from`). The guide's process finds that window on screen itself, and flies Bao's icon from the button into the drag guide. The Files & Folders guide has no icon to land on, so nothing flies there, and nothing flies with Reduce Motion on.
