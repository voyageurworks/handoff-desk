
/**
 * handoff-desk starts two kinds of programs by name: `git`, with the desk as its working folder, and the user's own *_COMMAND settings,
 * in whatever folder the client was started from. Anyone who can push to a shared desk (or to a project) can put a program with such a
 * name there, so a name must only ever be looked up in the folders the user installed programs in.
 */

/**
 * The PATH without the entries that depend on the working folder: relative ones, empty ones (on macOS and Linux an empty entry IS the
 * working folder), and `node_modules/.bin`, which npx adds for the folder it was started in and every folder above it.
 */
export function safePath(value: string, platform: string = process.platform): string {
  const windows = platform === "win32";
  // A quoted Windows entry may hold a semicolon; entries are kept exactly as written.
  const entries = windows ? value.match(/(?:"[^"]*"?|[^;"])+/g) ?? [] : value.split(":");
  const kept = entries.filter(entry => {
    const folder = windows ? entry.replaceAll('"', "") : entry;
    const absolute = windows ? /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder) : folder.startsWith("/");
    return absolute && !/[\\/]node_modules[\\/]+\.bin[\\/]*$/i.test(folder);
  });
  // An empty PATH would mean the working folder again.
  return kept.join(windows ? ";" : ":") || (windows ? "" : "/usr/bin:/bin");
}

/**
 * Called before any program is started, here and by `main.ts` first thing. On Windows a program is looked up in the working folder
 * before the PATH unless this variable exists; Node, cmd.exe and the programs they start all follow it.
 */
export function guardPrograms(env: NodeJS.ProcessEnv = process.env): void {
  if (process.platform === "win32") env.NoDefaultCurrentDirectoryInExePath = "1";
  if (env.PATH !== undefined) {
    const safe = safePath(env.PATH);
    if (safe !== env.PATH) env.PATH = safe;
  }
}
