export const POST_UPLOAD_PROMISE: string;
export function postHeadlineKeys(lead: readonly string[]): string[];
export function postHeadline(numbers: Record<string, number>, lead: readonly string[]): string;
export function composeUrls(text: string): { x: string; bluesky: string };
