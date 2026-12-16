// PDF BaseFont names can use the PostScript name, a family name or a style suffix.
const names = ["Times New Roman", "Arial", "Courier New", "Calibri", "Georgia", "Consolas",
  "Verdana", "Segoe UI", "Tahoma"] as const;
type WindowsFamily = typeof names[number];
const families = new Map(names.map(name => [name.toLowerCase().replaceAll(" ", ""), name]));

export function windowsFamily(pdfName: string): WindowsFamily | undefined {
  const name = pdfName.toLowerCase().replace(/[\s,-]/g, "")
    .replace(/(?:ps)?(?:bold)?(?:italic|regular)?(?:mt)?$/, "");
  return families.get(name);
}
