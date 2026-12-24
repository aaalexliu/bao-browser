/* Bao.app entry point. A real executable, not a shell script.
 * Starts the local Node server and shows the UI in a native WebKit window.
 * Task browsers launch only when a session or run needs one.
 *
 * Node is Resources/node/bin/node when the build bundles one, else the one
 * already on this Mac. See bao-launch.h. */

#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <sys/stat.h>
#include <unistd.h>
#include "bao-launch.h"
#include "bao-notify.h"
#include "bao-run-node.h"
#include "bao-window.h"

static const char kNeedNodeTitle[] = "Bao needs Node.js";
static const char kNeedNodeBody[] =
    "Install Node.js 24 or newer, then open Bao again.\n\n"
    "https://nodejs.org\n\n"
    "Or in Terminal: brew install node@24";
static const char kOpenTitle[] = "Bao could not open";
static const char kOpenBody[] =
    "Bao could not open its window. Quit Bao from the Dock if it is already running, then open Bao again.";
static const char kAlreadyTitle[] = "Bao is already open";
static const char kAlreadyBody[] = "Switch to the Bao window.";
static const char kNeedChromeTitle[] = "Bao needs Google Chrome";
static const char kNeedChromeBody[] =
    "Bao runs every task in Google Chrome. Install Google Chrome, then open Bao again.\n\n"
    "https://www.google.com/chrome";
/* The installed Chrome that desktop/src/chrome/launch.ts starts. A test builds with its own path. */
#ifndef BAO_GOOGLE_CHROME
#define BAO_GOOGLE_CHROME "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
#endif
static const char kSplitTitle[] = "Two libraries";
static const char kHomeTitle[] = "Bao needs a home directory";

static void notify_paths(const char *home, char *sock, size_t sock_n) {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(home, (CC_LONG)strlen(home), digest);
  char hash[17];
  for (int i = 0; i < 8; i++) snprintf(hash + i * 2, 3, "%02x", digest[i]);
  snprintf(sock, sock_n, "/tmp/bao-%s/notify.sock", hash);
}

static void dirname_inplace(char *path) {
  char *slash = strrchr(path, '/');
  if (!slash) return;
  if (slash == path) {
    slash[1] = '\0';
    return;
  }
  *slash = '\0';
}

static void nap_ms(int ms) {
  struct timespec ts;
  ts.tv_sec = ms / 1000;
  ts.tv_nsec = (long)(ms % 1000) * 1000000L;
  nanosleep(&ts, NULL);
}

static void stop_pid(pid_t pid) {
  if (pid <= 0) return;
  kill(pid, SIGTERM);
  int status = 0;
  for (int i = 0; i < 20; i++) {
    pid_t got = waitpid(pid, &status, WNOHANG);
    if (got == pid || (got < 0 && errno != EINTR)) return;
    nap_ms(50);
  }
  kill(pid, SIGKILL);
  waitpid(pid, &status, 0);
}

static int read_line(int fd, char *out, size_t n) {
  if (!out || n < 2) return -1;
  size_t i = 0;
  for (;;) {
    char ch = 0;
    ssize_t got = read(fd, &ch, 1);
    if (got < 0 && errno == EINTR) continue;
    if (got < 0) return -1;
    if (got == 0) {
      if (i == 0) return -1;
      out[i] = 0;
      return 0;
    }
    if (ch == '\n') {
      out[i] = 0;
      return 0;
    }
    if (i + 1 >= n) return -1;
    out[i++] = ch;
  }
}

static void append_text(char *out, size_t n, const char *line) {
  size_t used = strlen(out);
  size_t add = strlen(line);
  int gap = used > 0 ? 1 : 0;
  if (used + (size_t)gap + add + 1 > n) return;
  if (gap) out[used++] = '\n';
  memcpy(out + used, line, add + 1);
}

/* Runs print-home.cjs in the caller's cwd. 0 writes the home. -1 writes an error.
 * Lines after the home are messages to show now. print-home records them in the
 * library, so each one shows once. */
static int run_print_home(const char *node, const char *script, char *home, size_t home_n, char *split_body, size_t split_n, char *error, size_t error_n) {
  if (split_body && split_n) split_body[0] = '\0';
  if (error && error_n) error[0] = '\0';
  int pipefd[2];
  if (pipe(pipefd) != 0) return -1;
  pid_t pid = fork();
  if (pid < 0) {
    close(pipefd[0]);
    close(pipefd[1]);
    return -1;
  }
  if (pid == 0) {
    if (dup2(pipefd[1], STDOUT_FILENO) < 0) _exit(127);
    int devnull = open("/dev/null", O_WRONLY);
    if (devnull >= 0) {
      dup2(devnull, STDERR_FILENO);
      close(devnull);
    }
    close(pipefd[0]);
    close(pipefd[1]);
    execl(node, "node", script, (char *)NULL);
    _exit(127);
  }
  close(pipefd[1]);
  char status[32];
  char line[8192];
  int failed = read_line(pipefd[0], status, sizeof status);
  if (failed == 0) failed = read_line(pipefd[0], line, sizeof line);
  if (failed == 0 && strcmp(status, "ok") == 0) {
    if (strlen(line) + 1 > home_n) failed = -1;
    else memcpy(home, line, strlen(line) + 1);
    while (failed == 0 && read_line(pipefd[0], line, sizeof line) == 0) {
      if (line[0] && split_body && split_n) append_text(split_body, split_n, line);
    }
  } else if (failed == 0 && error && error_n) {
    snprintf(error, error_n, "%s", line);
    failed = -1;
  } else {
    failed = -1;
  }
  close(pipefd[0]);
  int wait_status = 0;
  waitpid(pid, &wait_status, 0);
  return failed == 0 ? 0 : -1;
}

static char resources[4096];
static char root[4096];
static char public_dir[4096];

/* Everything between the window opening and its page loading. It runs beside the window's own thread. */
static BaoStart start_server(BaoServer *server) {
  char node_bin[4096];
  int bao_answers = bao_note_responsible() == (int)getpid();
  if (bao_pick_node(resources, !bao_answers, node_bin, sizeof node_bin) != 0) {
    bao_show_alert(kNeedNodeTitle, kNeedNodeBody);
    return BAO_NOT_STARTED;
  }

  char script[4096];
  int script_wrote = snprintf(script, sizeof script, "%s/src/print-home.cjs", root);
  char bao_home[4096];
  char split_body[8192];
  char home_error[1024];
  bao_home[0] = '\0';
  split_body[0] = '\0';
  home_error[0] = '\0';
  if (script_wrote < 0 || (size_t)script_wrote >= sizeof script ||
      run_print_home(node_bin, script, bao_home, sizeof bao_home, split_body, sizeof split_body, home_error, sizeof home_error) != 0 ||
      !bao_home[0]) {
    bao_show_alert(kHomeTitle, home_error[0] ? home_error : kOpenBody);
    return BAO_NOT_STARTED;
  }
  /* Right away: print-home already recorded these lines as shown. */
  if (split_body[0]) bao_show_alert(kSplitTitle, split_body);

  const char *port = getenv("BAO_PORT");
  if (!port || !port[0]) port = "4787";
  mkdir(bao_home, 0700);
  char notify_sock[104];
  notify_paths(bao_home, notify_sock, sizeof notify_sock);

  int other = -1;
  int inst = bao_instance_acquire(bao_home, &other);
  if (inst < 0) {
    bao_show_alert(kOpenTitle, kOpenBody);
    return BAO_NOT_STARTED;
  }
  if (inst == 1) {
    for (int i = 0; i < 80 && inst == 1; i++) {
      int pid = bao_read_ui_pid(bao_home);
      if (pid > 0) {
        bao_focus_pid(pid);
        return BAO_OPEN_ELSEWHERE;
      }
      nap_ms(100);
      inst = bao_instance_acquire(bao_home, &other);
      if (inst < 0) {
        bao_show_alert(kOpenTitle, kOpenBody);
        return BAO_NOT_STARTED;
      }
    }
    if (inst != 0) {
      bao_show_alert(kAlreadyTitle, kAlreadyBody);
      return BAO_OPEN_ELSEWHERE;
    }
  }

  if (bao_recover_server(node_bin, root, bao_home, port) != 0) {
    bao_show_alert(kOpenTitle, "Bao's local port is in use. Quit the process using it, then open Bao again.");
    return BAO_NOT_STARTED;
  }

  if (bao_instance_write_ui_pid(bao_home, (int)getpid()) != 0) {
    bao_show_alert(kOpenTitle, kOpenBody);
    return BAO_NOT_STARTED;
  }

  if (bao_notify_prepare(notify_sock) == 0) setenv("BAO_NOTIFY_SOCK", notify_sock, 1);
  else fprintf(stderr, "bao notify socket was not created: %s\n", notify_sock);

  /* The capture browser stays hidden unless this is set. The documented test types into it. */
  if (!getenv("BAO_HEADED")) setenv("BAO_HEADED", "1", 0);

  /* Before the fork: another thread draws the window, so the child calls only async-signal-safe functions. */
  setenv("BAO_HOME", bao_home, 1);
  setenv("BAO_PUBLIC", public_dir, 1);

  pid_t node = fork();
  if (node < 0) {
    bao_show_alert(kOpenTitle, kOpenBody);
    return BAO_NOT_STARTED;
  }

  if (node == 0) {
    /* The window's process ignores these two and takes them as events. Node must not inherit that. */
    signal(SIGTERM, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    if (chdir(root) != 0) _exit(127);
    execl(node_bin, "node", "src/app/cli.js", "serve", "--home", bao_home, "--port", port, (char *)NULL);
    _exit(127);
  }

  server->pid = (int)node;

  if (bao_wait_for_port(port, (int)node, 15000) != 0) {
    stop_pid(node);
    server->pid = 0;
    bao_show_alert(kOpenTitle, kOpenBody);
    return BAO_NOT_STARTED;
  }

  snprintf(server->url, sizeof server->url, "http://127.0.0.1:%s/", port);
  return BAO_STARTED;
}

int main(int argc, char *argv[]) {
  char exe[4096];
  uint32_t size = sizeof exe;
  if (_NSGetExecutablePath(exe, &size) != 0) return 1;
  char resolved[4096];
  if (!realpath(exe, resolved)) return 1;
  /* Node runs here as Bao, so the caller cannot add code to it. */
  unsetenv("NODE_OPTIONS");
  unsetenv("NODE_PATH");
  /* bao-mcp and bao-cli start Node here, before any window code runs. */
  if (argc > 1 && strcmp(argv[1], "--run-node") == 0) return bao_run_node(resolved, argc - 2, argv + 2);
  if (argc > 1 && strcmp(argv[1], "--run-helper") == 0) return bao_run_helper(resolved, argc, argv);
  if (argc > 1 && strcmp(argv[1], "--permissions") == 0) return bao_permissions_main(resolved, argc, argv);
  /* Contents/MacOS/bao -> Contents */
  dirname_inplace(resolved);
  dirname_inplace(resolved);

  snprintf(resources, sizeof resources, "%s/Resources", resolved);
  snprintf(root, sizeof root, "%s/bao", resources);
  snprintf(public_dir, sizeof public_dir, "%s/public", root);
  if (access(BAO_GOOGLE_CHROME, X_OK) != 0) {
    bao_show_alert(kNeedChromeTitle, kNeedChromeBody);
    return 1;
  }
  /* v1 launches the helper inside this app, not a second copy on disk. */
  char helper[4096];
  snprintf(helper, sizeof helper, "%s/BaoOSHelper.app", resources);
  if (access(helper, F_OK) == 0) setenv("BAO_OS_HELPER", helper, 1);

  int status = bao_window_run(start_server);
  bao_instance_release();
  return status;
}
