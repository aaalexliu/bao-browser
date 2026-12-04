// The accessibility element a macOS helper command targets.

export type OsPlatform = "macos" | "windows" | "linux";
export type OsDialogKind = "open" | "save" | "print" | "auth" | "permission" | "other";

export interface OsTarget {
  platform: OsPlatform;
  app: string;
  role: string;
  name: string;
  path: { role: string; name?: string }[];
  bbox?: { x: number; y: number; w: number; h: number; sw: number; sh: number };
  dialog?: OsDialogKind;
  // macOS AX. Absent on Linux AT-SPI workflows.
  subrole?: string;
  title?: string;
  description?: string;
  identifier?: string;
}
