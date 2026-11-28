/**
 * The extra names the dashboard answers to, for a computer that is reached from another one (a server on a tailnet,
 * a LAN name). They are kept in the settings file as LOCAL_MIND_ALLOWED_HOSTS, which the sign-in already checks
 * (src/house/house.ts, hostAllowed); loopback is always allowed and never listed. This is only the list: reading it,
 * checking a name, and changing it without touching anything else in the file.
 */
import { readFileSync } from "node:fs";

import * as say from "../voice/cli";
import { ConfigError } from "./house-config";
import { parseEnvText, setEnvValue } from "./envfile";
import { SettingsFileError, updateSettings } from "./settings-file";
import type { Layout } from "./paths";

export const HOSTS_KEY = "LOCAL_MIND_ALLOWED_HOSTS";

/** A name the person typed, as it is kept: lower case, a host name or IPv4 address, with a port only if one was given. */
export function normalizeHost(input: string): string {
  const name = input.trim().toLowerCase();
  if (name === "") throw new ConfigError(say.HOST_EMPTY);
  if (/[:/@?#\s,]/.test(name.replace(/:\d{1,5}$/, ""))) throw new ConfigError(say.HOST_NOT_A_NAME(input.trim()));
  const [host, port] = name.split(/:(?=\d{1,5}$)/);
  if (host.length > 253 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.?$/.test(host)) {
    throw new ConfigError(say.HOST_NOT_A_NAME(input.trim()));
  }
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) throw new ConfigError(say.HOST_NOT_A_NAME(input.trim()));
  if (host === "localhost" || host === "127.0.0.1") throw new ConfigError(say.HOST_ALWAYS_ALLOWED(host));
  const clean = host.replace(/\.$/, "");
  return port ? `${clean}:${port}` : clean;
}

/** The names in a settings value, in the order they were written, without repeats. */
export function parseHosts(value: string | undefined): string[] {
  const seen = new Set<string>();
  for (const part of (value ?? "").split(",")) {
    const name = part.trim().toLowerCase();
    if (name !== "") seen.add(name);
  }
  return [...seen];
}

export function readHosts(layout: Layout): string[] {
  let text: string;
  try {
    text = readFileSync(layout.configFile, "utf8");
  } catch {
    throw new ConfigError(say.CONFIG_MISSING);
  }
  return parseHosts(parseEnvText(text)[HOSTS_KEY]);
}

export interface HostsChange {
  /** The list after the change. */
  hosts: string[];
  /** The names that were not there before (add) or were there (remove). */
  changed: string[];
  /** The names that needed no change. */
  unchanged: string[];
}

/** Add or remove names in the settings file. Nothing else in the file is touched; the file stays private (0600). */
export function changeHosts(layout: Layout, action: "add" | "remove", names: string[]): HostsChange {
  const wanted = [...new Set(action === "add" ? names.map(normalizeHost) : names.map((n) => n.trim().toLowerCase()))];
  let result: HostsChange = { hosts: [], changed: [], unchanged: [] };
  try {
    // Read, work out and write under the file's lock: the server may be saving something else into it at the same moment.
    updateSettings(layout.configFile, (text) => {
      const before = parseHosts(parseEnvText(text)[HOSTS_KEY]);
      const changed = wanted.filter((n) => (action === "add" ? !before.includes(n) : before.includes(n)));
      const unchanged = wanted.filter((n) => !changed.includes(n));
      const hosts = action === "add" ? [...before, ...changed] : before.filter((n) => !changed.includes(n));
      result = { hosts, changed, unchanged };
      return changed.length > 0 ? setEnvValue(text, HOSTS_KEY, hosts.length > 0 ? hosts.join(",") : null) : null;
    });
  } catch (error) {
    if (error instanceof SettingsFileError && error.kind === "unreadable") throw new ConfigError(say.CONFIG_MISSING);
    throw error;
  }
  return result;
}
