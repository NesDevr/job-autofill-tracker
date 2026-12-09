import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export function linuxConfigHome() {
  const directory = process.env.XDG_CONFIG_HOME;
  return directory && path.isAbsolute(directory) ? directory : path.join(os.homedir(), ".config");
}

export function configPath() {
  const base = process.platform === "win32"
    ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local")
    : linuxConfigHome();
  return path.resolve(process.env.JOBTRACKER_AGENT_CONFIG ?? path.join(base, "JobTrackerAgent", "config.json"));
}

export function linuxSocketPath(file) {
  const socket = path.join(path.dirname(file), "agent.sock");
  if (Buffer.byteLength(socket) > 107) throw new Error("JobTracker socket path is too long. Use a shorter configuration path.");
  return socket;
}

export function requirePrivatePath(file, directory = false) {
  const stat = lstatSync(file);
  if (!(directory ? stat.isDirectory() : stat.isFile()) || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error("JobTracker configuration must be private to the current Linux user.");
  }
}

export function readConfig(file = configPath()) {
  if (process.platform === "linux") {
    requirePrivatePath(path.dirname(file), true);
    requirePrivatePath(file);
  }
  const config = JSON.parse(readFileSync(file, "utf8"));
  if (!/^[a-p]{32}$/.test(config?.extensionId) || !/^[a-f0-9]{64}$/.test(config?.token)) throw new Error("Invalid JobTracker agent configuration.");
  if (process.platform === "linux") return { ...config, endpoint: linuxSocketPath(file) };
  if (process.platform === "win32" && /^\\\\\.\\pipe\\JobTrackerAgent-[a-f0-9]{24}$/.test(config.pipe)) return { ...config, endpoint: config.pipe };
  throw new Error("Invalid JobTracker agent configuration or unsupported platform.");
}
