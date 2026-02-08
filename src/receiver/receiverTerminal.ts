import * as vscode from "vscode";
import * as path from "path";

const TERMINAL_NAME = "OrgOS Receiver";
let receiverTerminal: vscode.Terminal | null = null;
let lastError: string | null = null;

export type ReceiverStatus = "online" | "offline" | "error";

export function getReceiverStatus(): { status: ReceiverStatus; lastError?: string } {
  if (lastError) return { status: "error", lastError };
  if (receiverTerminal) return { status: "online" };
  return { status: "offline" };
}

export function getReceiverTerminalName(): string {
  return TERMINAL_NAME;
}

export function getOrCreateReceiverTerminal(): vscode.Terminal {
  if (receiverTerminal) return receiverTerminal;
  receiverTerminal = vscode.window.createTerminal({ name: TERMINAL_NAME });
  return receiverTerminal;
}

export function startReceiver(): void {
  try {
    if (receiverTerminal) {
      receiverTerminal.show(true);
      return;
    }
    const terminal = getOrCreateReceiverTerminal();
    const command = buildReceiverCommand();
    terminal.sendText(command, true);
    terminal.show(true);
    lastError = null;
  } catch (error: any) {
    lastError = error?.message ?? String(error);
    throw error;
  }
}

export function stopReceiver(): void {
  if (receiverTerminal) {
    receiverTerminal.dispose();
    receiverTerminal = null;
  }
}

export function showReceiverLogs(): boolean {
  if (!receiverTerminal) return false;
  receiverTerminal.show(true);
  return true;
}

export function clearReceiverError(): void {
  lastError = null;
}

export function receiverCommandText(): string {
  return buildReceiverCommand();
}

export function handleTerminalClosed(terminal: vscode.Terminal): void {
  if (terminal.name === TERMINAL_NAME) {
    receiverTerminal = null;
  }
}

let receiverArgs: { extensionPath?: string; apiBase?: string; role?: string } = {};

export function setReceiverArgs(args: { extensionPath?: string; apiBase?: string; role?: string }): void {
  receiverArgs = args;
}

function buildReceiverCommand(): string {
  const extensionPath = receiverArgs.extensionPath;
  const apiBase = receiverArgs.apiBase ?? "http://localhost:3333";
  const role = receiverArgs.role ?? "unassigned";
  if (!extensionPath) {
    throw new Error("Missing extension path for receiver.");
  }
  const receiverPath = path.join(extensionPath, "out", "receiver", "receiverMain.js");
  return `node "${receiverPath}" --role ${role} --apiBase ${apiBase}`;
}
