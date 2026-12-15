import { loginAction, signupAction } from '../actions';

export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="auth">
      <h1>AI Web Agents</h1>
      <p className="muted">Agents that read the web for you and prove every lead with a screenshot and a source link.</p>
      {error && <div className="alert error">{error}</div>}
      <div className="two">
        <form action={loginAction} className="panel">
          <h2 style={{ marginTop: 0 }}>Sign in</h2>
          <label htmlFor="li-email">Email</label>
          <input id="li-email" name="email" type="email" required autoComplete="email" />
          <label htmlFor="li-password">Password</label>
          <input id="li-password" name="password" type="password" required autoComplete="current-password" />
          <p><button type="submit">Sign in</button></p>
        </form>
        <form action={signupAction} className="panel">
          <h2 style={{ marginTop: 0 }}>Create an account</h2>
          <label htmlFor="su-company">Company</label>
          <input id="su-company" name="company" required />
          <label htmlFor="su-email">Email</label>
          <input id="su-email" name="email" type="email" required autoComplete="email" />
          <label htmlFor="su-password">Password (10 characters or more)</label>
          <input id="su-password" name="password" type="password" minLength={10} required autoComplete="new-password" />
          <p><button type="submit">Create account</button></p>
        </form>
      </div>
    </main>
  );
}
