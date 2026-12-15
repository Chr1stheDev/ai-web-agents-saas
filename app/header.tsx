import { logoutAction } from './actions';

export function Header({ company, plan }: { company: string; plan: string }) {
  return (
    <header className="top">
      <a className="brand" href="/dashboard">AI Web Agents</a>
      <nav>
        <span className="muted">{company}</span>
        <span className={`badge ${plan === 'pro' ? 'pro' : ''}`}>{plan}</span>
        <a href="/dashboard">Dashboard</a>
        <a href="/billing">Billing</a>
        <form action={logoutAction} className="inline"><button className="ghost" type="submit">Sign out</button></form>
      </nav>
    </header>
  );
}
