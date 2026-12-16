import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";

test("rotates the selected image, trims the top half and saves the result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clearpdf-image-"));
  const file = join(dir, "Логотип.pdf");
  const target = join(dir, "Обрезано.pdf");
  const app = await electron.launch({
    args: [".", "--user-data-dir=" + join(dir, "profile"), "--disable-renderer-backgrounding"],
    env: { ...process.env, CLEARPDF_TEST_MODE: "1" },
  });
  try {
    const page = await app.firstWindow();
    const png = await app.evaluate(({ dialog, nativeImage }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.file] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.target });
      dialog.showMessageBoxSync = () => 1;
      const row = [0, 0, 255, 255, 255, 0, 0, 255];
      return [...nativeImage.createFromBitmap(Buffer.from([...row, ...row]), { width: 2, height: 2 }).toPNG()];
    }, { file, target });
    const doc = await PDFDocument.create();
    const logo = await doc.embedPng(new Uint8Array(png));
    doc.addPage([300, 200]).drawImage(logo, { x: 90, y: 60, width: 120, height: 80 });
    writeFileSync(file, await doc.save());
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await button("Открыть PDF").click();
    await button("Изображения").click();
    await button("Изображение 1").click();
    await button("Повернуть на 90°").click();
    await expect(dialog).toHaveCount(0);
    await button("Изображения").click();
    await button("Изображение 1").click();
    await button("Обрезать").click();
    await expect(button("Применить обрезку")).toBeDisabled();
    await dialog.getByLabel("Сверху, %").fill("50");
    await expect(dialog.locator(".crop-area")).toHaveCSS("top", /[1-9]\d*(\.\d+)?px/);
    await button("Применить обрезку").click();
    await expect(dialog).toHaveCount(0);
    await button("Сохранить PDF").click();
    await expect(page.locator(".document-title")).toHaveText("Обрезано.pdf");
    const result = await PDFDocument.load(readFileSync(target));
    expect(result.getPageCount()).toBe(1);
    const canvas = page.locator(".page-sheet canvas").first();
    await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
      const color = (y: number) => [...el.getContext("2d")!.getImageData(el.width / 2, y * el.height, 1, 1).data];
      return [color(0.35), color(0.65)];
    })).toEqual([[255, 255, 255, 255], [0, 0, 255, 255]]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
