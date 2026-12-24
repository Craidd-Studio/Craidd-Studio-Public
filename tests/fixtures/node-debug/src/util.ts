export enum Kind { A, B }

export const loaded = Kind.B;
export function twice(value: number): number {
  const result = value * 2;
  return result;
}
