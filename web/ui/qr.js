// Pure client-side crisp SVG QR code generator backed by vendored qrcode-generator.

export function renderQrSvg(text, options = {}) {
  const dark = options.dark || "#241911";
  const light = options.light || "#fbf7ef";
  const quietZone = Number.isInteger(options.quietZone) ? options.quietZone : 2;
  const qrcodeFactory = typeof window !== "undefined" ? window.qrcode : globalThis.qrcode;
  if (typeof qrcodeFactory !== "function") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="QR unavailable"><rect width="120" height="120" fill="${light}"/><text x="60" y="64" text-anchor="middle" font-size="12" fill="${dark}">QR Loading</text></svg>`;
  }

  const qr = qrcodeFactory(0, options.ecc || "M");
  qr.addData(String(text));
  qr.make();

  const count = qr.getModuleCount();
  const total = count + quietZone * 2;
  const parts = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        const x = c + quietZone;
        const y = r + quietZone;
        parts.push(`M${x},${y}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="房间二维码"><rect width="${total}" height="${total}" rx="1.2" fill="${light}"/><path d="${parts.join("")}" fill="${dark}"/></svg>`;
}
