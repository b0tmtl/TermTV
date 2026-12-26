/** TMDB posters (most providers use them) at 342 px instead of 500-2000: cards are 196 px wide. */
export function cardImageUrl(url: string): string {
  return url.replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)(?:w500|w600_and_h900_bestv2|w780|w1280|original)\//i, '$1w342/');
}
