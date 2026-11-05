import { createRoot } from 'react-dom/client';
import { setRpc } from '@/lib/chain';
import { rpcEndpoint } from '@/lib/rpc';
import Home from './page';
import './globals.css';

// The operator's RPC endpoints, validated; the public defaults if this fails.
try {
  const { rpc } = await (
    await fetch('/api/config', { cache: 'no-store' })
  ).json();
  setRpc({
    finney: rpcEndpoint(rpc.finney.ws),
    test: rpcEndpoint(rpc.test.ws),
  });
} catch {
  // keep the defaults
}
createRoot(document.getElementById('root')!).render(<Home />);
