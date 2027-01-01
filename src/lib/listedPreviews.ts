/**
 * IMAP Email MCP Server (Enterprise Fork): the previews of emails that are to be listed, from several folders, without those
 * that are gone by then (B139).
 *
 * @license MIT
 */

import type { FetchMessageObject, ImapFlow } from "imapflow";

import { openFolder } from "./folderCommands.ts";
import { fetchPreviews } from "./messageParts.ts";

/** Where an email is: its folder, and what was fetched of it there. */
type Place = { folder: string; msg: FetchMessageObject };

/** An email that is to be listed, and the places of its copies, which stand in for it when it is gone from its own. */
type Listed = Place & { others?: readonly Place[] };

/**
 * Read the preview of each email. One that is gone from its folder by then is taken from the next of its copies, and left out when
 * none is there any more.
 *
 * @param client The connected client. Each folder is opened read-only, and the previews are read with BODY.PEEK.
 * @param wanted The emails, in the order of the list.
 * @param onRead What else is to be read while a folder is open, if anything: it gets the folder and the UIDs that are there.
 * @return A promise of `listed`, the emails that are there, in the same order and each with its `preview`, and `gone`, how many were
 *   gone, a copy that was looked for too. It rejects as openFolder, fetchPreviews and `onRead` reject.
 */
export async function readListedPreviews<T extends Listed>(
	client: ImapFlow,
	wanted: readonly T[],
	onRead?: (folder: string, uids: number[]) => Promise<void>,
): Promise<{ listed: (T & { preview: string })[]; gone: number }> {
	const places = wanted.map((one) => ({ one, preview: undefined as string | undefined }));
	let unread = places;
	let gone = 0;
	// It ends: each round takes a copy off every email that is still without a preview.
	while (unread.length) {
		for (const folder of new Set(unread.map(({ one }) => one.folder))) {
			const here = unread.filter(({ one }) => one.folder === folder);
			await openFolder(client, folder, { readOnly: true });
			const shown = await fetchPreviews(
				client,
				here.map(({ one }) => one.msg),
			);
			for (const place of here) place.preview = shown.get(place.one.msg.uid);
			await onRead?.(folder, [...shown.keys()]);
		}
		const lost = unread.filter(({ preview }) => preview === undefined);
		gone += lost.length;
		unread = [];
		for (const place of lost) {
			const [next, ...others] = place.one.others ?? [];
			if (!next) continue;
			// With what else is known of the copy, such as its folder's place in the order.
			place.one = { ...place.one, ...next, others };
			unread.push(place);
		}
	}
	const listed = places.flatMap(({ one, preview }) => (preview === undefined ? [] : [{ ...one, preview }]));
	return { listed, gone };
}
