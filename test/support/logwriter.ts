// A process of its own that appends lines to a log file, for the test in which several share one (B61). Started with
// child_process.fork. Its arguments: the file, its size limit, this process's name and how many lines to write. It says
// "ready", writes them when told to go, and answers with the errors it met.
import { LogFile } from "../../src/lib/logFile.ts";

// The test gives all four.
const [path, maxBytes, name, count] = process.argv.slice(2) as [string, string, string, string];
const file = new LogFile(path, Number(maxBytes));

process.on("message", () => {
	const errors: string[] = [];
	for (let i = 0; i < Number(count); i++) {
		try {
			file.append(`${name} ${i} ${"x".repeat(80)}`);
		} catch (err) {
			errors.push((err as Error).message);
		}
	}
	process.send?.(errors);
	process.disconnect();
});
process.send?.("ready");
