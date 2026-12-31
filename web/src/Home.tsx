import { useEffect, useState } from "react";
import type { Ctx } from "./App";
import { money, duration, explain } from "./format";
import { Stage, listSales, readSale, type Sale } from "./sale";

export function status(s: Sale, now: number): string {
  if (s.stage === Stage.Launched) return "Trading";
  if (s.stage === Stage.Refunding) return "Refunded";
  if (s.stage === Stage.Bidding && now < s.deadline) return "Bidding";
  return "Settling";
}

export function Home({ ctx }: { ctx: Ctx | null }) {
  const [sales, setSales] = useState<Sale[]>();
  const [error, setError] = useState("");
  const now = Math.floor(Date.now() / 1000);
  const demo = ctx?.net.deployment.guests?.[0]?.sale;

  useEffect(() => {
    if (!ctx) return;
    const { pub, net } = ctx;
    listSales(pub, net.deployment)
      .then((all) => Promise.all(all.map((a) => readSale(pub, net.deployment, a))))
      .then((all) => setSales(all.sort((a, b) => b.deadline - a.deadline)))
      .catch((e) => setError(explain(e)));
  }, [ctx?.pub, ctx?.net]);

  return (
    <>
      <section className="hero">
        <div>
          <h1>Launch a token without showing anyone the bids</h1>
          <p>
            Buyers seal their price and amount. The contract finds one fair price on encrypted data, then opens the
            trading pool at that price. No cheap opening for bots, and nobody learns what you offered.
          </p>
          <p className="row">
            {demo ? (
              <a className="button" href={`#/sale/${demo}`}>
                See a finished sale as a bidder
              </a>
            ) : null}
            <a className={demo ? "quiet" : "button"} href="#/new">
              Start a sale
            </a>
          </p>
          {demo && <p className="muted">No wallet or test money needed to look around.</p>}
        </div>
        <Stagecraft />
      </section>

      <section>
        <h2>Sales</h2>
        {!ctx && <p>No contracts are deployed on BNB testnet yet. The README explains how to run the full app on your computer.</p>}
        {error && <p className="error">{error}</p>}
        {ctx && !sales && !error && <p>Loading sales…</p>}
        {sales?.length === 0 && <p>No sales yet. Start the first one.</p>}
        <ul className="sales">
          {sales?.map((s) => (
            <li key={s.address}>
              <a href={`#/sale/${s.address}`}>
                <strong>{s.name}</strong> <span className="muted">{s.symbol}, on {s.venue === "openfour" ? "OpenFour" : "Flap"}</span>
                <span className={`chip ${status(s, now).toLowerCase()}`}>{status(s, now)}</span>
                <span className="fact">
                  {s.stage === Stage.Launched
                    ? `${money(s.raised, s.quote)} raised`
                    : status(s, now) === "Bidding"
                      ? `${duration(s.deadline - now)} left`
                      : ""}
                </span>
                <span className="fact">{s.bidCount === 1 ? "1 sealed bid" : `${s.bidCount} sealed bids`}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section className="secrets">
        <h2>What stays secret</h2>
        <table>
          <thead>
            <tr>
              <th />
              <th>You</th>
              <th>Everyone else, including the creator</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>Your highest price</th>
              <td>Can see</td>
              <td className="sealed">Never</td>
            </tr>
            <tr>
              <th>Your bid amount</th>
              <td>Can see</td>
              <td className="sealed">Never, unless you share it with them</td>
            </tr>
            <tr>
              <th>Whether you won, and how much</th>
              <td>Can see</td>
              <td className="sealed">Never, until you unwrap or trade</td>
            </tr>
            <tr>
              <th>That you placed a bid, and the money you sent as cover</th>
              <td>Can see</td>
              <td>Can see</td>
            </tr>
            <tr>
              <th>Total raised and the final price</th>
              <td>After the sale</td>
              <td>After the sale</td>
            </tr>
          </tbody>
        </table>
        <p className="muted">
          Decryption is run by Zama's network of key holders. They follow the rules in the contract. If enough of them
          worked together against the rules, they could read bids.
        </p>
      </section>
    </>
  );
}

/** The idea in one picture: sealed bids in, one price out. */
function Stagecraft() {
  const bids = [64, 88, 40, 72, 56];
  return (
    <figure className="stagecraft" aria-label="Sealed bids go in. Only one number comes out: the total raised.">
      <div className="bids">
        {bids.map((h, i) => (
          <span key={i} className="folds" style={{ height: h }} />
        ))}
      </div>
      <figcaption>
        <span>Five sealed bids</span>
        <b>One number comes out: the total raised</b>
      </figcaption>
    </figure>
  );
}
