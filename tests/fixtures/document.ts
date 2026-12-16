export function createTestPdf(content = "BT /F1 20 Tf 24 120 Td (ClearPDF native test) Tj ET", face = "Helvetica"): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Rotate 90 /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    `<< /Type /Font /Subtype /Type1 /BaseFont /${face} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  const header = "%PDF-1.7\n";
  const bodies = objects.map((object, index) => `${index + 1} 0 obj\n${object}\nendobj\n`);
  const offsets = bodies.map((_, index) =>
    Buffer.byteLength(header + bodies.slice(0, index).join("")),
  );
  const body = header + bodies.join("");
  const entries = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
  const trailer = `xref\n0 7\n0000000000 65535 f \n${entries.join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(body)}\n%%EOF\n`;
  return Buffer.from(body + trailer);
}
