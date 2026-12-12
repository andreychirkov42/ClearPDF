export function createImagePdf(): Buffer {
  const drawing = [
    "q 60 0 0 40 30 120 cm /Logo Do Q",
    "q 60 0 0 40 180 120 cm /Logo Do Q",
    "10 10 5 5 re f",
  ].join("\n");
  const page = "/Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /XObject << /Logo 5 0 R >> >> /Contents 6 0 R";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    `<< ${page} >>`,
    `<< ${page} /Rotate 90 >>`,
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /ASCIIHexDecode /Length 7 >>\nstream\nff0000>\nendstream",
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
  ];
  let source = "%PDF-1.7\n";
  const entries = objects.map((body, index) => {
    const offset = String(source.length).padStart(10, "0");
    source += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  const count = objects.length + 1;
  return Buffer.from(source + `xref\n0 ${count}\n0000000000 65535 f \n${entries.join("")}` +
    `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${source.length}\n%%EOF\n`);
}
