export function siteOrigin(site: string): string {
  let url: URL;
  try {
    url = new URL(site);
  } catch {
    throw new Error("The site must be an http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The site must be an http or https URL.");
  }
  if (!url.hostname) throw new Error("The site must name a host.");
  return url.origin;
}

export function siteHost(site: string): string {
  return new URL(siteOrigin(site)).hostname;
}
