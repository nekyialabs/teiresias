import { BASELINE_THRESHOLDS, setWorkersThresholdsForTests } from "../../src/shared/thresholds";

/**
 * Hold Workers AI minds to the baseline bars (the named constants in
 * src/shared/constants.ts) for the rest of this test file. Fixtures that
 * craft their cosines against those bars say so by calling this; tests of the
 * Workers bars themselves (thresholds.test.ts) do not. Returns the restore function.
 */
export function holdBaselineBarsForTests(): () => void {
  return setWorkersThresholdsForTests(BASELINE_THRESHOLDS);
}
