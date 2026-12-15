import { connectSessionAction, createAgentAction, runNowAction } from '../actions';
import { Header } from '../header';
import { dashboardData } from '@/src/lib/queries';
import { requireSession } from '@/src/lib/session';

export const dynamic = 'force-dynamic';

const usd = (v: string | number | null) => `$${Number(v ?? 0).toFixed(4)}`;
const when = (d: Date | null) => (d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string; queued?: string; connected?: string }> }) {
  const { tenantId } = await requireSession();
  const params = await searchParams;
  const data = await dashboardData(tenantId);

  return (
    <>
      <Header company={data.tenant.name} plan={data.tenant.plan} />
      <main>
        {params.error && <div className="alert error">{params.error}</div>}
        {params.queued && <div className="alert info">Run queued. The worker picks it up within a few seconds.</div>}
        {params.connected && <div className="alert info">Session saved, encrypted. Only your agents can use it.</div>}

        <h1>Dashboard</h1>
        <p className="muted">Every result carries a screenshot of the page and a link to the source. Pages that could not be read are listed as unreadable, never guessed.</p>

        <div className="grid4">
          <div className="panel stat"><b>{data.agents.length} / {data.limit}</b><span>agents on the {data.tenant.plan} plan</span></div>
          <div className="panel stat"><b>{data.results.length}</b><span>results, hottest first</span></div>
          <div className="panel stat"><b>{data.unreadable.length}</b><span>sources unreadable</span></div>
          <div className="panel stat"><b>{usd(data.spend30d)}</b><span>spent in the last 30 days</span></div>
        </div>

        <h2>Agents</h2>
        <div className="panel">
          {data.agents.length === 0 ? (
            <p className="muted">No agents yet. Create the first one below.</p>
          ) : (
            <table>
              <thead><tr><th>Agent</th><th>Sources</th><th>Last run</th><th>New results</th><th>Cost</th><th /></tr></thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.id}>
                    <td><b>{a.name}</b><div className="reasons">{a.instruction}</div></td>
                    <td>{a.sources.length}</td>
                    <td>{a.last_status ? <span className={`badge ${a.last_status === 'done' ? 'ok' : a.last_status === 'failed' ? 'bad' : 'warn'}`}>{a.last_status}</span> : <span className="muted">never</span>}<div className="reasons">{when(a.last_started)}</div></td>
                    <td>{a.last_new ?? 0}</td>
                    <td>{usd(a.last_cost)}</td>
                    <td><form action={runNowAction}><input type="hidden" name="agentId" value={a.id} /><button type="submit">Run now</button></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <h2>Results</h2>
        <div className="results">
          {data.results.length === 0 && <p className="muted">No results yet.</p>}
          {data.results.map((r) => (
            <div className="panel result" key={r.id}>
              {r.has_evidence ? (
                <a href={`/api/evidence/result/${r.id}`} target="_blank"><img src={`/api/evidence/result/${r.id}`} alt={`Screenshot of ${host(r.source_url)}`} /></a>
              ) : (
                <div className="thumb-missing">no screenshot</div>
              )}
              <div>
                <b>{r.title}</b>
                {r.snippet && <div className="reasons">{r.snippet.slice(0, 180)}</div>}
                <div className="reasons">{r.reasons.join(' · ')} · read via {r.method} · agent {r.agent_name}</div>
                <div className="reasons"><a href={r.item_url ?? r.source_url} target="_blank" rel="noopener noreferrer">{r.item_url ?? r.source_url}</a></div>
              </div>
              <div className="score">{Number(r.score).toFixed(2)}</div>
            </div>
          ))}
        </div>

        <h2>Unreadable sources</h2>
        <div className="panel">
          {data.unreadable.length === 0 ? (
            <p className="muted">Every source was read.</p>
          ) : (
            <table>
              <thead><tr><th>Source</th><th>Reason</th><th>Last method</th><th>Detail</th><th>What was seen</th></tr></thead>
              <tbody>
                {data.unreadable.map((u) => (
                  <tr key={u.id}>
                    <td><a href={u.source_url} target="_blank" rel="noopener noreferrer">{host(u.source_url)}</a></td>
                    <td><span className="badge bad">{u.reason.replace('_', ' ')}</span></td>
                    <td>{u.last_method}</td>
                    <td className="reasons">{u.detail}</td>
                    <td>{u.shot_id ? <a href={`/api/evidence/unreadable/${u.shot_id}`} target="_blank">screenshot</a> : <span className="muted">none</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <h2>Recent runs</h2>
        <div className="panel">
          <table>
            <thead><tr><th>Agent</th><th>Started</th><th>Status</th><th>Requests</th><th>New</th><th>Unreadable</th><th>Cost</th></tr></thead>
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.id}>
                  <td>{r.agent_name}</td><td>{when(r.started_at)}</td><td>{r.status}</td><td>{r.attempts}</td><td>{r.new_results}</td><td>{r.sources_unreadable}</td><td>{usd(r.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="two" style={{ marginTop: 36 }}>
          <form action={createAgentAction} className="panel">
            <h2 style={{ marginTop: 0 }}>New agent</h2>
            <label htmlFor="name">Name</label>
            <input id="name" name="name" required placeholder="Austin commercial roofing" />
            <label htmlFor="instruction">What should it find, in plain words</label>
            <textarea id="instruction" name="instruction" placeholder="Commercial roofing jobs in Austin from the last 30 days" />
            <label htmlFor="sources">Sources, one URL per line</label>
            <textarea id="sources" name="sources" required placeholder="https://example.com/requests" />
            <div className="two">
              <div><label htmlFor="keywords">Keywords, comma separated</label><input id="keywords" name="keywords" required placeholder="commercial roofing" /></div>
              <div><label htmlFor="locations">Locations</label><input id="locations" name="locations" placeholder="Austin" /></div>
              <div><label htmlFor="maxAgeDays">Max age in days</label><input id="maxAgeDays" name="maxAgeDays" type="number" defaultValue={30} /></div>
              <div><label htmlFor="schedule">Run every (minutes)</label><input id="schedule" name="schedule" type="number" defaultValue={60} min={5} /></div>
            </div>
            <p><button type="submit">Create agent</button></p>
          </form>

          <form action={connectSessionAction} className="panel">
            <h2 style={{ marginTop: 0 }}>Connect your account on a site</h2>
            <p className="muted">For sources behind a login. The session is encrypted at rest and only ever loaded into your own agents&apos; isolated browser.</p>
            <label htmlFor="site">Site</label>
            <input id="site" name="site" required placeholder="https://members.example.com" />
            <label htmlFor="cookieName">Session cookie name</label>
            <input id="cookieName" name="cookieName" required />
            <label htmlFor="cookieValue">Session cookie value</label>
            <input id="cookieValue" name="cookieValue" required type="password" />
            <p><button type="submit">Save session</button></p>
          </form>
        </div>
      </main>
    </>
  );
}
