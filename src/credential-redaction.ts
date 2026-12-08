export function redactCredentials(text: string, secrets: Iterable<string>) {
  for (const value of [...secrets].filter(Boolean).sort((a, b) => b.length - a.length))
    text = text.split(value).join('[已隐藏凭据]');
  return text
    .replace(/((?:password|passwd|token|secret)\s*[:=]\s*)[^\s]+/gi, '$1[已隐藏]')
    .replace(/(Authorization:\s*)[^\r\n]+/gi, '$1[已隐藏]');
}
