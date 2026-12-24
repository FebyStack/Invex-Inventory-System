import type { ReactNode } from 'react';
import type { Person, Snapshot } from '@/lib/offline/db';
import { wordsOf } from '@/lib/offline/unanswered';
import { leaveText } from '@/lib/offline/useSaveList';
import type { Pin } from '@/lib/pin';
import { isShared } from '@/lib/session';
import { ConfirmDialog } from '@/components/Modal';
import WhoAreYou from '@/components/scan/WhoAreYou';
import EnteredBefore from '@/components/stock/EnteredBefore';
import SameList from '@/components/stock/SameList';
import { FoundList, PackSizeDialog } from '@/pages/ScanPage';
import type { ListForm } from './useListForm';

/** What is asked over a list to send or to receive, or a count. `why`: this box may not be on it, in a dialog of the page. */
export default function ListDialogs({ list, stock, why, onPerson, onSave }: {
  list: Pick<ListForm, 'kind' | 'question' | 'answered' | 'add' | 'asking' | 'setAsking' | 'found' | 'form' | 'decide' | 'leaves' | 'leave' | 'stay' | 'twin' | 'answerTwin' | 'twice' | 'answerTwice'>;
  stock: Snapshot; why: ReactNode; onPerson: (person: Person) => boolean; onSave: (pin?: Pin) => Promise<string | void>;
}) {
  const { question, answered, found, form } = list;
  const enter = () => { if (isShared()) list.setAsking(true); else void onSave(); };
  return (
    <>
      {!found && question && (why
        || <PackSizeDialog box={question.box} onClose={answered} onSave={(pack) => { answered(); list.add(question.box, question.again, pack, true); }} />)}
      {list.asking && !found && <WhoAreYou people={stock.people ?? []} onPerson={onPerson} onPin={onSave} onClose={() => list.setAsking(false)} />}
      {list.twin && <SameList note={list.twin} onSame={() => list.answerTwin(true)} onOther={() => { list.answerTwin(false); enter(); }} />}
      {list.twice && <EnteredBefore twice={list.twice} onSame={() => list.answerTwice(true)} onOther={() => { if (list.answerTwice(false)) enter(); }} onClose={() => list.answerTwice(null)} />}
      {found && <FoundList what={wordsOf(list.kind).list} started={form.started} rows={form.rows} products={stock.products} onDecide={list.decide} />}
      {list.leaves && (
        <ConfirmDialog title={form.sent ? 'Leave this page?' : 'Leave without saving?'} danger confirmLabel="Leave" text={leaveText(list.kind, form.sent)} onConfirm={list.leave} onClose={list.stay} />
      )}
    </>
  );
}
