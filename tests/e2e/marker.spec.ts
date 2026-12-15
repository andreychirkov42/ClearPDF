import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPdf } from "../fixtures/document";

async function checkMenu(app: ElectronApplication, page: Page) {
  const palette = page.getByRole("group", { name: "Настройки маркера" });
  await expect(palette).toBeVisible();
  for (const width of [1101, 986, 901, 846, 800]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 650), width);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    const menu = await palette.boundingBox();
    expect(menu!.x).toBeGreaterThanOrEqual(0);
    expect(menu!.x + menu!.width).toBeLessThanOrEqual(width);
    expect(await page.locator(".toolbar").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  return palette;
}

test("the marker menu fits a narrow window and reuses the selected colour and opacity", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clearpdf-marker-"));
  const path = join(dir, "Макет.pdf");
  writeFileSync(path, createTestPdf());
  const app = await electron.launch({
    args: [".", "--user-data-dir=" + join(dir, "profile"), "--disable-renderer-backgrounding"],
    env: { ...process.env, CLEARPDF_TEST_MODE: "1" },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      dialog.showMessageBoxSync = () => 1;
    }, path);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Открыть PDF").click();
    const settings = button("Настройки маркера");
    await settings.click();
    const palette = await checkMenu(app, page);
    await button("Синий").click();
    const opacity = page.getByRole("slider", { name: "Непрозрачность" });
    await opacity.press("End");
    await opacity.press("ArrowLeft");
    await expect(opacity).toHaveValue("95");
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    const layer = page.locator(".page-sheet").first().locator(".draw-layer");
    await expect(layer).toBeVisible();
    const bounds = await layer.boundingBox();
    await page.mouse.move(bounds!.x + 25, bounds!.y + 40);
    await page.mouse.down();
    await page.mouse.move(bounds!.x + 120, bounds!.y + 60);
    await expect(layer.locator(".mark")).toHaveCSS("opacity", "0.95");
    await expect(layer.locator(".mark")).toHaveCSS("background-color", "rgb(65, 156, 255)");
    await page.mouse.up();
    await expect(button("Отменить")).toBeEnabled();
    await settings.click();
    await expect(button("Синий")).toHaveAttribute("aria-pressed", "true");
    await expect(opacity).toHaveValue("95");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
