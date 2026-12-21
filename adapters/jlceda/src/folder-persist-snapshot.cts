/** Validate the separate EPRJ3 queue snapshot after waitForPersistReady succeeds. */
export function requireFolderPersistSnapshot(state: {isFolder?: unknown; pendingDocs?: unknown; pendingManifest?: unknown; lastError?: unknown}) {
  if (state.isFolder !== true || !Array.isArray(state.pendingDocs) || state.pendingDocs.length !== 0 ||
      state.pendingManifest !== false || state.lastError !== undefined)
    throw Error('Folder persistence snapshot is not ready');
}
