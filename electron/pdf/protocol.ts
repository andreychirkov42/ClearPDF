import type { Point, Result, TextEdit, EditRequest, DocumentInfo } from "../../shared/contracts.js";

export interface DocumentSnapshot {
  readonly info: DocumentInfo;
  readonly bytes: Uint8Array;
  readonly isDirty: boolean;
}

export type WorkerCommand =
  | { readonly type: "open"; readonly path: string }
  | { type: "dimensions"; documentId: string; start: number; count: number }
  | { type: "selection"; documentId: string; pageIndex: number; from: Point; to: Point }
  | { type: "find"; documentId: string; pageIndex: number; query: string; start: number }
  | { type: "preview"; edit: TextEdit }
  | { type: "apply"; edit: EditRequest }
  | { type: "history"; documentId: string; direction: "undo" | "redo" }
  | { type: "export"; documentId: string; path: string; copyOnly?: boolean }
  | { readonly type: "text" | "images" | "notes"; readonly documentId: string; readonly pageIndex: number }
  | { readonly type: "save"; readonly edit: TextEdit; readonly path: string; readonly copyOnly?: boolean }
  | { readonly type: "render"; readonly documentId: string; readonly pageIndex: number; readonly width: number };

export interface WorkerRequest {
  readonly id: number;
  readonly command: WorkerCommand;
  readonly snapshot?: DocumentSnapshot;
}

export type SourceIdentity = Pick<import("node:fs").BigIntStats, "dev" | "ino" | "size" | "mtimeNs" | "ctimeNs">;

export interface WorkerResponse {
  readonly identity?: SourceIdentity;
  readonly id: number;
  readonly result: Result<unknown>;
  readonly snapshot?: DocumentSnapshot;
}
