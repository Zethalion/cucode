/** Pure status-bar speed formatting shared by the core renderer and speed plugin. */
export interface SpeedSegmentState {
  speed: number | null;
  speedLive?: number | null;
  speedSession?: number | null;
  speedMode?: "avg" | "live";
}

export function speedSegmentText(state: SpeedSegmentState): string {
  const live = state.speedMode === "live";
  const shown = live
    ? state.speedLive ?? state.speed
    : state.speedSession ?? state.speed;
  return `${shown === null ? "—" : shown.toFixed(1)} tok/s ${live ? "live" : "avg"}`;
}
