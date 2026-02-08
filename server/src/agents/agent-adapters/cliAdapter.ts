import { spawn } from "child_process";

export interface CliAdapterConfig {
  command: string;
  args?: string[];
  timeoutMs?: number;
}

export interface CliAdapterResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

export function runCliAgent(prompt: string, config: CliAdapterConfig): Promise<CliAdapterResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.command, config.args ?? [], {
      stdio: "pipe",
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    let finished = false;
    let timedOut = false;

    const timeoutMs = config.timeoutMs ?? 60000;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      reject(error);
    });

    child.on("close", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      resolve({ stdout, stderr, exitCode: code, timedOut });
    });

    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch (error) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      reject(error);
    }
  });
}
