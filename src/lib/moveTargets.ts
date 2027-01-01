/**
 * IMAP Email MCP Server (Enterprise Fork): the only folders that mail may be moved to (MOVE_TARGETS, B105).
 *
 * @license MIT
 */

import type { AccountConfig, ToolConfig } from "../types/index.ts";
import { InputError } from "./errors.ts";

/** The names in quotes, for a message or a description. */
const quoted = (folders: readonly string[]): string => folders.map((folder) => `"${folder}"`).join(", ");

/**
 * Refuse a folder that the account's MOVE_TARGETS doesn't have, before anything is moved there.
 *
 * @param config The account's config.
 * @param folder The folder as the call names it. It must be written as in the setting, letter for letter: the server is then
 *   asked for just that name. Only INBOX counts in any case, as in IMAP.
 * @param field The argument that names it, for the error.
 */
export function checkMoveTarget(config: Pick<AccountConfig, "moveTargets">, folder: string, field: string): void {
	const { moveTargets } = config;
	/** The name to compare. */
	const written = (name: string): string => (name.toUpperCase() === "INBOX" ? "INBOX" : name);
	if (!moveTargets || moveTargets.some((target) => written(target) === written(folder))) return;
	throw new InputError(
		`${field} "${folder}" isn't allowed: MOVE_TARGETS allows only ${quoted(moveTargets)}, written just so. Nothing was changed`,
	);
}

/**
 * What a tool's description says of MOVE_TARGETS.
 *
 * @param config The tool list's config: the account's list, or every account's when they are the same, or each one's that has it.
 * @param allowed What it allows; the targets of a move or a copy unless another is given.
 * @return The sentence, with a leading space; "" when no account has the setting.
 */
export function moveTargetsHint(
	config: Pick<ToolConfig, "moveTargets" | "accountMoveTargets">,
	allowed = "only these folders as the target",
): string {
	const { moveTargets, accountMoveTargets } = config;
	if (moveTargets) return ` The user's MOVE_TARGETS allows ${allowed}, written just so: ${quoted(moveTargets)}.`;
	if (!accountMoveTargets?.length) return "";
	const each = accountMoveTargets.map(({ account, folders }) => `for ${account} ${quoted(folders)}`).join("; ");
	return ` The user's MOVE_TARGETS allows ${allowed}, written just so: ${each}.`;
}
