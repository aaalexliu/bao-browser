export const shellPlaces = [
  { id: "runs", label: "Runs", screen: "runs", icon: "runs" },
  { id: "settings", label: "Settings", screen: "settings", icon: "settings" },
] as const;

export type ShellPlace = typeof shellPlaces[number]["id"];

export const shellScreens = {
  runs: { place: "runs", label: "Runs", description: "Saved runs and their results" },
  live: { place: "runs", label: "Live", description: "The current session on this Mac" },
  settings: { place: "settings", label: "Settings", description: "Preferences and permissions" },
  logins: { place: "settings", label: "Logins", description: "Saved sites and sign-in sessions" },
} as const satisfies Record<string, { place: ShellPlace; label: string; description: string }>;

const detailParents = { run: "runs" } as const;
export type ShellScreen = keyof typeof shellScreens;
export type Screen = ShellScreen | keyof typeof detailParents;

export function shellScreen(screen: Screen): ShellScreen {
  return screen in detailParents ? detailParents[screen as keyof typeof detailParents] : screen as ShellScreen;
}
