import type { MetadataRoute } from "next";

// Nothing on this site is meant for a search engine
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
