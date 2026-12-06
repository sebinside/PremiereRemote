/**
 * @fileoverview Common actions about the host application itself.
 * Knowing the installed Premiere version matters, as the UXP API grows quickly (e.g., the razor API only exists from 27.1 on).
 */

// Minimal typing of the parts of the `uxp` module used here (there is no official type package installed).
type UxpModule = {
    host: { name: string; version: string; uiLocale: string };
    versions: { uxp: string; plugin: string };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const uxp = require("uxp") as UxpModule;

type HostInfo = {
    appName: string;
    appVersion: string;
    uiLocale: string;
    uxpVersion: string;
    pluginVersion: string;
};

/**
 * Returns the name and version of the host application (Premiere Pro) and of UXP. Check this before relying on recently added UXP APIs.
 * @returns App name, app version (e.g. "27.0.0"), UI locale (e.g. "de_DE"), UXP version and plugin version.
 */
export async function getHostInfo(): Promise<HostInfo> {
    return {
        appName: uxp.host.name,
        appVersion: uxp.host.version,
        uiLocale: uxp.host.uiLocale,
        uxpVersion: uxp.versions.uxp,
        pluginVersion: uxp.versions.plugin,
    };
}
