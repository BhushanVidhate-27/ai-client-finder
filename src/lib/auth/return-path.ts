const base = "https://local.example.test";

export function safeReturnPath(value: string | null): string {
  if (
    !value?.startsWith("/") ||
    value.startsWith("//") ||
    /^[^?#]*\\/.test(value) ||
    /[\t\r\n]/.test(value)
  ) {
    return "/";
  }

  try {
    const target = new URL(value, base);
    // Normalization can expose a leading double slash in the pathname.
    if (target.origin !== base || target.pathname.startsWith("//")) {
      return "/";
    }
    return target.href.slice(base.length);
  } catch {
    return "/";
  }
}
