import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Bodies of routes behind src/proxy.ts are buffered and capped at 10 MB by default.
    // The extra 5 MB is headroom for multipart overhead above the 500 MB file limit.
    proxyClientMaxBodySize: "505mb",
  },
  // Node-native and fs-reading libraries that must not be bundled by Turbopack.
  serverExternalPackages: ["pg", "exceljs", "mammoth", "unpdf", "pdfjs-dist", "@napi-rs/canvas", "tesseract.js", "@tesseract.js-data/eng", "pdfkit", "fontkit"],
  async rewrites() {
    return [
      // Chrome insists on this exact path to verify the Android app belongs to
      // this site. A directory literally named `.well-known` inside app/ isn't
      // routable, so the handler lives at /assetlinks and is rewritten here.
      { source: "/.well-known/assetlinks.json", destination: "/assetlinks" },
    ];
  },
};

export default nextConfig;
