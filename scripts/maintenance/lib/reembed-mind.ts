/**
 * Re-embed one whole mind into the model of a provider. The implementation moved to src/daemon/reembed-mind.ts so that
 * `teiresias embedder move` and this script share one; this file keeps the script's and the tests' old import working.
 */
export { ReembedRefused, formatMindReembed, reembedMind, type MindReembed, type MindReembedOptions } from "../../../src/daemon/reembed-mind";
