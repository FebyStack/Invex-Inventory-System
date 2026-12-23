import type { ReactNode } from 'react';
import type { Person, Snapshot } from '@/lib/offline/db';
import { mayBeSaved } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { ConfirmDialog } from '@/components/Modal';
import WhoAreYou from '@/components/scan/WhoAreYou';
import { FoundList, PackSizeDialog } from '@/pages/ScanPage';
import type { ListForm } from './useListForm';

/** What is asked over a list to send or to receive. `why`: this box may not be on it, in a dialog of the page. `lost`: what leaving does. */
export default function ListDialogs({ list, stock, why, lost, onPerson, onPin }: {
  list: Pick<ListForm, 'question' | 'answered' | 'add' | 'asking' | 'setAsking' | 'found' | 'form' | 'decide' | 'leaves' | 'leave' | 'stay' | 'kind' | 'siteId'>;
  stock: Snapshot; why: ReactNode; lost: string; onPerson: (person: Person) => boolean; onPin: (pin: Pin) => Promise<string | void>;
}) {
  const { question, answered, found, form } = list;
  return (
    <>
      {!found && question && (why
        || <PackSizeDialog box={question.box} onClose={answered} onSave={(pack) => { answered(); list.add(question.box, question.again, pack, true); }} />)}
      {list.asking && !found && <WhoAreYou people={stock.people ?? []} onPerson={onPerson} onPin={onPin} onClose={() => list.setAsking(false)} />}
      {found && <FoundList started={form.started} rows={form.rows} products={stock.products} onDecide={list.decide} />}
      {list.leaves && (
        <ConfirmDialog title="Leave without saving?" danger confirmLabel="Leave"
          text={mayBeSaved(list.kind, list.siteId) ? 'This list may be saved already, because Invex did not answer. Look in Transfers before you enter it again.' : lost}
          onConfirm={list.leave} onClose={list.stay} />
      )}
    </>
  );
}
