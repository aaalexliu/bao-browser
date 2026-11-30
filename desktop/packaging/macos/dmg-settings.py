# dmgbuild settings for Bao.dmg. make-dmg.sh passes -D app=<Bao.app> -D background=<bg.tiff>.
# dmgbuild writes the window layout into the image's .DS_Store itself, so no Finder or AppleScript runs.
# The icon spots must match dmg-background.swift.
import os.path

app = defines["app"]  # noqa: F821 - dmgbuild provides defines
format = "UDZO"
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}
background = defines["background"]  # noqa: F821
window_rect = ((200, 160), (660, 400))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
arrange_by = None
icon_size = 112
text_size = 13
icon_locations = {
    os.path.basename(app): (170, 190),
    "Applications": (490, 190),
}
