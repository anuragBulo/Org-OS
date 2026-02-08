const redactionPatterns: RegExp[] = [
  /AKIA[0-9A-Z]{16}/g,
  /Bearer\s+[A-Za-z0-9\-_\.]+/g,
  /-----BEGIN[^-]+PRIVATE KEY-----[\s\S]*?-----END[^-]+PRIVATE KEY-----/g,
  /password\s*[:=]\s*.+/gi,
  /api[_-]?key\s*[:=]\s*.+/gi,
  /secret\s*[:=]\s*.+/gi
];

export function redactSecrets(text: string): { text: string; count: number } {
  let redacted = text;
  let count = 0;
  for (const pattern of redactionPatterns) {
    const matches = redacted.match(pattern);
    if (matches && matches.length > 0) {
      count += matches.length;
      redacted = redacted.replace(pattern, "[REDACTED]");
    }
  }
  return { text: redacted, count };
}
