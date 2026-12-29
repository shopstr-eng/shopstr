export function promoteToPrimary(
  items: readonly string[],
  target: string
): string[] {
  if (!target) {
    return [...items];
  }
  return [target, ...items.filter((item) => item !== target)];
}
