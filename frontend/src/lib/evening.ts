import { manilaDay } from './offline/stock.ts';
import { read, write } from './offline/waiting.ts';

// The reminder at the end of the day: is everything recorded? From 5 PM to midnight in Manila, once a day for each person on
// a device (`owner`: session.ts, ownerId; a shared iPad is one). Kept on the device, so it needs no connection.

const KEY = 'invex_evening';
const FROM = 17;
const hour = (now: Date) => (now.getUTCHours() + 8) % 24; // Manila has no summer time

export const isEveningDue = (owner: number, now = new Date()) => hour(now) >= FROM && read<Record<string, string>>(KEY)?.[owner] !== manilaDay(now.toISOString());
export const eveningDone = (owner: number, now = new Date()) => write(KEY, { ...read<Record<string, string>>(KEY), [owner]: manilaDay(now.toISOString()) });
