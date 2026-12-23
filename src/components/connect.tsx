'use client';
import { useEffect, useState } from 'react';
import { api } from './api';

/** A personal token and the exact settings to paste into another assistant. */
export function Connect({ onClose }: { onClose: () => void }) {
  const [origin, setOrigin] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => setOrigin(location.origin), []);
  const url = `${origin}/mcp`;
  const shown = token || 'YOUR_TOKEN';
  const create = async () => {
    setError('');
    try { setToken((await api<{ token: string }>('/api/tokens', 'POST', {})).token); } catch (e) { setError((e as Error).message); }
  };
  const copy = async (name: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(name); } catch { setCopied(''); }
  };
  const cursor = JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2);
  const claude = JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AUTH}'], env: { AUTH: `Bearer ${shown}` } } } }, null, 2);
  const inspector = `npx @modelcontextprotocol/inspector --cli ${url} --transport http --header "Authorization: Bearer ${shown}" --method tools/list`;
  return (
    <div>
      <div className="dialoghead"><h2>Use Twiggy in another assistant</h2><button className="btn" onClick={onClose}>Close</button></div>
      <p>Twiggy speaks MCP, so Claude, Cursor and others can order for you with the same diet and allergy checks. First create a token for your account.</p>
      {token ? <><code className="code">{token}</code><p className="hint">This is shown once and works for 60 days. Anyone who has it can order as you.</p></> : <button className="btn solid" onClick={create}>Create a token</button>}
      {error && <p className="error" role="alert">{error}</p>}
      {([['Claude Desktop, in claude_desktop_config.json', claude], ['Cursor, in mcp.json', cursor], ['MCP Inspector, in a terminal', inspector]] as const).map(([name, text]) => (
        <section key={name}>
          <div className="dialoghead"><h3>{name}</h3><button className="link" onClick={() => copy(name, text)}>{copied === name ? 'Copied' : 'Copy'}</button></div>
          <code className="code" tabIndex={0}>{text}</code>
        </section>
      ))}
    </div>
  );
}
