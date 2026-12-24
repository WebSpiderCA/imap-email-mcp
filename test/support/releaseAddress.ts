// The address a release's tarball has on GitHub, from which people and the plugin start the server while it isn't on npm (R3.0c).
import { getTarballName } from "../../scripts/release-check.js";

/** Where GitHub keeps the files of this repository's releases, each version's under its tag. */
export const DOWNLOADS = "https://github.com/WebSpiderCA/imap-email-mcp/releases/download/";

/** What npx is given in front of the address. npm 12 takes no address without the option; npm 10 and 11 work with it too. */
export const NPX_OPTIONS = ["-y", "--allow-remote=root"];

/** The address of the tarball that the release workflow makes for this package.json. */
export const releaseAddress = (pkg: { name: string; version: string }): string =>
	`${DOWNLOADS}v${pkg.version}/${getTarballName(pkg)}`;
