import path from 'node:path';

/** Build a child-only OS path environment rooted in the fresh D: run directory. */
export function createOwnedChildEnvironment(root: string, base: NodeJS.ProcessEnv = process.env, additional: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const ownedRoot = path.resolve(root);
  if (!/^D:\\/i.test(ownedRoot)) throw new Error('Owned child environment root must be on D:');
  const ownedPaths = {
    HOME: path.join(ownedRoot, 'home'), USERPROFILE: path.join(ownedRoot, 'home'),
    APPDATA: path.join(ownedRoot, 'appData'), LOCALAPPDATA: path.join(ownedRoot, 'localAppData'),
    TEMP: path.join(ownedRoot, 'temp'), TMP: path.join(ownedRoot, 'temp'), TMPDIR: path.join(ownedRoot, 'temp'),
  };
  for (const [name, value] of Object.entries(ownedPaths)) {
    const relative = path.relative(ownedRoot, path.resolve(value));
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !/^D:\\/i.test(value))
      throw new Error('Owned child environment path escapes root: ' + name);
  }
  const env: NodeJS.ProcessEnv = {...base};
  // Do not inherit stale probe configuration or Node/Electron injection switches.
  for (const key of Object.keys(env))
    if (/^EDA_OWNED_/i.test(key) || /^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete env[key];
  Object.assign(env, additional);
  const ownedNames = new Set(Object.keys(ownedPaths).map(name => name.toLowerCase()));
  for (const key of Object.keys(env)) if (ownedNames.has(key.toLowerCase())) delete env[key];
  return {...env, ...ownedPaths};
}