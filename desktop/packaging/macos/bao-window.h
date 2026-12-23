#ifndef BAO_WINDOW_H
#define BAO_WINDOW_H

typedef enum {
  BAO_STARTED,
  /* Already told the person why. */
  BAO_NOT_STARTED,
  BAO_OPEN_ELSEWHERE,
} BaoStart;

typedef struct {
  char url[160];
  /* Set as soon as Node runs, so quitting while Bao starts stops it too. 0 when there is none. */
  volatile int pid;
} BaoServer;

/* Main thread. Opens the window on "Setting up Bao", runs start on a thread of its own, then shows the
 * page start named. Stops Node when Bao quits. Returns the process's exit code. */
int bao_window_run(BaoStart (*start)(BaoServer *server));

#endif
