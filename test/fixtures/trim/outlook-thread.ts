// B26's corpus: a synthetic 10-message Outlook-style conversation (no real mail; every name and address is example.com's).
// Each reply has its writer's sign-off block, then Outlook's underscores line and From:/Sent:/To:/Subject: block, then
// the whole message it answers, history included, as Outlook writes a reply.

import type { MockMessage } from '../../support/hoodiecrow.ts';

/** A writer, as the sign-off block and the headers give them. */
type Person = { name: string; address: string; title: string; phone: string };

const PEOPLE: [Person, Person] = [
  { name: 'Alice Example', address: 'alice@example.com', title: 'Project Manager | Example Inc.', phone: '+1 250 555 0100' },
  { name: 'Bob Example', address: 'bob@example.com', title: 'Site Manager | Example Builders', phone: '+1 250 555 0101' },
];

const PARAGRAPHS = [
  'We are ready to start on the back deck at 12 Example Road. Before we book the crew, could you confirm the size (4.8 by 3.6 metres) and that the railing will be glass rather than aluminium pickets?',
  'Confirmed on the size. The owners have gone with glass panels on the two long sides and aluminium pickets on the stair. I will send the revised drawing this afternoon.',
  'Thanks. With glass on two sides the quote goes up by about 1,900 dollars before tax; the panels take three weeks to arrive. Does the owner want to wait, or start the framing first?',
  'They are happy to start the framing first. Can the crew begin on the 21st? The owners are away that week, so the side gate code will be the usual one.',
  'The 21st works. We need the permit number before we pour the footings, and the inspector wants 48 hours notice. Has the city issued it yet?',
  'The permit came through this morning. I have put the number on the site sheet and booked the footing inspection for the 23rd at 10 am.',
  'Footings passed. One problem: the ledger board runs over the dryer vent, so we either move the vent or add a header. Moving it is cheaper by about 300 dollars.',
  'Move the vent, please. The owners agreed by phone. Can you send a photo once it is done so I can update the file?',
  'Vent moved and the framing is finished; photos are in the shared folder. The glass is due on the 4th, and we can install it on the 5th if the weather holds.',
  'Perfect, the 5th it is. I will tell the owners and send the final invoice once the glass is in. Thanks for keeping this on schedule.',
];

/** Message i's writer and the other person: they write in turn. */
const writers = (i: number): [me: Person, other: Person] => (i % 2 === 0 ? PEOPLE : [PEOPLE[1], PEOPLE[0]]);

const sentLine = (i: number): string => `Monday, December ${7 + i}, 2026 ${9 + (i % 3)}:${String(10 + i * 3).padStart(2, '0')} AM`;

/** The text (LF line endings) of each message, oldest first: the writer's own part, then the history it quotes. */
export function outlookThreadTexts(): string[] {
  const texts: string[] = [];
  for (let i = 0; i < PARAGRAPHS.length; i++) {
    const [me, other] = writers(i);
    let text = `Hi ${other.name.split(' ')[0]},\n\n${PARAGRAPHS[i]}\n\nThanks,\n${me.name}\n${me.title}\n${me.phone}\n`;
    if (i > 0) {
      text +=
        '\n________________________________\n' +
        `From: ${other.name} <${other.address}>\n` +
        `Sent: ${sentLine(i - 1)}\n` +
        `To: ${me.name} <${me.address}>\n` +
        `Subject: ${i - 1 ? 'RE: ' : ''}Deck at 12 Example Road\n\n` +
        texts[i - 1];
    }
    texts.push(text);
  }
  return texts;
}

/** Each message's own part (what trimming must leave): up to its sign-off. */
export const outlookThreadOwn = (): string[] =>
  PARAGRAPHS.map((p, i) => `Hi ${writers(i)[1].name.split(' ')[0]},\n\n${p}\n`);

/** The messages as a mock IMAP folder holds them (CRLF), oldest first, linked by In-Reply-To and References. */
export function outlookThreadMessages(): MockMessage[] {
  return outlookThreadTexts().map((text, i) => {
    const [me, other] = writers(i);
    const refs = Array.from({ length: i }, (_, j) => `<deck-${j}@example.com>`).join(' ');
    const headers =
      `From: ${me.name} <${me.address}>\r\nTo: ${other.name} <${other.address}>\r\n` +
      `Subject: ${i ? 'RE: ' : ''}Deck at 12 Example Road\r\nDate: ${new Date(Date.UTC(2026, 11, 7 + i, 17)).toUTCString()}\r\n` +
      `Message-ID: <deck-${i}@example.com>\r\n` +
      (i ? `In-Reply-To: <deck-${i - 1}@example.com>\r\nReferences: ${refs}\r\n` : '') +
      'MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n';
    return { raw: `${headers}\r\n${text.replace(/\n/g, '\r\n')}`, internaldate: new Date(Date.UTC(2026, 11, 7 + i, 17)) };
  });
}
