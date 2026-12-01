// disclaim <program> [args...]: starts program as its own responsible process (as LaunchServices would), with this
// environment and stdio, and prints its pid. Bao.app then answers to macOS for itself, so App Management lets it update itself.
#include <spawn.h>
#include <stdio.h>
extern char **environ;
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim);
int main(int argc, char **argv) {
  if (argc < 2) return 64;
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  if (responsibility_spawnattrs_setdisclaim(&attr, 1) != 0) return 70;
  pid_t pid = 0;
  int err = posix_spawn(&pid, argv[1], NULL, &attr, argv + 1, environ);
  if (err) { perror("posix_spawn"); return 71; }
  printf("%d\n", pid);
  return 0;
}
