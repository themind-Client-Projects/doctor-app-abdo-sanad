/**
 * Percentages that must total 100, compared as they are STORED — three decimals.
 *
 * In floating point 50.1 + 49.7 + 0.2 is 100.00000000000001, so the form and
 * the API both refused a correct split and told the owner it was «زائد 0».
 */
export const roundShare = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;

export const sumShares = (shares: readonly number[]): number =>
  shares.reduce((acc, s) => acc + Math.round(roundShare(s) * 1000), 0) / 1000;

export const totalsHundred = (shares: readonly number[]): boolean => sumShares(shares) === 100;
