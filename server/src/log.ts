import type { ClientMessage } from "premiereremote-shared";

/** Uniformly logs a server lifecycle message, e.g. `[UXP] plugin connected`. */
export function log(server: string, message: string, ...args: unknown[]): void {
    console.log(`${prefix(server)}${message}`, ...args);
}

/** Uniformly logs a server error, e.g. `[UXP] socket error:`. */
export function logError(server: string, message: string, err?: unknown): void {
    console.error(`${prefix(server)}${message}`, err ?? "");
}

/**
 * Returns a listener for a server's `'error'` event (e.g. EADDRINUSE), logging a clear
 * message and exiting instead of letting Node crash with an unhandled-exception stack trace.
 */
export function logAndExit(label: string): (err: Error) => void {
    return (err: Error): void => {
        logError(label, "failed to start:", err.message);
        process.exit(1);
    };
}

/**
 * Uniformly logs incoming API calls across all servers (HTTP, WS, MCP).
 * Only the action is logged, to keep the console readable.
 *
 * Example:
 * ```
 *   [HTTP] → common/clips/clearSelection
 * ```
 */
export function logIncomingCall(server: string, actionId: string): void {
    log(server, `→ ${actionId}`);
}

/**
 * Uniformly logs outgoing API results across all servers (HTTP, WS, MCP).
 * Successful results are not printed, as they (e.g. clip lists) would clutter the console. Failures are printed as errors.
 *
 * Example:
 * ```
 *   [HTTP] ← common/clips/getClips
 *   [HTTP] ← common/clips/renameClips INTERNAL_ERROR: No clips selected.
 * ```
 */
export function logOutgoingResult(
    server: string,
    actionId: string,
    { status, message }: ClientMessage,
): void {
    if (status === "OK") log(server, `← ${actionId}`);
    else
        console.error(
            `${prefix(server)}← ${actionId} ${status}: ${message ?? "(no message)"}`,
        );
}

/** Longest server label currently in use — keeps `[label]` prefixes aligned to the same width. */
const LABEL_WIDTH = "HTTP".length;

/** Formats a server label into a fixed-width `[label] ` prefix, padded after the closing bracket. */
function prefix(server: string): string {
    return `[${server}]`.padEnd(LABEL_WIDTH + 3);
}
