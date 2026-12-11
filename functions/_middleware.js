// The site lives at gavelandglove.com. Visits to the old toppsheritage.pages.dev address forward there,
// so sign-ins (kept per address) and shared links all end up on one domain.
// Preview deployments (<branch>.toppsheritage.pages.dev) are left alone.
const OLD_HOST = "toppsheritage.pages.dev";
const NEW_ORIGIN = "https://gavelandglove.com";

export async function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (url.hostname === OLD_HOST && (request.method === "GET" || request.method === "HEAD")) {
    return Response.redirect(NEW_ORIGIN + url.pathname + url.search, 301);
  }
  return next();
}
