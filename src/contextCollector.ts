import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import { redactSecrets } from "./redactor";

export interface ContextRequestMetadata {
  topic: string;
  questions?: string[];
  constraints?: {
    maxFiles?: number;
    maxBytes?: number;
  };
  targetRole?: "frontend" | "backend" | "lead";
}

export interface CollectedFile {
  path: string;
  content: string;
  size: number;
  redactions: number;
  preview: string;
}

export interface CollectionResult {
  files: CollectedFile[];
  totalBytes: number;
  redactions: number;
}

export interface CollectOptions {
  metadata?: ContextRequestMetadata;
  allowlistGlobs: string[];
  denylistGlobs: string[];
  denylistNames: string[];
  maxFilesDefault: number;
  maxBytesDefault: number;
  maxFileBytes: number;
  keywords: string[];
}

function isBinaryBuffer(buffer: Buffer): boolean {
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function toPreview(text: string, maxLines: number): string {
  const lines = text.split("\n");
  return lines.slice(0, maxLines).join("\n");
}

export async function collectContext(options: CollectOptions): Promise<CollectionResult> {
  const maxFiles = options.metadata?.constraints?.maxFiles ?? options.maxFilesDefault;
  const maxBytes = options.metadata?.constraints?.maxBytes ?? options.maxBytesDefault;

  const includeGlob = `{${options.allowlistGlobs.join(",")}}`;
  const excludeGlob = `{${options.denylistGlobs.join(",")}}`;
  const uris = await vscode.workspace.findFiles(includeGlob, excludeGlob);
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;

  const scored: { uri: vscode.Uri; score: number }[] = [];
  for (const uri of uris) {
    const filename = path.basename(uri.fsPath);
    if (options.denylistNames.includes(filename)) {
      continue;
    }

    try {
      const stat = await fs.stat(uri.fsPath);
      if (stat.size > options.maxFileBytes) {
        continue;
      }
    } catch {
      continue;
    }

    let score = 0;
    if (options.keywords.length > 0) {
      try {
        const buffer = await fs.readFile(uri.fsPath);
        if (isBinaryBuffer(buffer)) {
          continue;
        }
        const content = buffer.toString("utf-8");
        const lower = content.toLowerCase();
        for (const keyword of options.keywords) {
          const needle = keyword.toLowerCase();
          if (needle.length === 0) continue;
          if (lower.includes(needle)) score += 1;
        }
      } catch {
        continue;
      }
    }
    scored.push({ uri, score });
  }

  scored.sort((a, b) => b.score - a.score);

  const files: CollectedFile[] = [];
  let totalBytes = 0;
  let totalRedactions = 0;

  for (const item of scored) {
    if (files.length >= maxFiles) break;
    try {
      const buffer = await fs.readFile(item.uri.fsPath);
      if (isBinaryBuffer(buffer)) {
        continue;
      }
      const contentRaw = buffer.toString("utf-8");
      const size = Buffer.byteLength(contentRaw, "utf-8");
      if (totalBytes + size > maxBytes) {
        continue;
      }
      const { text, count } = redactSecrets(contentRaw);
      totalBytes += size;
      totalRedactions += count;
      const relPath = workspaceRoot
        ? path.relative(workspaceRoot.fsPath, item.uri.fsPath)
        : item.uri.fsPath;
      files.push({
        path: relPath,
        content: text,
        size,
        redactions: count,
        preview: toPreview(text, 30),
      });
    } catch {
      continue;
    }
  }

  return { files, totalBytes, redactions: totalRedactions };
}
