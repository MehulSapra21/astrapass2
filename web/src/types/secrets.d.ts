declare module 'secrets.js-grempe' {
  export function share(secretHex: string, numShares: number, threshold: number): string[];
  export function combine(shares: string[]): string;
  export function random(bits: number): string;
}
