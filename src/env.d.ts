import type { ClearPdfApi } from "../shared/contracts";

declare global {
  interface Window {
    clearPdf?: ClearPdfApi;
  }
}
