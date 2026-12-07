export function rotateSession(id: string): string {
  return `${id}-${Date.now()}`;
}

export function endSession(id: string): boolean {
  return id.length > 0;
}
