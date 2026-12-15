import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPdf } from "../fixtures/document";

let app: ElectronApplication;
let page: Page;
let folder: string;
const button = (name: string) => page.getByRole("button", { name, exact: true });
const tab = (name: string) => page.getByRole("tab", { name, exact: true });

test.beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "clearpdf-tabs-"));
  app = await electron.launch({
    args: [".", "--user-data-dir=" + join(folder, "profile"), "--disable-renderer-backgrounding"],
    env: { ...process.env, CLEARPDF_TEST_MODE: "1" },
  });
  page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
});

test.afterEach(async () => {
  await app?.close();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

async function open(...names: string[]) {
  const paths = names.map(name => join(folder, name));
  for (const path of paths) writeFileSync(path, createTestPdf());
  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
  }, paths);
  await button("Открыть PDF").click();
  await expect(tab(names.at(-1)!)).toHaveAttribute("aria-selected", "true");
}

async function edit() {
  await button("Изменить текст").click();
  await button("ClearPDF native test").first().click();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Invoice 2026");
  return field;
}

test("a pending open defers a close request and still protects unsaved text", async () => {
  await open("Черновик.pdf");
  const field = await edit();
  await expect(page.locator(".dirty")).toBeVisible();
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const win = BrowserWindow.getAllWindows()[0];
    dialog.showMessageBoxSync = () => {
      win.setTitle("Подтверждение закрытия");
      return 0;
    };
    dialog.showOpenDialog = async () => {
      win.close();
      return { canceled: true, filePaths: [] };
    };
  });
  try {
    await button("Открыть PDF").click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].getTitle())).toBe("Подтверждение закрытия");
    await expect(field).toHaveValue("Invoice 2026");
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  }
});

test("multiple tabs keep drafts, page positions and separate undo history", async () => {
  await open("Первый.pdf", "Второй.pdf");
  await expect(page.getByRole("tab")).toHaveCount(2);
  const field = await edit();
  await field.press("Home");
  await field.press("ArrowRight");
  await tab("Первый.pdf").click();
  await button("Следующая страница").click();
  await expect(page.locator(".page-sheet[aria-current='page'] canvas")).toHaveAttribute("aria-label", "Страница 2");
  await tab("Второй.pdf").click();
  await expect(field).toHaveValue("Invoice 2026");
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(1);
  await field.press("Control+Enter");
  await expect(button("Отменить")).toBeEnabled();
  await tab("Первый.pdf").click();
  await expect(button("Отменить")).toBeDisabled();
  await expect(page.locator(".page-sheet[aria-current='page'] canvas")).toHaveAttribute("aria-label", "Страница 2");
  await tab("Второй.pdf").click();
  await button("Отменить").click();
  await expect(button("Повторить")).toBeEnabled();
  await page.keyboard.press("Control+w");
  await expect(tab("Первый.pdf")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab")).toHaveCount(1);
});

test("cancelled close keeps a draft and exporting a copy keeps its name and text", async () => {
  await open("Исходник.pdf");
  const field = await edit();
  const dest = join(folder, "Копия.pdf");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showMessageBoxSync = () => 0;
    dialog.showSaveDialog = async () => ({ filePath, canceled: false });
  }, dest);
  await button("Закрыть Исходник.pdf").click();
  await expect(field).toHaveValue("Invoice 2026");
  await button("Варианты сохранения").click();
  await page.getByRole("menuitem", { name: "Сохранить копию…" }).click();
  await expect.poll(() => existsSync(dest) && readFileSync(dest, "latin1").startsWith("%PDF")).toBe(true);
  await expect(field).toHaveValue("Invoice 2026");
  await expect(tab("Исходник.pdf")).toBeVisible();
  expect(readFileSync(join(folder, "Исходник.pdf"))).toEqual(Buffer.from(createTestPdf()));
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await button("Закрыть Исходник.pdf").click();
  await expect(page.getByRole("heading", { name: "Откройте документ" })).toBeVisible();
});
