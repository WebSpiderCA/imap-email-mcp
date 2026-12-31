/**
 * IMAP Email MCP Server (Enterprise Fork): a tool's result that has an image beside its data (B82).
 *
 * @license MIT
 */

/** An image as an MCP result carries it: its bytes in base64 and its type. */
type ImageContent = { data: string; mimeType: string };

/** ImageResult: a handler's result with an image. server.ts gives the data as text, as any result, and then the image. */
export class ImageResult {
	private data: Record<string, unknown>;
	private image: ImageContent;

	/**
	 * Keeps both as they are given.
	 *
	 * @param data What the result says in words: which attachment it is, and its size.
	 * @param image Its bytes and type, for a second item beside the text.
	 */
	constructor(data: Record<string, unknown>, image: ImageContent) {
		this.data = data;
		this.image = image;
	}

	/** Gets the attachment's index, name, type and size, for the result's text. */
	public getData(): Record<string, unknown> {
		return this.data;
	}

	/** Gets the bytes in base64 and their type, for the result's image item. */
	public getImage(): ImageContent {
		return this.image;
	}
}
