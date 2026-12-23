// The accessibility element a macOS helper command targets.

type OsPlatform = "macos" | "windows" | "linux";
type OsDialogKind = "open" | "save" | "print" | "auth" | "permission" | "other";

export interface OsTarget {
  platform: OsPlatform;
  app: string;
  role: string;
  name: string;
  path: { role: string; name?: string }[];
  bbox?: { x: number; y: number; w: number; h: number; sw: number; sh: number } | undefined;
  dialog?: OsDialogKind;
  // macOS AX. Absent on Linux AT-SPI workflows.
  subrole?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  identifier?: string | undefined;
}
