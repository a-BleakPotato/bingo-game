/**
 * The claim key is a stable identifier for a single BINGO claim. Both backends
 * and the host use it so an old claim can never be confused with a new one.
 */
export function getClaimKey(claim) {
  if (!claim) return '';
  return `${claim.playerId}|${claim.claimedAt}|${claim.round}`;
}
