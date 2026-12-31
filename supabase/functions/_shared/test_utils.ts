export function assertEquals<T>(actual: T, expected: T, label: string): void {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new Error(`${label}\n  expected: ${expectedJson}\n  actual:   ${actualJson}`);
  }
}
