import type { ReactNode } from 'react';
import { Fn, Formula, Frac, Gap, Inline, Limits, Note, Sb, Section, Sqrt, Sub, Sup, Terms, Why } from './parts';
import { LiveBates, LiveBlack76, LiveExpiry, LiveFeed, LiveFees, LiveSmile } from './LiveBoxes';

/*
 * Part 2: how every number is made. Each claim here was checked against the code named in its section's
 * `source` list (shown folded, "For developers"); keep them in step when the code changes.
 */

const A = ({ to, children }: { to: string; children: string }) => (
  <a href={`#${to}`} className="text-accent underline-offset-2 hover:underline">
    {children}
  </a>
);

// Recurring formula fragments.
const sigma = <mi mathvariant="normal" className="gi">σ</mi>;
const sqrtT = (
  <Sqrt>
    <mi>T</mi>
  </Sqrt>
);
const sigmaSqrtT = (
  <mrow>
    {sigma}
    {sqrtT}
  </mrow>
);
const N = (arg: ReactNode) => (
  <mrow>
    <mi>N</mi>
    <mo>(</mo>
    {arg}
    <mo>)</mo>
  </mrow>
);
const d1 = <Sb b={<mi>d</mi>} s={<mn>1</mn>} />;
const d2 = <Sb b={<mi>d</mi>} s={<mn>2</mn>} />;
const lnFK = (
  <mrow>
    <Fn>ln</Fn>
    <mo>(</mo>
    <mi>F</mi>
    <mo>/</mo>
    <mi>K</mi>
    <mo>)</mo>
  </mrow>
);
const phiD1 = (
  <mrow>
    <mi mathvariant="normal" className="gi">φ</mi>
    <mo>(</mo>
    {d1}
    <mo>)</mo>
  </mrow>
);
const sv = <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mi>v</mi>} />;
const muJ = <Sb b={<mi mathvariant="normal" className="gi">μ</mi>} s={<mi>J</mi>} />;
const sJ = <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mi>J</mi>} />;
const v0 = <Sb b={<mi>v</mi>} s={<mn>0</mn>} />;

// ---------------------------------------------------------------- data

export function DataSection() {
  return (
    <Section id="data" where={[['System: overall health, feed checks, data age and latency', '/system'], ['Status bar at the bottom of every page: connection and quote age'], ['Contract page: price and IV history']]} source={['internal/feed/feed.go', 'internal/state/store.go', 'internal/live/publisher.go', 'cmd/server/main.go', 'internal/api/history.go']} lead="Every number on the site starts from Deribit’s public market data. Two feeds, merged on our server and pushed to your browser once a second." aside={<LiveFeed />}>
      <Terms
        items={[
          ['Marks and IV, ~1/s', 'A WebSocket subscription to Deribit’s markprice.options channel per currency delivers the mark price and mark implied vol of every option that changed, batched about once a second, plus the spot index.'],
          ['Order books, every 10 s', 'A REST poll of get_book_summary_by_currency brings best bid and ask, open interest, 24h volume and each expiry’s forward. Bids and asks can therefore lag the marks by up to about 10 seconds; the “Bid/ask age” fact and the status bar show by how much.'],
          ['Forward between polls', 'Each expiry’s forward is refreshed from the live spot index times the basis (forward ÷ index) seen at the last poll.'],
          ['What is tracked', 'Expiries up to about 6 months out and strikes within ±40% of spot when the instrument list is loaded; the list is refreshed every hour and expired contracts are dropped.'],
          ['Derived on our server', <>Greeks and the implied vol of the bid and ask (<A to="black76">Black-76</A>, <A to="iv">IV</A>), and the <A to="bates">Bates model</A> fit once a minute.</>],
          ['Derived in your browser', 'SVI smiles and the surface, expiry facts, payoff, probability of profit, scenarios and hedge ideas.'],
          ['To your browser', 'The server publishes one batched diff per second over a WebSocket with sequence numbers; a gap triggers a full resync. If the WebSocket fails the page polls over HTTP every 10 seconds.'],
          ['History', 'A snapshot of the chain is written to TimescaleDB every minute by default. The contract page reads it at 15m, 1h, 4h, 24h and 7d ranges from raw snapshots and 1-minute, 15-minute and hourly roll-ups.'],
        ]}
      />
      <p>
        The mark is Deribit’s own fair value; it is not a traded price. Rule of thumb on this site: <span className="font-medium">marks drive the analytics</span> (IV, Greeks,
        smiles, the model) and <span className="font-medium">bid and ask drive simulated trades</span> (entry prices, fees, hedge costs).
      </p>
    </Section>
  );
}

// ---------------------------------------------------------------- Black-76

export function Black76Section() {
  return (
    <Section id="black76" where={[['Markets: Greek columns in the chain, Greeks on the contract page', '/'], ['Builder: the whole book’s Greeks', '/builder'], ['Builder, All books: Greeks per leg and per underlying', '/builder?view=books']]} source={['internal/compute/black76.go', 'internal/state/store.go', 'web/src/hedge/greeks.ts', 'web/src/position/model.ts']} lead="Deribit options are options on the expiry’s forward, settled in coin, and Deribit prices them with Black-76 at zero rates. So does this site." aside={<LiveBlack76 />}>
      <Why>Black-76 is the dictionary between a price and an implied vol, and the source of every Greek in the chain, the ticket and the builder.</Why>
      <Formula label="Black-76 call and put prices">
        <mi>C</mi>
        <mo>=</mo>
        <mi>F</mi>
        {N(d1)}
        <mo>−</mo>
        <mi>K</mi>
        {N(d2)}
        <mo>,</mo>
        <Gap w="1.2em" />
        <mi>P</mi>
        <mo>=</mo>
        <mi>K</mi>
        {N(
          <mrow>
            <mo>−</mo>
            {d2}
          </mrow>,
        )}
        <mo>−</mo>
        <mi>F</mi>
        {N(
          <mrow>
            <mo>−</mo>
            {d1}
          </mrow>,
        )}
      </Formula>
      <Formula label="d1 and d2">
        {d1}
        <mo>=</mo>
        <Frac
          n={
            <>
              {lnFK}
              <mo>+</mo>
              <Sup b={sigma} p={<mn>2</mn>} />
              <mi>T</mi>
              <mo>/</mo>
              <mn>2</mn>
            </>
          }
          d={sigmaSqrtT}
        />
        <mo>,</mo>
        <Gap w="1.2em" />
        {d2}
        <mo>=</mo>
        {d1}
        <mo>−</mo>
        {sigmaSqrtT}
      </Formula>
      <p>
        F is the expiry’s forward, K the strike, σ the mark IV and T the days to expiry divided by 365, measured to 08:00 UTC on expiry day. Prices are in USD; the coin price is
        the USD price divided by F. No discounting is applied, matching Deribit.
      </p>
      <Sub title="Greeks and the units you see">
        <Terms
          items={[
            [
              'Delta',
              <>
                <Inline>
                  <mi>N</mi>
                  <mo>(</mo>
                  {d1}
                  <mo>)</mo>
                </Inline>{' '}
                for a call, <Inline>{N(d1)}<mo>−</mo><mn>1</mn></Inline> for a put. Per $1 move of the forward, i.e. coins of exposure per contract. The builder adds legs to “coins” of
                delta and multiplies by spot for a USD figure.
              </>,
            ],
            [
              'Gamma',
              <>
                <Inline>
                  {phiD1}
                  <mo>/</mo>
                  <mo>(</mo>
                  <mi>F</mi>
                  {sigmaSqrtT}
                  <mo>)</mo>
                </Inline>
                , change in delta per $1. The chain column shows this raw number. The ticket, builder and desk show <span className="font-medium">gamma per 1%</span> ={' '}
                <Inline>
                  <mi mathvariant="normal">Γ</mi>
                  <Sup b={<mi>S</mi>} p={<mn>2</mn>} />
                  <mo>/</mo>
                  <mn>100</mn>
                </Inline>
                : how many dollars of delta you gain or lose when the underlying moves 1% (the ticket uses the forward for S, the builder and desk the spot index).
              </>,
            ],
            [
              'Vega',
              <>
                <Inline>
                  <mi>F</mi>
                  {phiD1}
                  {sqrtT}
                  <mo>/</mo>
                  <mn>100</mn>
                </Inline>
                : USD per one vol point (IV 50% → 51%).
              </>,
            ],
            [
              'Theta',
              <>
                <Inline>
                  <mo>−</mo>
                  <mi>F</mi>
                  {phiD1}
                  {sigma}
                  <mo>/</mo>
                  <mo>(</mo>
                  <mn>2</mn>
                  {sqrtT}
                  <mo>)</mo>
                  <mo>/</mo>
                  <mn>365</mn>
                </Inline>
                : USD per calendar day, with forward and IV unchanged. Like Deribit, one day’s decay is capped at the option’s whole value.
              </>,
            ],
          ]}
        />
      </Sub>
      <p className="text-muted">
        φ is the standard normal density and N its cumulative distribution. The server’s delta, vega and theta were checked against Deribit’s published ticker Greeks to within about 0.1%.
      </p>
      <Limits>
        Black-76 assumes one constant volatility per contract. That is why each strike needs its own implied vol, and why the smile exists. Greeks here are “sticky strike”: they
        hold the contract’s IV fixed as the forward moves. The Bates <A to="bates">model delta</A> is a different, sticky-moneyness number.
      </Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- IV

export function IvSection() {
  return (
    <Section id="iv" where={[['Markets: the IV column, and bid/ask cells in IV mode', '/'], ['Volatility: smile dots and their bid-to-ask whiskers', '/vol'], ['Contract page: the IV chart']]} source={['internal/compute/black76.go (ImpliedVol)', 'internal/state/store.go (quoteIVLocked)']} lead="Implied volatility is the σ that makes Black-76 return a given price. It is the market’s price of an option, quoted in a unit that compares across strikes and expiries.">
      <Terms
        items={[
          ['Mark IV', 'Comes straight from Deribit’s mark stream. It is the IV everything analytical uses: Greeks, smiles, the surface, the model fit.'],
          ['Bid IV and ask IV', 'Solved on our server by bisection on Black-76 from the quoted coin price times the forward of the same order-book snapshot, so spot ticks between polls do not move them. They are left blank when there is no quote, when the price is at or below intrinsic value, or when the option has so little vega that one price tick would move the IV by more than 2 vol points.'],
          ['Model IV', <>The Bates model price for the contract, converted back to IV the same way (<A to="bates">Bates</A>).</>],
        ]}
      />
      <Why>Two options with the same IV are equally expensive in volatility terms, even if one costs $20 and the other $2,000. Bid/ask IV shows how wide the market is in vol points.</Why>
    </Section>
  );
}

// ---------------------------------------------------------------- smile

export function SmileSection() {
  return (
    <Section
      id="smile" where={[['Volatility: Smile', '/vol'], ['Markets: the selected expiry’s smile', '/']]} source={['web/src/vol/smile.ts', 'web/src/vol/svi.ts', 'web/src/features/vol/SmilePanel.tsx']}
      lead="The smile is mark IV plotted against strike for one expiry. The dots are market data; the curve through them is a fit made in your browser."
      aside={<LiveSmile />}
    >
      <Why>
        If Black-Scholes were right the smile would be flat. Its tilt (skew) says whether the market pays more for downside or upside protection; its curvature says how fat the
        tails are. A smooth curve also lets us read IV at points where no option is quoted, such as exactly at the money or at 25 delta.
      </Why>
      <Sub title="1. The points">
        <p>
          For each expiry the forward F and the time T are the medians across that expiry’s contracts (expiries under 6 hours are skipped). Only out-of-the-money options are kept:
          puts below the forward and calls at or above it, because they are the liquid side and carry the same IV information by put-call parity. Each point needs a mark IV and
          positive vega. The x-axis is log-moneyness
        </p>
        <Formula label="log-moneyness">
          <mi>k</mi>
          <mo>=</mo>
          <Fn>ln</Fn>
          <mo>(</mo>
          <mi>K</mi>
          <mo>/</mo>
          <mi>F</mi>
          <mo>)</mo>
        </Formula>
        <p>
          so 0 is at the money, −0.10 a strike about 10% below the forward. The Volatility page labels the axis with both k and the strike F·e<sup>k</sup> of the focused expiry. Bid
          and ask IV whiskers are drawn only where vega is at least 5% of the at-the-money vega and the quote IV lies between 0.4× and 2.5× the mark IV, which hides junk quotes in
          the wings.
        </p>
      </Sub>
      <Sub title="2. The SVI fit">
        <p>
          Each expiry is fitted with Gatheral’s raw SVI curve in total variance <Inline><mi>w</mi><mo>=</mo><Sup b={sigma} p={<mn>2</mn>} /><mi>T</mi></Inline>:
        </p>
        <Formula label="raw SVI">
          <mi>w</mi>
          <mo>(</mo>
          <mi>k</mi>
          <mo>)</mo>
          <mo>=</mo>
          <mi>a</mi>
          <mo>+</mo>
          <mi>b</mi>
          <mo>(</mo>
          <mi mathvariant="normal" className="gi">ρ</mi>
          <mo>(</mo>
          <mi>k</mi>
          <mo>−</mo>
          <mi>m</mi>
          <mo>)</mo>
          <mo>+</mo>
          <Sqrt>
            <Sup
              b={
                <>
                  <mo>(</mo>
                  <mi>k</mi>
                  <mo>−</mo>
                  <mi>m</mi>
                  <mo>)</mo>
                </>
              }
              p={<mn>2</mn>}
            />
            <mo>+</mo>
            <Sup b={sigma} p={<mn>2</mn>} />
          </Sqrt>
          <mo>)</mo>
        </Formula>
        <p>
          a sets the level, b the steepness of the wings, ρ the tilt, m the horizontal shift and σ the roundness of the bottom. The fit minimises a weighted squared error in total
          variance,
        </p>
        <Formula label="SVI objective">
          <munder>
            <mo>∑</mo>
            <mi>i</mi>
          </munder>
          <Sb b={<mi mathvariant="normal" className="gi">ω</mi>} s={<mi>i</mi>} />
          <Sup
            b={
              <>
                <mo>(</mo>
                <mi>w</mi>
                <mo>(</mo>
                <Sb b={<mi>k</mi>} s={<mi>i</mi>} />
                <mo>)</mo>
                <mo>−</mo>
                <Sb b={<mi>w</mi>} s={<mi>i</mi>} />
                <mo>)</mo>
              </>
            }
            p={<mn>2</mn>}
          />
          <mo>,</mo>
          <Gap w="1em" />
          <Sb b={<mi mathvariant="normal" className="gi">ω</mi>} s={<mi>i</mi>} />
          <mo>=</mo>
          <Frac
            n={
              <>
                <Fn>max</Fn>
                <mo>(</mo>
                <Sb b={<mtext>vega</mtext>} s={<mi>i</mi>} />
                <mo>/</mo>
                <Sb b={<mtext>vega</mtext>} s={<mtext>max</mtext>} />
                <mo>,</mo>
                <mn>0.02</mn>
                <mo>)</mo>
              </>
            }
            d={<Sb b={<mi>w</mi>} s={<mi>i</mi>} />}
          />
        </Formula>
        <p>
          Dividing by <Inline><Sb b={<mi>w</mi>} s={<mi>i</mi>} /></Inline> makes this, to first order, a vega-weighted squared error in IV; the 0.02 floor stops far wings from being
          ignored. For fixed (m, σ) the curve is linear in a, b·ρ and b, so those are solved exactly by weighted least squares with the no-negative-variance constraint{' '}
          <Inline><mi>a</mi><mo>+</mo><mi>b</mi><mi mathvariant="normal" className="gi">σ</mi><Sqrt><mn>1</mn><mo>−</mo><Sup b={<mi mathvariant="normal" className="gi">ρ</mi>} p={<mn>2</mn>} /></Sqrt><mo>≥</mo><mn>0</mn></Inline> (the
          Zeliade quasi-explicit method). Only (m, ln σ) is searched: a fixed 9 × 4 grid of starting points, then Nelder–Mead from the best three. It is deterministic, needs at least 5
          points, and refits at most every 5 seconds, skipping expiries whose quotes have not changed.
        </p>
      </Sub>
      <Sub title="3. What is reported">
        <Terms
          items={[
            ['Fit RMSE', 'Unweighted root-mean-square gap between mark IV and the curve, in vol points.'],
            ['ATM IV', 'The curve at k = 0, i.e. at the forward.'],
            ['25Δ RR and BF', <>Read off the curve at 25-delta (<A to="term">details</A>).</>],
            [
              'Butterfly arbitrage',
              <>
                Gatheral’s density condition{' '}
                <Inline>
                  <mi>g</mi>
                  <mo>(</mo>
                  <mi>k</mi>
                  <mo>)</mo>
                  <mo>=</mo>
                  <Sup
                    b={
                      <>
                        <mo>(</mo>
                        <mn>1</mn>
                        <mo>−</mo>
                        <mi>k</mi>
                        <mi>w</mi>
                        <mo>′</mo>
                        <mo>/</mo>
                        <mn>2</mn>
                        <mi>w</mi>
                        <mo>)</mo>
                      </>
                    }
                    p={<mn>2</mn>}
                  />
                  <mo>−</mo>
                  <Frac n={<Sup b={<mrow><mi>w</mi><mo>′</mo></mrow>} p={<mn>2</mn>} />} d={<mn>4</mn>} />
                  <mo>(</mo>
                  <Frac n={<mn>1</mn>} d={<mi>w</mi>} />
                  <mo>+</mo>
                  <Frac n={<mn>1</mn>} d={<mn>4</mn>} />
                  <mo>)</mo>
                  <mo>+</mo>
                  <Frac n={<mrow><mi>w</mi><mo>″</mo></mrow>} d={<mn>2</mn>} />
                  <mo>≥</mo>
                  <mn>0</mn>
                </Inline>{' '}
                is checked on 241 points across the quoted strikes plus a margin. Where it fails, the fitted curve implies a negative probability density and is not a valid price
                surface there.
              </>,
            ],
          ]}
        />
      </Sub>
      <Note>
        Three curves can appear on the smile chart. <span className="text-fg">Dots</span>: Deribit mark IV, the market. <span className="text-fg">Line</span>: SVI, a separate
        smooth fit per expiry that hugs the dots. <span className="text-fg">Diamonds</span>: the Bates model, one set of eight parameters for all expiries at once, so it fits
        less tightly but is internally consistent (<A to="bates">Bates</A>).
      </Note>
      <Limits>
        SVI is a curve-fitting device, not a model of how prices move. Beyond the quoted strikes it is extrapolating. A short expiry with few quotes can fit loosely; check the RMSE
        and the arbitrage pill before trusting a number read off the curve.
      </Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- surface

export function SurfaceSection() {
  return (
    <Section id="surface" where={[['Volatility: Surface heatmap', '/vol']]} source={['web/src/features/vol/logic.ts (buildGrid)', 'web/src/features/vol/Heatmap.tsx']} lead="The heatmap stacks every expiry’s SVI smile into one table: rows are expiries, columns are points across the smile.">
      <Terms
        items={[
          ['Moneyness columns', '15 columns of strike ÷ forward from 60% to 140% in equal steps, the middle one at the money. Each cell is that row’s SVI curve at k = ln(K/F).'],
          ['Delta-ish columns', 'Columns at fixed call deltas from 0.90 (a 10-delta put) to 0.10 (a 10-delta call). The strike for each delta is solved on each row’s own fitted curve with the Black-76 forward delta; if no strike gives that delta the column falls back to the moneyness grid.'],
          ['Strike labels', 'The same moneyness grid, labelled with the strikes of the focused expiry. Other rows sit at their own forward’s strikes, so the labels are exact only for the focused row.'],
          ['Faded cells with a corner mark', 'The point lies beyond the lowest or highest quoted strike of that expiry (by more than 0.005 in k): SVI is extrapolating and the number is not a market quote.'],
          ['Colour scale', 'Spans the 5th to 95th percentile of the cells inside quoted strikes (when there are at least 20), so a 0-day expiry’s extreme wings do not wash out the rest. Values beyond show in the end colour; every cell still prints its number.'],
        ]}
      />
      <Why>Reading down a column shows the term structure at a fixed moneyness or delta; reading across a row is that expiry’s smile. Hot cells are expensive volatility.</Why>
      <Limits>
        There is no interpolation between expiries: every row is a separate fit, and the surface is only as good as each row’s quotes. The surface exports (CSV and JSON) contain
        the same SVI curves and every market point.
      </Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- term

export function TermSection() {
  return (
    <Section id="term" where={[['Volatility: Term structure', '/vol'], ['Markets: Skew facts (risk reversal, butterfly)', '/']]} source={['web/src/vol/smile.ts', 'web/src/features/vol/TermStructure.tsx', 'web/src/features/chain/expiryStats.ts']} lead="How the at-the-money level, the skew and the wings change with time to expiry.">
      <Terms
        items={[
          ['ATM IV', 'Each fitted expiry’s SVI value at k = 0.'],
          [
            '25Δ risk reversal',
            <>
              IV of the 25-delta call minus IV of the 25-delta put, in vol points. The strikes are where the Black-76 forward call delta{' '}
              <Inline>
                <mi>N</mi>
                <mo>(</mo>
                <mo>(</mo>
                <mo>−</mo>
                <mi>k</mi>
                <mo>+</mo>
                <mi>w</mi>
                <mo>/</mo>
                <mn>2</mn>
                <mo>)</mo>
                <mo>/</mo>
                <Sqrt>
                  <mi>w</mi>
                </Sqrt>
                <mo>)</mo>
              </Inline>{' '}
              under the fitted curve equals 0.25 (call) and 0.75 (the −0.25 put). Negative means puts are bid over calls.
            </>,
          ],
          ['25Δ butterfly', 'The average of those two IVs minus ATM IV. Higher means fatter wings.'],
          ['Axis', 'Days to expiry on a square-root scale, which spreads out the crowded front expiries without hiding the back. A tick marks each listed expiry.'],
        ]}
      />
      <Why>Upward-sloping ATM IV (contango) is the calm-market norm; an inverted front end usually means the market expects something soon. A deeply negative risk reversal is demand for crash protection.</Why>
      <Note>
        The Markets page’s ATM IV and 25Δ risk reversal are computed differently, from raw marks rather than SVI: ATM IV is the mark IV of the listed strike nearest the
        forward, and the risk reversal interpolates mark IV linearly in delta between the two listed strikes around ±0.25. The two pages can therefore differ by a few tenths.
      </Note>
    </Section>
  );
}

// ---------------------------------------------------------------- Bates

export function BatesSection() {
  return (
    <Section
      id="bates" where={[['Volatility: Bates model and Bates fit by expiry', '/vol'], ['System: calibration time against its budget', '/system']]} source={['internal/model/calibrate.go', 'internal/model/optimize.go', 'internal/pricing/cf.go', 'internal/pricing/slice.go', 'internal/pricing/params.go', 'internal/api/model.go']}
      lead="One model for the whole surface. Every minute the server fits the Bates model (Heston stochastic volatility plus Merton jumps) to the live smiles of BTC and of ETH, then prices every listed option with it."
      aside={<LiveBates />}
    >
      <Why>
        SVI fits each expiry on its own. A single dynamic model has to explain all expiries with eight numbers, so where the market disagrees with it (a residual), that is a
        statement about relative value across strikes and expiries, not just about curve shape. It also gives a model delta that accounts for the smile.
      </Why>
      <Sub title="The model">
        <p>Under the pricing measure, with the forward F as the underlying and zero rates:</p>
        <Formula label="Bates dynamics">
          <Frac
            n={
              <>
                <mi>d</mi>
                <Sb b={<mi>F</mi>} s={<mi>t</mi>} />
              </>
            }
            d={<Sb b={<mi>F</mi>} s={<mrow><mi>t</mi><mo>−</mo></mrow>} />}
          />
          <mo>=</mo>
          <Sqrt>
            <Sb b={<mi>v</mi>} s={<mi>t</mi>} />
          </Sqrt>
          <mi>d</mi>
          <Sb b={<mi>W</mi>} s={<mi>t</mi>} />
          <mo>+</mo>
          <mo>(</mo>
          <Sup b={<mi>e</mi>} p={<mi>J</mi>} />
          <mo>−</mo>
          <mn>1</mn>
          <mo>)</mo>
          <mi>d</mi>
          <Sb b={<mi>N</mi>} s={<mi>t</mi>} />
          <mo>−</mo>
          <mi mathvariant="normal" className="gi">λ</mi>
          <mi>k</mi>
          <mi>d</mi>
          <mi>t</mi>
        </Formula>
        <Formula label="variance process">
          <mi>d</mi>
          <Sb b={<mi>v</mi>} s={<mi>t</mi>} />
          <mo>=</mo>
          <mi mathvariant="normal" className="gi">κ</mi>
          <mo>(</mo>
          <mi mathvariant="normal" className="gi">θ</mi>
          <mo>−</mo>
          <Sb b={<mi>v</mi>} s={<mi>t</mi>} />
          <mo>)</mo>
          <mi>d</mi>
          <mi>t</mi>
          <mo>+</mo>
          {sv}
          <Sqrt>
            <Sb b={<mi>v</mi>} s={<mi>t</mi>} />
          </Sqrt>
          <mi>d</mi>
          <Sb b={<mi>Z</mi>} s={<mi>t</mi>} />
          <mo>,</mo>
          <Gap w="1em" />
          <mi>d</mi>
          <mi>W</mi>
          <mi>d</mi>
          <mi>Z</mi>
          <mo>=</mo>
          <mi mathvariant="normal" className="gi">ρ</mi>
          <mi>d</mi>
          <mi>t</mi>
        </Formula>
        <Formula label="jumps">
          <mi>J</mi>
          <mo>∼</mo>
          <mi mathvariant="normal">N</mi>
          <mo>(</mo>
          {muJ}
          <mo>,</mo>
          <Sup b={sJ} p={<mn>2</mn>} />
          <mo>)</mo>
          <mo>,</mo>
          <Gap w="1em" />
          <mi>k</mi>
          <mo>=</mo>
          <Sup
            b={<mi>e</mi>}
            p={
              <>
                {muJ}
                <mo>+</mo>
                <Sup b={sJ} p={<mn>2</mn>} />
                <mo>/</mo>
                <mn>2</mn>
              </>
            }
          />
          <mo>−</mo>
          <mn>1</mn>
          <mo>,</mo>
          <Gap w="1em" />
          <mi>N</mi>
          <mo>∼</mo>
          <mtext>Poisson</mtext>
          <mo>(</mo>
          <mi mathvariant="normal" className="gi">λ</mi>
          <mo>)</mo>
        </Formula>
        <Terms
          items={[
            [<>v₀</>, 'Variance today; √v₀ is the instantaneous vol.'],
            ['κ (kappa)', 'Speed at which variance reverts to θ. Higher means vol shocks fade faster, flattening the term structure.'],
            ['θ (theta)', 'Long-run variance; √θ is the vol long expiries drift toward.'],
            ['σᵥ (sigma_v)', 'Volatility of variance. More of it means more smile curvature.'],
            ['ρ (rho)', 'Correlation of price and variance shocks. Negative tilts the smile toward puts (skew).'],
            ['λ (lambda)', 'Expected number of jumps per year.'],
            ['μ_J (mu_j)', 'Mean log jump size. Negative means jumps tend to be down moves.'],
            ['σ_J (sigma_j)', 'Spread of log jump sizes. Jumps mostly shape the short-dated wings.'],
          ]}
        />
        <p className="text-muted">The −λk dt term compensates the jumps so the forward stays a martingale: the model never disagrees with the forward itself, only with the vols.</p>
      </Sub>
      <Sub title="Which quotes are fitted">
        <p>
          From the full chain, a contract enters the fit only if it is at least 7 days from expiry (shorter expiries have smiles one parameter set cannot fit), has open interest, a
          two-sided book with a bid IV and an ask IV, and a mark IV. Only the out-of-the-money side is used (puts below the forward, calls at or above), and only where the
          out-of-the-money delta, computed from the mark IV, is at least 0.05: the far wings are noise. Each expiry uses its average time to expiry. At least 16 points over at least
          2 expiries are required, or the fit is skipped. When there are more than 200 points, an evenly spaced 200 go into the optimiser; the RMSE is reported on all of them.
        </p>
      </Sub>
      <Sub title="Why expiries under 7 days use SVI instead">
        <p>
          A 1 to 6 day smile is steep: the wing IV can double within a few percent of the forward. One Bates parameter set has to price those and the months-out expiries
          together, and it cannot bend that far: when short expiries are let in, vol-of-vol (σ<sub>v</sub>) and jump intensity (λ) run to the edges of their bounds and the
          long expiries fit worse. Left out, the model&apos;s curve on a short expiry is an extrapolation that misses the market by many vol points (tens of points within hours of
          expiry). So the fit stops at 7 days, the per-expiry status reads “Not calibrated” there, and the Markets smile draws a short expiry&apos;s own SVI fit as its reference
          curve instead (<A to="smile">The volatility smile</A>). Under 6 hours to expiry there is no reference curve at all.
        </p>
      </Sub>
      <Sub title="The objective">
        <Formula label="calibration loss">
          <mi>L</mi>
          <mo>=</mo>
          <Frac
            n={
              <>
                <munder>
                  <mo>∑</mo>
                  <mi>i</mi>
                </munder>
                <Sb b={<mtext>vega</mtext>} s={<mi>i</mi>} />
                <Sup
                  b={
                    <>
                      <mo>(</mo>
                      <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mrow><mtext>model</mtext><mo>,</mo><mi>i</mi></mrow>} />
                      <mo>−</mo>
                      <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mrow><mtext>mark</mtext><mo>,</mo><mi>i</mi></mrow>} />
                      <mo>)</mo>
                    </>
                  }
                  p={<mn>2</mn>}
                />
              </>
            }
            d={
              <>
                <munder>
                  <mo>∑</mo>
                  <mi>i</mi>
                </munder>
                <Sb b={<mtext>vega</mtext>} s={<mi>i</mi>} />
              </>
            }
          />
          <mo>+</mo>
          <mn>2</mn>
          <mo>·</mo>
          <Sup b={<mn>10</mn>} p={<mrow><mo>−</mo><mn>6</mn></mrow>} />
          <Sup
            b={
              <>
                <mo>(</mo>
                <Frac
                  n={
                    <>
                      <Fn>max</Fn>
                      <mo>(</mo>
                      <mn>0</mn>
                      <mo>,</mo>
                      <Sup b={sv} p={<mn>2</mn>} />
                      <mo>−</mo>
                      <mn>2</mn>
                      <mi mathvariant="normal" className="gi">κ</mi>
                      <mi mathvariant="normal" className="gi">θ</mi>
                      <mo>)</mo>
                    </>
                  }
                  d={<Sup b={sv} p={<mn>2</mn>} />}
                />
                <mo>)</mo>
              </>
            }
            p={<mn>2</mn>}
          />
        </Formula>
        <p>
          The error is measured in implied vol (decimal), weighted by each option’s Black-76 vega at its mark IV, so liquid near-the-money options count most. Each model price is
          turned into an IV by a bracketed Newton solve started at the market IV. The second term is a soft penalty for breaking the Feller condition 2κθ ≥ σᵥ²; it is
          deliberately weak because crypto surfaces usually fit best with Feller violated, and the pricer stays stable there.
        </p>
      </Sub>
      <Sub title="The optimiser">
        <p>
          Bounded Nelder–Mead: the eight parameters are mapped linearly onto a unit cube between the bounds shown in the live box, and the simplex is clamped to the cube. Each fit
          has a 3-second budget per underlying, with up to 5 restarts at a halved step, stopping when a restart improves the loss by less than 0.1%. The fit warm-starts from the
          previous minute’s parameters; the very first one starts from a typical crypto surface scaled to the vega-weighted average market variance. BTC is fitted, then ETH,
          every minute (the first run 5 seconds after the server starts); the page polls the result every 60 seconds.
        </p>
        <Formula label="RMSE">
          <mtext>RMSE</mtext>
          <mo>=</mo>
          <mn>100</mn>
          <mo>×</mo>
          <Sqrt>
            <Frac n={<mn>1</mn>} d={<mi>n</mi>} />
            <munder>
              <mo>∑</mo>
              <mi>i</mi>
            </munder>
            <Sup
              b={
                <>
                  <mo>(</mo>
                  <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mrow><mtext>model</mtext><mo>,</mo><mi>i</mi></mrow>} />
                  <mo>−</mo>
                  <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mrow><mtext>mark</mtext><mo>,</mo><mi>i</mi></mrow>} />
                  <mo>)</mo>
                </>
              }
              p={<mn>2</mn>}
            />
          </Sqrt>
          <Gap w="0.4em" />
          <mtext>vol points</mtext>
        </Formula>
      </Sub>
      <Sub title="How a model price is computed">
        <p>
          With <Inline><mi>X</mi><mo>=</mo><Fn>ln</Fn><mo>(</mo><Sb b={<mi>F</mi>} s={<mi>T</mi>} /><mo>/</mo><Sb b={<mi>F</mi>} s={<mn>0</mn>} /><mo>)</mo></Inline>, the
          Bates characteristic function{' '}
          <Inline>
            <mi mathvariant="normal" className="gi">φ</mi>
            <mo>(</mo>
            <mi>u</mi>
            <mo>)</mo>
            <mo>=</mo>
            <mi>E</mi>
            <mo>[</mo>
            <Sup b={<mi>e</mi>} p={<mrow><mi>i</mi><mi>u</mi><mi>X</mi></mrow>} />
            <mo>]</mo>
          </Inline>{' '}
          is known in closed form: the Heston part in Albrecher’s “little trap” form, which has no branch-cut problems at any maturity, times the Merton jump part.
        </p>
        <details className="rounded-md border border-line px-3 py-2">
          <summary className="cursor-pointer text-muted">Show the characteristic function</summary>
          <Formula label="characteristic function">
            <Fn>ln</Fn>
            <mi mathvariant="normal" className="gi">φ</mi>
            <mo>(</mo>
            <mi>u</mi>
            <mo>)</mo>
            <mo>=</mo>
            <mi>C</mi>
            <mo>+</mo>
            <mi>D</mi>
            {v0}
            <mo>+</mo>
            <mi mathvariant="normal" className="gi">λ</mi>
            <mi mathvariant="normal" className="gi">τ</mi>
            <mo>(</mo>
            <Sup
              b={<mi>e</mi>}
              p={
                <>
                  <mi>i</mi>
                  <mi>u</mi>
                  {muJ}
                  <mo>−</mo>
                  <Sup b={<mi>u</mi>} p={<mn>2</mn>} />
                  <Sup b={sJ} p={<mn>2</mn>} />
                  <mo>/</mo>
                  <mn>2</mn>
                </>
              }
            />
            <mo>−</mo>
            <mn>1</mn>
            <mo>−</mo>
            <mi>i</mi>
            <mi>u</mi>
            <mi>k</mi>
            <mo>)</mo>
          </Formula>
          <Formula label="Heston terms">
            <mi>b</mi>
            <mo>=</mo>
            <mi mathvariant="normal" className="gi">κ</mi>
            <mo>−</mo>
            <mi mathvariant="normal" className="gi">ρ</mi>
            {sv}
            <mi>i</mi>
            <mi>u</mi>
            <mo>,</mo>
            <Gap />
            <mi>d</mi>
            <mo>=</mo>
            <Sqrt>
              <Sup b={<mi>b</mi>} p={<mn>2</mn>} />
              <mo>+</mo>
              <Sup b={sv} p={<mn>2</mn>} />
              <mo>(</mo>
              <Sup b={<mi>u</mi>} p={<mn>2</mn>} />
              <mo>+</mo>
              <mi>i</mi>
              <mi>u</mi>
              <mo>)</mo>
            </Sqrt>
            <mo>,</mo>
            <Gap />
            <mi>g</mi>
            <mo>=</mo>
            <Frac n={<><mi>b</mi><mo>−</mo><mi>d</mi></>} d={<><mi>b</mi><mo>+</mo><mi>d</mi></>} />
          </Formula>
          <Formula label="C and D">
            <mi>D</mi>
            <mo>=</mo>
            <Frac n={<><mi>b</mi><mo>−</mo><mi>d</mi></>} d={<Sup b={sv} p={<mn>2</mn>} />} />
            <Frac
              n={
                <>
                  <mn>1</mn>
                  <mo>−</mo>
                  <Sup b={<mi>e</mi>} p={<mrow><mo>−</mo><mi>d</mi><mi mathvariant="normal" className="gi">τ</mi></mrow>} />
                </>
              }
              d={
                <>
                  <mn>1</mn>
                  <mo>−</mo>
                  <mi>g</mi>
                  <Sup b={<mi>e</mi>} p={<mrow><mo>−</mo><mi>d</mi><mi mathvariant="normal" className="gi">τ</mi></mrow>} />
                </>
              }
            />
            <mo>,</mo>
            <Gap />
            <mi>C</mi>
            <mo>=</mo>
            <Frac n={<><mi mathvariant="normal" className="gi">κ</mi><mi mathvariant="normal" className="gi">θ</mi></>} d={<Sup b={sv} p={<mn>2</mn>} />} />
            <mo>[</mo>
            <mo>(</mo>
            <mi>b</mi>
            <mo>−</mo>
            <mi>d</mi>
            <mo>)</mo>
            <mi mathvariant="normal" className="gi">τ</mi>
            <mo>−</mo>
            <mn>2</mn>
            <Fn>ln</Fn>
            <Frac
              n={
                <>
                  <mn>1</mn>
                  <mo>−</mo>
                  <mi>g</mi>
                  <Sup b={<mi>e</mi>} p={<mrow><mo>−</mo><mi>d</mi><mi mathvariant="normal" className="gi">τ</mi></mrow>} />
                </>
              }
              d={
                <>
                  <mn>1</mn>
                  <mo>−</mo>
                  <mi>g</mi>
                </>
              }
            />
            <mo>]</mo>
          </Formula>
        </details>
        <p>Prices come from the COS method of Fang and Oosterlee (2008), a Fourier-cosine expansion of the density of X on a truncated interval [a, b]:</p>
        <Formula label="COS price">
          <mi>V</mi>
          <mo>≈</mo>
          <Frac n={<mn>2</mn>} d={<><mi>b</mi><mo>−</mo><mi>a</mi></>} />
          <munderover>
            <mo>∑</mo>
            <mrow>
              <mi>j</mi>
              <mo>=</mo>
              <mn>0</mn>
            </mrow>
            <mrow>
              <mi>N</mi>
              <mo>−</mo>
              <mn>1</mn>
            </mrow>
          </munderover>
          <mo>′</mo>
          <Gap w="0.2em" />
          <Fn>Re</Fn>
          <mo>[</mo>
          <mi mathvariant="normal" className="gi">φ</mi>
          <mo>(</mo>
          <Sb b={<mi>u</mi>} s={<mi>j</mi>} />
          <mo>)</mo>
          <Sup b={<mi>e</mi>} p={<mrow><mo>−</mo><mi>i</mi><Sb b={<mi>u</mi>} s={<mi>j</mi>} /><mi>a</mi></mrow>} />
          <mo>]</mo>
          <Sb b={<mi>V</mi>} s={<mi>j</mi>} />
          <mo>,</mo>
          <Gap />
          <Sb b={<mi>u</mi>} s={<mi>j</mi>} />
          <mo>=</mo>
          <Frac n={<><mi>j</mi><mi mathvariant="normal" className="gi">π</mi></>} d={<><mi>b</mi><mo>−</mo><mi>a</mi></>} />
        </Formula>
        <p>
          <Inline><Sb b={<mi>V</mi>} s={<mi>j</mi>} /></Inline> are the cosine coefficients of the payoff{' '}
          <Inline><mi>F</mi><Sup b={<mi>e</mi>} p={<mi>x</mi>} /><mo>−</mo><mi>K</mi></Inline> over the region where it is positive. The calibrator uses N = 128 terms and
          [a, b] = c₁ ± 10·√(c₂ + √c₄), where the cumulants c₁, c₂, c₄ of X come from finite differences of ln φ. Because φ does not depend on the strike, one set of φ
          evaluations prices every strike of an expiry. The out-of-the-money option is priced directly and the other side follows from put-call parity C − P = F − K. Prices are
          undiscounted, like Deribit’s.
        </p>
      </Sub>
      <Sub title="What is published per contract">
        <Terms
          items={[
            ['Model IV', 'The model price converted to Black-76 IV. Computed for every listed contract, not only the fitted ones.'],
            ['Residual', 'Mark IV minus model IV, vol points. It feeds the per-expiry fit quality on the Volatility page.'],
            ['In range', 'The contract is inside the fitted region: at least 7 days and an out-of-the-money delta of at least 0.04. Outside it the model has no opinion on this site.'],
            ['Outside quotes', 'For in-range contracts, whether the model price (in coin) is below the bid or above the ask.'],
            ['Model delta', 'dPrice/dF by central difference (±0.01% of F) with the variance and parameters held fixed. Because the model works in forward-return coordinates this is a sticky-moneyness delta: as F rises, the strike slides down the smile. It is used by the hedge ideas where available.'],
          ]}
        />
      </Sub>
      <Limits>
        Treat the model as a smile interpolator, not a forecast. Parameters are re-fitted every minute and can jump; a parameter sitting at its bound (marked in the live box)
        means the optimiser wanted to go further and that parameter is not well identified. One parameter set for all expiries from 7 days to about 6 months cannot match every
        smile; that is the point of using it for relative value, but large residuals in one expiry can also mean the model, not the market, is wrong there. Expiries under 7
        days are not fitted.
      </Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- expiry facts

export function ExpiryStatsSection() {
  return (
    <Section id="expiry-stats" where={[['Markets: the facts row above the chain', '/']]} source={['web/src/features/chain/expiryStats.ts', 'web/src/lib/options.ts (summarizeExpiries)']} lead="The facts row on Markets, for the selected expiry. All use every tracked strike of the expiry, not just the rows on screen." aside={<LiveExpiry />}>
      <Sub title="Expected move and ATM straddle">
        <Formula label="expected move">
          <mtext>1σ move</mtext>
          <mo>=</mo>
          <mi>F</mi>
          <mo>·</mo>
          <Sb b={<mi mathvariant="normal" className="gi">σ</mi>} s={<mtext>ATM</mtext>} />
          <mo>·</mo>
          {sqrtT}
        </Formula>
        <p>
          F is the expiry’s forward, σ<sub>ATM</sub> the mark IV of the listed strike nearest the forward, T the time to 08:00 UTC on expiry in years of 365 days. If prices were
          lognormal, about 68% of outcomes would land inside ±1σ. The <span className="font-medium">ATM straddle</span> is the mid price of the call plus the put at the strike
          nearest the forward (the mark stands in for a side without a two-sided book): what the market actually charges for a move either way. For an at-the-money straddle,
          Black-76 gives about √(2/π) ≈ 0.8 times the 1σ move.
        </p>
        <Why>The straddle is the price of the move; the expected move is the size it implies. Compare either with how much you think the underlying will move.</Why>
      </Sub>
      <Sub title="Max pain">
        <Formula label="max pain">
          <munder>
            <mrow>
              <mi>arg</mi>
              <Gap w="0.2em" />
              <mi>min</mi>
            </mrow>
            <mi>S</mi>
          </munder>
          <munder>
            <mo>∑</mo>
            <mi>K</mi>
          </munder>
          <Sb b={<mtext>OI</mtext>} s={<mrow><mtext>call</mtext><mo>,</mo><mi>K</mi></mrow>} />
          <Fn>max</Fn>
          <mo>(</mo>
          <mi>S</mi>
          <mo>−</mo>
          <mi>K</mi>
          <mo>,</mo>
          <mn>0</mn>
          <mo>)</mo>
          <mo>+</mo>
          <Sb b={<mtext>OI</mtext>} s={<mrow><mtext>put</mtext><mo>,</mo><mi>K</mi></mrow>} />
          <Fn>max</Fn>
          <mo>(</mo>
          <mi>K</mi>
          <mo>−</mo>
          <mi>S</mi>
          <mo>,</mo>
          <mn>0</mn>
          <mo>)</mo>
        </Formula>
        <p>The listed strike S at which all open options of the expiry would pay out the least in total.</p>
        <Limits>Not a forecast. It ignores who holds the options and how they are hedged, and strikes outside the tracked ±40% band are not counted.</Limits>
      </Sub>
      <Sub title="Put/call OI and 25Δ risk reversal">
        <p>
          <span className="font-medium">Put/call OI</span> is total put open interest divided by total call open interest for the expiry; above 1 means more puts outstanding.
          The <span className="font-medium">25Δ risk reversal</span> here interpolates mark IV linearly in Black-76 delta between the two listed calls around +0.25 and the two puts
          around −0.25, then takes call IV minus put IV. Positive means calls are bid over puts.
        </p>
      </Sub>
    </Section>
  );
}

// ---------------------------------------------------------------- distribution

export function DistributionSection() {
  return (
    <Section id="distribution" where={[['Builder: the shaded hump behind the payoff', '/builder'], ['Builder: Implied PoP', '/builder']]} source={['web/src/features/builder/distribution.ts', 'web/src/position/model.ts (analyze)', 'web/src/features/builder/PayoffChart.tsx']} lead="The shaded hump behind the payoff chart, and the “Implied PoP” figure, use a market-implied lognormal distribution.">
      <Formula label="lognormal distribution">
        <Fn>ln</Fn>
        <Sb b={<mi>S</mi>} s={<mi>T</mi>} />
        <mo>∼</mo>
        <mi mathvariant="normal">N</mi>
        <mo>(</mo>
        <Fn>ln</Fn>
        <mi>F</mi>
        <mo>−</mo>
        <Sup b={sigma} p={<mn>2</mn>} />
        <mi>T</mi>
        <mo>/</mo>
        <mn>2</mn>
        <mo>,</mo>
        <Gap w="0.3em" />
        <Sup b={sigma} p={<mn>2</mn>} />
        <mi>T</mi>
        <mo>)</mo>
      </Formula>
      <p>
        so that the expected price equals the forward. On the payoff chart σ is the ATM IV of the book’s earliest expiry plus your IV shift, F that expiry’s forward (moved toward
        spot when you pick an earlier date, with the basis shrinking geometrically to expiry), and T runs to the date you picked or to expiry. Dotted lines mark ±1σ and ±2σ
        in log space.
      </p>
      <p>
        <span className="font-medium">Implied PoP</span> is the probability, under the same kind of lognormal, that the book’s P&amp;L at the first expiry is positive. It uses
        the mark IV and forward of the earliest-expiring leg closest to the money (without the IV shift), and integrates over a fine price grid from 2% to 400% of spot, so it
        counts every profitable region, not just the space between two breakevens.
      </p>
      <Limits>
        One flat volatility ignores the smile: the real risk-neutral distribution of BTC and ETH has a fatter left tail, so the lognormal understates crash probability and PoP
        of short-put structures is flattering. Risk-neutral odds also include the market’s risk premium; they are prices, not forecasts.
      </Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- fees

export function FeesSection() {
  return (
    <Section id="fees" where={[['Builder: estimated fees, and max profit and loss net of them', '/builder']]} source={['web/src/position/model.ts (optionFeeUsd, pnlAt)']} lead="An estimate of Deribit’s taker fee for opening each leg, so a simulated position is not flattered." aside={<LiveFees />}>
      <Formula label="fee">
        <mtext>fee</mtext>
        <mo>=</mo>
        <Fn>min</Fn>
        <mo>(</mo>
        <mn>0.03</mn>
        <mo>%</mo>
        <mo>×</mo>
        <mi>F</mi>
        <mo>,</mo>
        <Gap w="0.3em" />
        <mn>12.5</mn>
        <mo>%</mo>
        <mo>×</mo>
        <mtext>option price</mtext>
        <mo>)</mo>
        <mo>×</mo>
        <mtext>contracts</mtext>
      </Formula>
      <p>
        The same rate for BTC and ETH, in USD, on each leg’s entry price. Max profit, max loss, breakevens and the payoff lines already subtract it. “P&amp;L since entry” and the
        net cost do not.
      </p>
      <Limits>Ignores maker rebates, combo discounts, delivery fees at expiry and perpetual funding. Hedge-idea costs are premiums only.</Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- scenarios

export function ScenariosSection() {
  return (
    <Section id="scenarios" where={[['Builder: Scenarios', '/builder']]} source={['web/src/features/builder/logic.ts (scenarioMatrix)', 'web/src/position/model.ts (pnlAt)']} lead="What the book is worth if spot and implied vol move together, on the date you chose.">
      <p>
        Each cell revalues every leg with Black-76: the underlying moved by −20% to +20% in 5% steps (rows), every leg’s IV shifted by −10 to +10 vol points in 5-point steps
        (columns), at the valuation date set under the payoff. Each leg keeps its forward’s basis to spot, shrinking toward expiry; legs past expiry pay intrinsic. P&amp;L is
        against each leg’s entry price, net of the estimated opening fees. The grid can show the whole book, a single leg, or the book with a hedge idea added (optionally as the
        change versus the unhedged book).
      </p>
      <Why>The payoff chart shows one dimension; most option losses come from spot and vol moving at the same time, such as a sell-off with vol rising.</Why>
      <Limits>
        A parallel IV shift moves every strike and expiry by the same number of points; real surfaces twist (short expiries and puts move more). The smile is held fixed in strike
        as spot moves (sticky strike).
      </Limits>
    </Section>
  );
}

// ---------------------------------------------------------------- hedges

export function HedgesSection() {
  return (
    <Section id="hedges" where={[['Builder: Hedge ideas and the preview', '/builder']]} source={['web/src/hedge/hedges.ts', 'web/src/hedge/common.ts', 'web/src/hedge/greeks.ts']} lead="Concrete trades that make the book’s worst case less bad, ranked by risk removed per dollar spent.">
      <Sub title="Candidates">
        <Terms
          items={[
            ['Delta with the perpetual', 'Trade −(net delta) coins of the perpetual. No premium; gamma and vega stay.'],
            ['Gamma-neutral', 'Buy or sell the most liquid option with |delta| 0.3 to 0.7 in the nearest expiry with over 2 days left, sized to cancel dollar gamma, then flatten delta with the perpetual.'],
            ['Vega-neutral', 'Trade the most liquid at-the-money option of the expiry carrying most of the vega, sized to cancel vega, then flatten delta.'],
            ['Crash / rally protection', 'If the book loses at −20% (or +20%), the cheapest put or put spread (call or call spread) per dollar of payoff at that move, sized to cut that loss in half. Strikes within 15% of the forward on the protected side, short legs up to 30% out.'],
          ]}
        />
        <p>
          Options are first screened for liquidity: two-sided books with a spread of at most 25% of mid and some open interest, falling back to any quoted strike with a warning.
          Sizes round to Deribit’s minimum (0.1 BTC, 1 ETH). Options are costed at the ask to buy and the bid to sell.
        </p>
      </Sub>
      <Sub title="Ranking">
        <p>
          Each idea is valued on a stress grid of spot at 80%, 90%, 95%, 100%, 105%, 110% and 120% of the index, against IV shifts of −10, 0 and +10 vol points, at today’s date.
        </p>
        <Formula label="hedge score">
          <mtext>score</mtext>
          <mo>=</mo>
          <Frac
            n={
              <>
                <Fn>max</Fn>
                <mo>(</mo>
                <mn>0</mn>
                <mo>,</mo>
                <mo>−</mo>
                <Sb b={<mtext>worst</mtext>} s={<mtext>before</mtext>} />
                <mo>)</mo>
                <mo>−</mo>
                <Fn>max</Fn>
                <mo>(</mo>
                <mn>0</mn>
                <mo>,</mo>
                <mo>−</mo>
                <Sb b={<mtext>worst</mtext>} s={<mtext>after</mtext>} />
                <mo>)</mo>
              </>
            }
            d={
              <>
                <Fn>max</Fn>
                <mo>(</mo>
                <mtext>cost</mtext>
                <mo>,</mo>
                <mn>0</mn>
                <mo>)</mo>
                <mo>+</mo>
                <Fn>max</Fn>
                <mo>(</mo>
                <mn>1</mn>
                <mo>,</mo>
                <mn>1</mn>
                <mo>%</mo>
                <mo>×</mo>
                <mtext>worst-case loss</mtext>
                <mo>)</mo>
              </>
            }
          />
        </Formula>
        <p>
          Highest score first. Greeks use Black-76 at each contract’s mark IV, except delta, which uses the calibrated Bates model delta where the model covers the contract. Ideas
          are recomputed at most every 5 seconds.
        </p>
      </Sub>
      <Limits>
        A screen, not advice. The grid is coarse and holds the smile fixed; perpetual funding and fees are not in the cost; a hedge that wins on this grid can lose on a path it
        does not contain. Nothing is ever sent to an exchange.
      </Limits>
    </Section>
  );
}
