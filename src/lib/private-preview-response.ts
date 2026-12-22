/** Private preview rendering is not the separately approved public deploy flow. */
export function privatePreviewResponse(content: string | Uint8Array<ArrayBuffer>, contentType: string, status = 200): Response {
  return new Response(content, {
    status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // Run generated demos in an opaque origin. Keep local scripts and demo
      // styles working, but do not give the preview access to the admin app,
      // storage, egress, form submission, or top-level navigations.
      "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; img-src data: https:; font-src 'self' data: https:; connect-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    },
  });
}
