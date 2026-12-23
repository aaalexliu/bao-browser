#ifndef BAO_PERMISSIONS_H
#define BAO_PERMISSIONS_H

/* seam: 0 real, 1 forced denied, 2 forced allowed.
 * dock: 0 none, 1 Accessibility pane, 2 Files & Folders pane.
 * appearance: 0 system, 1 light, 2 dark.
 * guide: 1 shows only the docked pane and its guide, not the card window. Needs dock.
 * from: "x,y,w,h", the pressed Allow button in points from the top left of Bao's window. Bao's icon flies from
 * there into the drag guide. NULL shows the guide with no flight. */
typedef struct {
  int check;
  int seam;
  int dock;
  int appearance;
  const char *shot;
  int guide;
  const char *from;
} BaoPermissionsOpts;

int bao_permissions_show(const BaoPermissionsOpts *opts);

#endif
