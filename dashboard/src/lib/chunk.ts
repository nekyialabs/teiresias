/** Whether an error is a page's code failing to load (the browser's wording differs), most often because an update replaced the server's files. */
export function isChunkLoadFailure(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : typeof error === "string" ? error : "";
  // The last one is Vite's own preload error ("Unable to preload CSS for /assets/x.css").
  return /dynamically imported module|importing a module script failed|loading chunk|loading css chunk|chunkloaderror|unable to preload/i.test(text);
}
