// The UI needs a working estimate even when the notice contains no duration.
// Keep this display value out of the persisted facts until the user changes it.
export function displayedTaskMinutes(estimate: number | null | undefined): number {
  return estimate ?? 30
}
