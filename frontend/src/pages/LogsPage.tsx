import { useSearchParams } from 'react-router-dom';
import ActivityLogPage from '@/pages/ActivityLogPage';
import AuditLogsPage from '@/pages/AuditLogsPage';

const TABS = [['activity', 'Activity'], ['audit', 'Data changes']] as const;

/** Super-admin Logs: user actions (Activity) and row-level audit trail (Data changes) under one nav entry.
 *  The tab lives in `?tab=` so links and the back button keep working. */
export default function LogsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'audit' ? 'audit' : 'activity';

  return (
    <>
      <div className="tab-bar logs-tabs" role="tablist" aria-label="Log type">
        {TABS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} onClick={() => setParams(key === 'activity' ? {} : { tab: key }, { replace: true })}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'audit' ? <AuditLogsPage /> : <ActivityLogPage />}
    </>
  );
}
