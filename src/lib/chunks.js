// Parts of the app that load on demand (the PDF reader, the PDF builder) have names that change with each release.
// A page opened before a release asks for the old file, which is gone, so the browser says "Failed to fetch
// dynamically imported module". Reloading the page picks up the new release.
export const isStaleChunk = (e) => /dynamically imported module|Importing a module script failed|error loading dynamically imported|ChunkLoadError|Unable to preload CSS/i.test(e?.message || String(e))
export const STALE_MESSAGE = 'The app was just updated. Reload the page, then try again.'
export async function fresh(load) {
  try { return await load() } catch (e) {
    if (isStaleChunk(e)) { const x = new Error(STALE_MESSAGE); x.stale = true; throw x }
    throw e
  }
}
