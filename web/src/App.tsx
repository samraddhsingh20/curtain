import { useCallback, useEffect, useMemo, useState } from "react";
import {
  connect,
  findNet,
  localWallets,
  publicClient,
  watchWallets,
  type Announced,
  type Net,
  type Pub,
  type Wallet,
} from "./chain";
import { explain, short } from "./format";
import { Home } from "./Home";
import { NewSale } from "./NewSale";
import { SalePage } from "./SalePage";

export type Ctx = { net: Net; pub: Pub; wallet: Wallet | null; askWallet: () => void; lookAs: (w: Wallet) => void };

const route = () => location.hash.replace(/^#\/?/, "").split("/");

export function App() {
  const [net, setNet] = useState<Net | null>();
  const [path, setPath] = useState(route);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    findNet().then(setNet);
    const onHash = () => {
      setPath(route());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const pub = useMemo(() => (net ? publicClient(net) : null), [net]);
  const askWallet = useCallback(() => setChoosing(true), []);

  if (net === undefined) return null;
  const ctx = net && pub ? { net, pub, wallet, askWallet, lookAs: setWallet } : null;

  return (
    <>
      <header className="top">
        <a className="brand" href="#/">
          <span className="folds" aria-hidden="true" />
          Curtain
        </a>
        <nav>
          <a href="#/new">New sale</a>
          {net && (
            <button className="quiet" onClick={askWallet}>
              {wallet?.guest ? `Looking as ${wallet.name}` : wallet ? (net.local ? wallet.name : short(wallet.address)) : "Connect wallet"}
            </button>
          )}
        </nav>
      </header>
      {net && (
        <p className="notice">
          {net.local
            ? "Local demo chain. Values here are simulated, not encrypted. BNB testnet uses real encryption."
            : "BNB testnet, with test money only. Bids are really encrypted and pools open through Flap or OpenFour. Not audited."}
        </p>
      )}
      <main>
        {!ctx ? (
          <Home ctx={null} />
        ) : path[0] === "new" ? (
          <NewSale ctx={ctx} />
        ) : path[0] === "sale" && /^0x[0-9a-fA-F]{40}$/.test(path[1] ?? "") ? (
          <SalePage key={path[1]} ctx={ctx} address={path[1] as `0x${string}`} />
        ) : (
          <Home ctx={ctx} />
        )}
      </main>
      {choosing && ctx && (
        <WalletDialog
          ctx={ctx}
          onDone={(w) => {
            if (w) setWallet(w);
            setChoosing(false);
          }}
        />
      )}
    </>
  );
}

function WalletDialog({ ctx, onDone }: { ctx: Ctx; onDone: (w: Wallet | null) => void }) {
  const { net, pub } = ctx;
  const [found, setFound] = useState<Announced[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locals = useMemo(() => (net.local ? localWallets(net, pub) : []), [net, pub]);

  useEffect(
    () => watchWallets((w) => setFound((all) => (all.some((x) => x.info.uuid === w.info.uuid) ? all : [...all, w]))),
    [],
  );

  return (
    <dialog
      ref={(d) => {
        if (d && !d.open) d.showModal();
      }}
      onClose={() => onDone(null)}
      onClick={(e) => e.target === e.currentTarget && onDone(null)}
    >
      <h2>{net.local ? "Choose a test wallet" : "Connect a wallet"}</h2>
      <div className="choices">
        {locals.map((w) => (
          <button key={w.address} onClick={() => onDone(w)}>
            {w.name} <small>{short(w.address)}</small>
          </button>
        ))}
        {!net.local &&
          found.map((w) => (
            <button
              key={w.info.uuid}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                connect(net, pub, w)
                  .then(onDone)
                  .catch((e) => setError(explain(e)))
                  .finally(() => setBusy(false));
              }}
            >
              <img src={w.info.icon} alt="" width={24} height={24} /> {w.info.name}
            </button>
          ))}
      </div>
      {!net.local && found.length === 0 && <p>No wallet found in this browser. Install one, such as MetaMask, and reload.</p>}
      {error && <p className="error">{error}</p>}
      <button className="quiet" onClick={() => onDone(null)}>
        Close
      </button>
    </dialog>
  );
}
