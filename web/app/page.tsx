'use client';

import { type FormEvent, useEffect, useState } from 'react';

type User = { id: string; name: string; email: string; admin: boolean; active: boolean };
type Chat = { contact: string; contactName?: string; body: string; createdAt: string };
type Message = { id: string; incoming: boolean; body: string; status: string; createdAt: string; sender?: { name: string } };
type LoginState = User | null | undefined;

async function api<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const result = await fetch('/inbox-api/' + path, {
    method, cache: 'no-store',
    ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
  });
  const data = await result.json().catch(() => null);
  if (!result.ok) {
    if (result.status === 401) throw new Error('Unauthorized');
    throw new Error(typeof data?.message === 'string' ? data.message : 'Could not reach the inbox server.');
  }
  return data as T;
}

function values(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}

export default function Inbox() {
  const [user, setUser] = useState<LoginState>();
  const [error, setError] = useState('');
  const [chats, setChats] = useState<Chat[]>([]);
  const [contact, setContact] = useState('');
  const [thread, setThread] = useState<{ contact: string; messages: Message[] }>();
  const [search, setSearch] = useState('');
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [team, setTeam] = useState<User[] | null>(null);

  const messages = thread?.contact === contact ? thread.messages : [];
  const lastReceived = messages.findLast(message => message.incoming);
  const canReply = Boolean(lastReceived && Date.now() - Date.parse(lastReceived.createdAt) < 86_400_000);
  const currentChat = chats.find(chat => chat.contact === contact);

  useEffect(() => {
    api<User>('me').then(setUser).catch(() => setUser(null));
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    async function refresh() {
      try {
        const [list, latest] = await Promise.all([
          api<Chat[]>('chats'), contact ? api<Message[]>('chats/' + encodeURIComponent(contact)) : Promise.resolve([])
        ]);
        if (!active) return;
        setChats(list);
        if (contact) setThread({ contact, messages: latest });
      } catch (failure) {
        if (!active) return;
        if (failure instanceof Error && failure.message === 'Unauthorized') setUser(null);
        else setError('Could not refresh the inbox.');
      }
    }
    void refresh();
    const interval = setInterval(refresh, 3500);
    return () => { active = false; clearInterval(interval); };
  }, [user, contact]);

  async function run(action: () => Promise<void>) {
    setError('');
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Something went wrong.'); }
  }

  async function loadTeam() { setTeam(await api<User[]>('team')); }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || !canReply || !reply.trim()) return;
    setSending(true);
    await run(async () => {
      const path = 'chats/' + encodeURIComponent(contact);
      await api(path, 'POST', { id: crypto.randomUUID(), text: reply });
      setReply('');
      setThread({ contact, messages: await api<Message[]>(path) });
    });
    setSending(false);
  }

  if (!user) return <main className="signin">
    <section className="login-card">
      <span className="brand-mark" aria-hidden="true">O</span>
      <h1>Onehaatbd Inbox</h1>
      {user === undefined ? <p>Checking session…</p> : <form onSubmit={event => {
        const data = values(event);
        void run(async () => {
          try { setUser(await api<User>('login', 'POST', data)); }
          catch (failure) {
            if (failure instanceof Error && failure.message === 'Unauthorized') throw new Error('Email or password is incorrect.');
            throw failure;
          }
        });
      }}>
        <label>Email<input name="email" type="email" autoComplete="username" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <button>Sign in</button>
      </form>}
      {error && <p role="alert" className="error">{error}</p>}
      <a href="/privacy-policy">Privacy policy</a>
    </section>
  </main>;

  return <main className="workspace">
    <header className="topbar">
      <strong><span className="brand-mark" aria-hidden="true">O</span> Onehaatbd Inbox</strong>
      <nav>
        <span>{user.name}</span>
        {user.admin && <button className="secondary" onClick={() => team ? setTeam(null) : void run(loadTeam)}>{team ? 'Inbox' : 'Team'}</button>}
        <button className="secondary" onClick={() => void run(async () => {
          await api('logout', 'POST');
          setUser(null); setTeam(null); setContact(''); setThread(undefined); setChats([]); setReply('');
        })}>Sign out</button>
      </nav>
    </header>
    {error && <p role="alert" className="error banner">{error}</p>}
    {team ? <section className="team">
      <h1>Team members</h1>
      <form className="member-form" onSubmit={event => {
        const form = event.currentTarget;
        const data = values(event);
        void run(async () => { await api('team', 'POST', data); form.reset(); await loadTeam(); });
      }}>
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Password<input name="password" type="password" minLength={12} required /></label>
        <button>Add member</button>
      </form>
      <ul className="members">{team.map(member => <li key={member.id}>
        <div><strong>{member.name}</strong><small>{member.email}</small></div>
        {member.admin ? <span>Admin</span> : <button className="secondary" onClick={() => void run(async () => {
          await api('team/' + member.id, 'PATCH', { active: !member.active }); await loadTeam();
        })}>{member.active ? 'Deactivate' : 'Activate'}</button>}
      </li>)}</ul>
    </section> : <div className="inbox">
      <aside className="sidebar">
        <h1>Conversations</h1>
        <input aria-label="Search conversations" placeholder="Search conversations" value={search} onChange={event => setSearch(event.target.value)} />
        <ul>{chats.filter(chat => `${chat.contactName ?? ''} ${chat.contact} ${chat.body}`.toLowerCase().includes(search.toLowerCase())).map(chat =>
          <li key={chat.contact}><button className={contact === chat.contact ? 'selected' : ''} aria-pressed={contact === chat.contact}
            onClick={() => { if (!sending) { setContact(chat.contact); setReply(''); } }}>
            <span>{chat.contactName || chat.contact}</span><small>{chat.body}</small>
          </button></li>)}</ul>
        {!chats.length && <p className="muted">No conversations yet.</p>}
      </aside>
      {contact ? <section className="chat">
        <header><h2>{currentChat?.contactName || contact}</h2><small>{contact}</small></header>
        <div className="messages">{messages.map(message => <article className={message.incoming ? 'incoming' : 'outgoing'} key={message.id}>
          <div>{message.body}</div>
          <small>{message.sender?.name && message.sender.name + ' · '}{new Date(message.createdAt).toLocaleString()}{!message.incoming && ' · ' + message.status}</small>
        </article>)}</div>
        <form className="composer" onSubmit={send}>
          <label>Reply<textarea value={reply} maxLength={4096} disabled={!canReply || sending} onChange={event => setReply(event.target.value)} /></label>
          <button disabled={!canReply || sending || !reply.trim()}>{sending ? 'Sending…' : 'Send'}</button>
          {!canReply && <small>{thread?.contact === contact ? 'A new WhatsApp message is needed to open the 24-hour text reply window.' : 'Loading conversation…'}</small>}
        </form>
      </section> : <section className="empty">Select a conversation to read and reply.</section>}
    </div>}
  </main>;
}
