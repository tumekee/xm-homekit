import qrcode from "qrcode-generator";

/** A QR code as an SVG picture (dark squares on transparent; the page puts it on white). */
export function qrSvg(text) {
  const qr = qrcode(0, "M"); // size picked automatically
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}
