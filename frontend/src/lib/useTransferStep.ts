import { useRef } from 'react';
import { apiJson, newSubmitKey } from './api';
import { getSync, syncNow } from './offline/sync';
import { sealPin, type Pin } from './pin';
import { cameLate, requestPin, stepPin, TRANSFERS_EVENT, type Request, type StepBody, type TransferDetails } from './transfers';
import { getUser } from './session';

/** `key`: the number under which Invex saves `text` once. */
export type LastSent = { text: string; key: string };
type Answer = TransferDetails & { /** Deleted products that are in Products again. */ back?: string[] };

/**
 * The steps of a transfer that need a connection. The same again after a lost answer is counted once: then there is no `data` in
 * the answer. `pin`: on a shared device, who does it. `before`: what was sent last, when the page kept it with `keep`.
 */
export function useTransferStep(before?: LastSent, keep?: (sent: LastSent) => Promise<unknown>) {
  const sent = useRef(before ?? { text: '', key: '' });
  async function post(path: string, body: object, pin: Pin | undefined, about: (key: string) => [string, unknown[]]) {
    const text = path + JSON.stringify(body);
    const key = sent.current.text === text ? sent.current.key : newSubmitKey();
    sent.current = { text, key };
    await keep?.(sent.current);
    const who = pin && await sealPin(getSync().snapshot?.pin_key, pin, ...about(key));
    const changed = () => { window.dispatchEvent(new Event(TRANSFERS_EVENT)); void syncNow(); }; // this device keeps the stock and the open transfers too
    try {
      const { data } = await apiJson<{ data?: Answer }>(path, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ ...body, who }) });
      changed();
      return data;
    } catch (e: any) {
      if (cameLate(e)) changed();
      throw e;
    }
  }
  return {
    request: (body: Request, pin?: Pin) => post('/transfers/request', body, pin, (key) => requestPin(key, getUser()!.device!.id, body)),
    step: (id: number, step: string, body: StepBody, pin?: Pin) => post(`/transfers/${id}/${step}`, body, pin, () => stepPin(id, step, body)),
  };
}
export type { Answer as TransferAnswer };
