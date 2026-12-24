import type { Capability, InvexUser } from './session';

// The short guide after the first sign-in, and from the account menu. No screen in here.

export type GuideCard = { title: string; lines: string[] };

const FIND = 'Take a photo of the box, scan its barcode, or search by name. Enter how many, then press Done.';
const plus = (last: string): GuideCard => ({
  title: 'Everything starts with +',
  lines: ['Press + at the bottom of the page: Stock out for what you take, Stock in for what arrives, Send and Receive for another site, Count for what is on the shelf.', FIND, last],
});
/** Instead of that one, on a phone. */
const phonePlus = (last: string): GuideCard => ({
  title: 'Start with Today, or press +',
  lines: [
    'Today shows one thing to do at a time. Swipe up for the next one. A swipe changes nothing: use the button on the card.',
    '+ opens the camera. Choose at the bottom what you do: Stock in, Stock out, Count, Send or Receive.',
    'Hold the barcode in view, take a photo of the box, or press Search by name. Enter how many, then save.',
    last, 'All other pages are in Menu, at the bottom right.',
  ],
});
const HOME = 'On an iPhone or iPad: open Invex in Safari, press Share, then "Add to Home Screen". From then on open it from there, and sign in there once.';
const COMPUTER = 'On Android or a computer: choose "Install Invex" in the menu under your name, if it is there.';
const OFFLINE = 'Without internet you can go on: records are saved on this device and sent by themselves later. The label at the top says how many are waiting.';

const STAFF: GuideCard[] = [
  plus('A mistake? Press Undo right after saving, or in Records within 5 minutes.'),
  { title: 'See what there is to do', lines: [
    'Restock: what is low at your site, and what is ordered already.',
    'At 5 PM Invex asks whether everything is recorded. Record then what you took without scanning it.',
    'Transfers: what another site asks for, and what is on its way to you.',
  ] },
  { title: 'It works without internet', lines: [OFFLINE, 'Press that label to see them, or to send them now.', 'Sync before you log out: what was not sent is only on this device.'] },
  { title: 'Keep Invex at hand', lines: [HOME, COMPUTER, 'Turn on notifications on Restock or on your Profile. You then hear when something has to be ordered.'] },
];

/** On a shared iPad nobody is signed in by name, and it gets no notifications. */
const SHARED: GuideCard[] = [
  plus('Then tap your name and enter your PIN, so that the record is in your name. No PIN yet? Ask an admin.'),
  STAFF[1],
  { title: 'It works without internet', lines: [OFFLINE, 'Press that label to send them now.'] },
  { title: 'Invex on your own phone', lines: [HOME, 'Sign in there with your own username and password. On your Profile you can set your PIN and turn on notifications.'] },
];

const ADMIN: GuideCard[] = [
  plus('A mistake? Press Undo in Records. For a transfer press See the transfer there, then Reverse. When pieces of it were used since, count the product instead.'),
  { title: 'To review waits for you', lines: [
    'Write-offs, counts that are far off, and records that Invex could not save. The number in the menu says how many.',
    'Those change nothing until you decide. With "Not enough", "Expired lot" and the like the stock has changed already: look what happened, and correct it with a count.',
    'Missing pieces of a transfer are on the Transfers page. Open the transfer and say what became of them.',
  ] },
  { title: 'Restock and orders', lines: [
    'A product is on Restock when it is at or below its low level. You set the levels on the product.',
    'Choose Ordered, and enter how many and when they come. Nobody is reminded until that day.',
  ] },
  { title: 'People, iPads and cabinets', lines: [
    'Staff: add a person, and give them a site and a PIN.',
    'Shared iPads: open Invex on the iPad, sign in there, and press Share this device.',
    'Cabinet links: a sticker or a printed code on a cabinet that opens Stock out.',
  ] },
  { title: 'Keep Invex at hand', lines: [HOME, COMPUTER, 'Turn on notifications on Restock or on your Profile. You then hear when something has to be ordered.', OFFLINE] },
];

const SUPER_ADMIN: GuideCard[] = [
  { title: 'System shows whether Invex is well', lines: [
    'Every part has a card. "OK" needs nothing. "Check this" needs a look.',
    'You also see there who cannot sign in, what waits for an admin, and which devices have not synced for a day.',
  ] },
  { title: 'Backups', lines: [
    'The card Backups on System says when the last good one was made, and why one failed.',
    'Press Back up now before a big change.',
    'Putting a backup back is done on the server. The README says how.',
  ] },
  { title: 'People, sites and what happened', lines: [
    'Accounts: add staff and admins, and give staff a site. Sites: opening hours, and how many products are counted a day, if any.',
    'Reports: compare the sites. Logs: who did what, and when.',
    'You see every site, but moving stock is done by staff and admins.',
  ] },
  { title: 'Keep Invex at hand', lines: [HOME, COMPUTER, 'Turn on notifications on your Profile. You then hear when a backup fails.'] },
];

export function guideOf(can: (capability: Capability) => boolean, shared: boolean, phone = false) {
  const cards = shared ? SHARED : can('system.view') ? SUPER_ADMIN : can('sites.all') ? ADMIN : STAFF;
  return phone && can('stock.move') ? [phonePlus(cards[0].lines[2]), ...cards.slice(1)] : cards;
}

/** Once for each person, on whatever device, and once for each shared device. `seenHere`: this device remembers it. */
export const isGuideDue = (user: Pick<InvexUser, 'device' | 'guide_seen_at'>, seenHere: boolean) => !seenHere && (!!user.device || user.guide_seen_at === null);
