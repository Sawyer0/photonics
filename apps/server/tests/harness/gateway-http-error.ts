export function makeHttpError(status: number, message: string): Error & { status: number } {
  const error = new Error(message);
  return Object.assign(error, { status });
}
