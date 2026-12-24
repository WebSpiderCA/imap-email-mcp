// Test support: bash, for the tests that run a shell script.
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Finds bash: Git for Windows' on Windows (usr\bin\bash.exe, not the bin\bash.exe wrapper, which puts its own directories
 * ahead of a test's stand-ins on PATH), /bin/bash elsewhere.
 *
 * @return Its path; null when there is none.
 */
function findBash(): string | null {
	if (process.platform !== "win32") return existsSync("/bin/bash") ? "/bin/bash" : null;
	const file = join(process.env.ProgramFiles || "C:\\Program Files", "Git", "usr", "bin", "bash.exe");
	return existsSync(file) ? file : null;
}

/** bash's path, or null. */
export const BASH = findBash();
