import { Link } from 'react-router-dom';
import { GO_KEYS } from '../../shell/useHotkeys';
import { MOD_KEY_LABEL, modShortcut } from '../../ui/platform';
import { Kbd, Pill } from '../../ui/primitives';
import { Note, Section, Sub, Terms } from './parts';

/*
 * Part 1: how to use each page. Describes what each tool tells you rather than where it sits on the
 * screen, because layouts change more often than the tools.
 */

const A = ({ to, children }: { to: string; children: string }) => (
  <a href={`#${to}`} className="text-accent underline-offset-2 hover:underline">
    {children}
  </a>
);

const Page = ({ to, children }: { to: string; children: string }) => (
  <Link to={to} className="text-accent underline-offset-2 hover:underline">
    {children}
  </Link>
);

export function StartSection() {
  return (
    <Section
      id="start"
      lead="Live Deribit BTC and ETH options, a trade simulator and the volatility analytics behind them. Nothing on this site is ever sent to an exchange."
      aside={
        <Note>
          Press <Kbd>{modShortcut('K')}</Kbd> or <Kbd>/</Kbd> anywhere and type a contract the way you would say it, such as “btc 70k call dec” or “eth atm puts”. Press{' '}
          <Kbd>?</Kbd> for every keyboard shortcut.
        </Note>
      }
      page={{ to: '/', label: 'Markets', go: 'm' }}
    >
      <ol className="flex list-decimal flex-col gap-2 pl-5 marker:text-muted">
        <li>
          <span className="font-medium">Pick BTC or ETH</span> in the top bar, or press <Kbd>1</Kbd> / <Kbd>2</Kbd>. Each button shows that underlying’s Deribit index price. Search
          is the magnifier at the right, or <Kbd>{modShortcut('K')}</Kbd>.
        </li>
        <li>
          <span className="font-medium">Choose an expiry</span> on <Page to="/">Markets</Page>. The line under the expiry strip (time left, forward, ATM IV, 1σ move; skew and positioning
          behind More) summarises that expiry. Hover or tap a fact’s dotted-underlined name for a one-line definition.
        </li>
        <li>
          <span className="font-medium">Read the chain.</span> Calls are on the left, puts on the right, strikes in the middle. A marker shows where the forward sits; tinted
          halves are in the money.
        </li>
        <li>
          <span className="font-medium">Click an ask to simulate buying, a bid to simulate selling.</span> Each click trades the click size (1 by default; it is in the cart once you have a leg);
          right-click the same price to take that much back off. Nothing is ever sent to Deribit: the leg lands in your simulated book (called “Scratch” at first), and a narrow
          panel appears on the right that lists every leg and plots the payoff of them all together. The book’s P&amp;L then also shows in the top bar.
        </li>
        <li>
          <span className="font-medium">“Analyse 3 legs in Builder →”</span> at the bottom right opens the <Page to="/builder">Builder</Page> with every leg and size
          for the payoff over time, Greeks, scenarios and hedge ideas. Come back by the Markets tab or the browser’s Back button and the expiry, the focused contract and the
          legs are as you left them.
        </li>
        <li>
          <span className="font-medium">Visit <Page to="/vol">Volatility</Page></span> to see the whole implied-vol surface, the smile of each expiry and the Bates model fit.
        </li>
      </ol>
    </Section>
  );
}

export function MarketsSection() {
  return (
    <Section
      id="markets"
      lead="The live option chain for one underlying and one expiry, plus two scanners across all expiries."
      page={{ to: '/', label: 'Markets', go: 'm' }}
      methods={['expiry-stats', 'iv', 'black76']}
    >
      <Sub title="Expiry strip and expiry facts">
        <p>
          One chip per expiry, by date; hover a chip for its time left. The page opens on the first expiry at least 7 days out: Deribit lists a daily every day, and one with hours left is mostly settled rows. <Kbd>[</Kbd> and <Kbd>]</Kbd> step
          through expiries.
        </p>
        <p>
          The line under the strip describes the selected expiry: when it settles (08:00 UTC) and the time left, the <span className="font-medium">forward</span> with its
          distance from the index in the top bar (the basis), this expiry’s <span className="font-medium">ATM IV</span> and the 1σ move it implies.
          “More” opens the 25Δ risk reversal and butterfly, the ATM straddle, 24h premium traded, open interest and put/call OI. The top bar’s price is the Deribit index (spot); strikes are judged
          against each expiry’s forward. How each is computed: <A to="expiry-stats">Expiry facts</A>.
        </p>
      </Sub>
      <Sub title="The chain">
        <Terms
          items={[
            ['Bid / Ask', 'Best quotes on Deribit, headed “sim sell” and “sim buy”. Click one to add a simulated leg of the click size: the ask buys (long), the bid sells (short). Right-click the ask to take the click size off your long, the bid off your short. No order is ever sent.'],
            ['IV', <>Deribit’s mark implied vol, shaded from the lowest to the highest IV in the expiry.</>],
            ['Delta, OI', 'Shown by default. Delta is per $1 move; the bar behind OI is relative to the busiest strike.'],
            ['Columns menu', 'Adds 24h premium traded, gamma, vega, theta and the mark price. Each option in the menu explains itself. When the ladder is too narrow for every chosen column, the least used ones step aside (the menu shows which) rather than being cut off at the edge.'],
          ]}
        />
        <Terms
          items={[
            ['Near ATM / All strikes', 'Near ATM shows the strikes within ±2σ of the forward, σ being the 1σ move implied by this expiry’s ATM IV, and at least three either side. All strikes shows every tracked strike (within about ±40% of spot).'],
            ['USD / Coin', 'Deribit quotes options in the coin (BTC or ETH). USD is the coin price times the expiry’s forward. Coin shows 4 decimals.'],
            ['Price / IV', <>Bid and ask cells show either premiums or the implied vol of those quotes, solved on our server from the quoted price (<A to="iv">details</A>).</>],
          ]}
        />
        <p>
          Clicking a row (not a quote) selects the contract: its strike and its bid and ask cells are outlined (the other side of the row is not). Bids are green and asks red,
          as in an order book.
        </p>
        <p>
          The bar under the chain shows the contract you selected, its mark, IV and delta, and a <span className="font-medium">Contract page →</span> link (Enter in the
          chain does the same). The <span className="font-medium">Smile</span> button opens this expiry’s smile in a panel on the right. Once your book has a leg, the{' '}
          <span className="font-medium">position cart</span> joins it there: one row per leg with Long / Short (click to flip), the contract
          (click to focus it in the chain; ↗ opens its contract page), a size box with −/+ and a cross that removes the leg, then entry, mark and P&amp;L since entry.
          Below the legs come the book’s net cost, P&amp;L, delta, vega and theta, and the payoff at expiry of all legs together (an underlying leg included, the same numbers as
          the Builder). “Clear all” empties the book and Ctrl+Z undoes it; “Analyse N legs in Builder →” opens the full Builder with every leg and size.
        </p>
        <p>
          <span className="font-medium">One click size</span> drives every simulated trade on the page: clicks on the chain, the <Kbd>b</Kbd> / <Kbd>s</Kbd> keys and the
          cart’s −/+ buttons. Set it in the cart’s header (Click size) or on the Settings page; it is remembered. On phones the cart is a sheet behind the Sim book button in the chain’s toolbar.
        </p>
      </Sub>
      <Sub title="Most active and Watchlist">
        <p>
          Both are links at the right end of the chain’s toolbar; “← Chain” goes back. <span className="font-medium">Most active</span> lists every contract of the underlying across all expiries, sorted by 24h premium traded. Click any header to sort. Filters narrow it:
          “OTM only” keeps one contract per strike, the out-of-the-money one (a call and a put at the same strike share one IV on Deribit), and “Liquid
          only” keeps contracts with a bid, an ask and a spread of at most 10% of mid. Turn either off to see everything. You can also keep calls or puts only, or set a minimum
          24h premium. The “Mark vs mid” column shows where Deribit’s mark sits against the book mid, in basis points: large values flag wide or stale books.
        </p>
        <p>
          <span className="font-medium">Watchlist</span> is the same table for the contracts you starred.
        </p>
      </Sub>
    </Section>
  );
}

export function ContractSection() {
  return (
    <Section id="contract" lead="Every contract has its own page: open it from the position cart, the search palette, or Enter on a focused chain row." methods={['data', 'iv', 'smile']}>
      <p>
        It shows the quote, the Greeks in native units, a chart of mark price, mark IV
        and the underlying over 15 minutes to 7 days (from the stored history, see <A to="data">Data</A>), and where the contract sits on its expiry’s smile.
      </p>
      <p>
        <span className="font-medium">History series.</span> The History chart opens on the mark price alone. Add the mark IV and the underlying from the chips to see
        them on the same time axis, each on its own scale. The chips above it work like the smile chips: click one to add it or to focus it (the focused series gets the left axis, the bands and the headline, the
        next one the right axis), and right-click, × or Delete removes it.
      </p>
      <p>
        <span className="font-medium">Mean ± σ bands.</span> Behind the focused series the chart draws the window’s mean and its ±1σ and ±2σ bands, and the headline says how
        far the latest value sits from that mean in standard deviations (a z-score: in line under 1σ, above or below at 1–2σ, well above or below at 2–3σ). It is relative to
        the window you chose, not a forecast, and a fixed contract’s IV drifts as time passes and spot moves, so short windows are the most meaningful.  Two cases are not graded: under 10 samples the z is marked &ldquo;few samples&rdquo;, and when the
        window barely moved (σ under 0.10 vol pts for IV) it reads &ldquo;flat&rdquo; and shows the move in vol points, because a few hundredths of a point divided by an even
        smaller σ would look like a big z. The vertical axis follows the window you pick, with a minimum height (0.3 vol pts at 15 minutes, up to 3 at 7 days) so small
        wiggles are visible but not blown up.
      </p>
    </Section>
  );
}

export function VolatilitySection() {
  return (
    <Section
      id="volatility"
      lead="The whole implied-volatility picture for one underlying, rebuilt from live marks at most every 5 seconds."
      page={{ to: '/vol', label: 'Volatility', go: 'v' }}
      methods={['smile', 'surface', 'term', 'bates']}
    >
      <Terms
        items={[
          [
            'Surface heatmap',
            <>
              One row per expiry, columns across moneyness (strike as % of forward), delta, or strike labels. Each cell is the fitted smile’s IV. Faded cells with a small corner triangle lie beyond the
              quoted strikes. Click a row to focus that expiry below. <A to="surface">How it is built</A>.
            </>,
          ],
          [
            'Smile',
            <>
              Mark IV per strike for the selected expiries: dots are market marks (calls blue, puts orange), whiskers the bid-to-ask IV range, the line is the SVI fit and the
              diamonds are the Bates model. Click a chip to add an expiry or focus it; right-click it (or press Delete, or its ×) to remove it. <A to="smile">How the smile is derived</A>.
            </>,
          ],
          [
            'Term structure',
            <>
              ATM IV, 25Δ risk reversal and butterfly against days to expiry on a square-root axis. Click a point to toggle that expiry in the smile. <A to="term">Details</A>.
            </>,
          ],
          [
            'Residuals',
            <>
              For the focused expiry: each strike’s mark IV, the SVI IV and their difference, in vol points: how well one smooth curve describes the quotes, with the largest residual drawn as a bar. <A to="smile">How the smile is derived</A>.
            </>,
          ],
          [
            'Model fit by expiry',
            <>
              How well the one Bates parameter set matches each expiry: strikes inside the fit out of all strikes, the error on those and on every strike, and a status
              (Fitted, Partly fitted, Poor fit). Under 7 days Bates is not calibrated and the status reads SVI reference, with that expiry’s SVI fit error; under 6 hours, No
              reference. On the smile the Bates line is solid only over calibrated strikes and faint dashed where it is extrapolated; under 7 days the focused SVI curve is the
              reference curve and is labelled so. <A to="bates">Why short expiries use SVI</A>.
            </>,
          ],
          [
            'Bates model',
            <>
              The eight calibrated parameters with their meaning, the fit error, how many quotes were used and when. <A to="bates">How the model is fitted</A>.
            </>,
          ],
          ['Exports', 'Download surface CSV and Copy surface JSON give the SVI curve on a grid plus every market point, per expiry.'],
        ]}
      />
    </Section>
  );
}

export function BuilderSection() {
  return (
    <Section
      id="builder"
      lead="Combine legs into a position and see what it does: payoff, risk, scenarios and ways to hedge it. Everything is simulated."
      page={{ to: '/builder', label: 'Builder', go: 'b' }}
      methods={['black76', 'distribution', 'fees', 'scenarios', 'hedges']}
    >
      <Terms
        items={[
          ['Books', 'Each book is an independent simulated position. Switch between books, start a new one, rename or duplicate from the book menu at the top left; All books lists them all.'],
          ['Legs', 'Each leg is a contract, a side and a size in coins (Deribit’s minimum is 0.1 BTC or 1 ETH). Click the side to flip it, step or type the size, remove it. Each leg keeps the price it was entered at. A leg can also be the underlying itself (“BTC underlying / perp”): coins you hold or a perpetual, valued at the index with delta 1 per coin.'],
          ['Priced at', 'A tag showing the Price legs at setting (change it on the Settings page). Bid/Ask enters buys at the ask and sells at the bid, like a market order; Mark uses Deribit’s mark. Legs with no quote on that side fall back to the mark.'],
          ['Risk and return', <>Net cost, estimated fees, max profit and loss, breakevens, the implied probability of profit and P&amp;L since entry, then delta, gamma per 1%, vega per vol point and theta per day for the whole book (<A to="black76">units</A>).</>],
          ['Payoff', <>P&amp;L against the underlying price at the first expiry, and on a date you choose. The shaded hump is the market-implied distribution (<A to="distribution">what it assumes</A>).</>],
          ['Date and IV controls', 'Move the valuation date toward expiry and shift every leg’s IV up or down in vol points. The dashed payoff line, the scenarios and the distribution follow them.'],
          ['Scenarios', <>A grid of P&amp;L for spot moves against IV shifts, for the whole book or one leg. The column for the IV shift you set is marked (<A to="scenarios">how</A>).</>],
          ['Hedge ideas', <>Ranked trades that reduce the book’s worst case on a stress grid, each with its cost and before/after Greeks (<A to="hedges">ranking</A>). Press Preview to try one without changing the book: an amber bar says which hedge you are previewing, the payoff chart adds an amber “book + hedge” line and the scenario grid shows the hedged P&amp;L or the change. Then Add to book or Stop preview (Escape).</>],
          ['Strategies', 'Pick a classic structure (spreads, straddle, strangle, butterfly, iron condor, risk reversal, calendar, protective put, covered call, collar, short straddle and strangle) and an expiry; liquid strikes are chosen for you. Strategies built on coins you hold add an underlying leg so the payoff includes them.'],
          ['Re-price at current quotes', 'Resets every leg’s entry price to the current quote (by the Priced at setting), so P&L since entry starts again from zero. Clear removes every leg.'],
          ['Copy link', 'Copies a link that opens a copy of the book (its name, legs, sizes and entry prices) in another browser. The link itself is the data; nothing is stored on a server.'],
        ]}
      />
      <p className="text-muted">
        <Kbd>{modShortcut('Z')}</Kbd> undoes the last change to a book.
      </p>
    </Section>
  );
}

export function DeskSection() {
  return (
    <Section
      id="desk"
      lead="The Builder’s second view (This book | All books at the top left): every book and every position, then their combined risk beside it. Preferences and backups are on the Settings page."
      page={{ to: '/builder?view=books', label: 'All books', go: 'd' }}
      methods={['black76']}
    >
      <Terms
        items={[
          ['Books', 'Every book with its legs, net cost, P&L, delta, vega and theta, and a note field. Open goes to the Builder; the ⋯ menu renames, duplicates, downloads that one book’s legs as CSV or deletes it. Download CSV in the panel header saves the table itself: one row per book, with max profit and loss at expiry.'],
          ['Positions', 'One row per leg across all books: quantity, entry, mark, P&L since entry, IV and Greeks. Download CSV in its header is how you get your positions into Excel: the same rows, with Greeks in the units shown.'],
          ['Portfolio risk', 'Adds all books per underlying as if you held every leg at once: delta in coins and USD, gamma per 1%, vega, theta and P&L. BTC and ETH are never mixed.'],
        ]}
      />
    </Section>
  );
}

export function SystemSection() {
  return (
    <Section id="system" lead="Health of the pipeline from Deribit to your browser, refreshed every 5 seconds." page={{ to: '/system', label: 'System' }} methods={['data', 'bates']}>
      <p>
        The top of the page answers one question: is live data reaching you? It shows an overall state, one sentence saying why, and the twelve checks behind it, the failing
        ones first. Each check shows its own state, its current reading and the threshold it is judged against; hover a check’s name for what it measures and why the
        threshold sits there.
      </p>
      <Terms
        items={[
          ['Healthy', 'Working as designed.'],
          ['Watch', 'Working, but a figure is outside its normal range, for example data 2 to 5 seconds old or a few recent Redis fallbacks. Worth a look if it persists.'],
          ['Degraded', 'Data still reaches you, but late, partly or through a fallback path: data 5 to 30 seconds old, this tab polling over HTTP instead of streaming, or Redis failing on 10% or more of batches.'],
          ['Down', 'Live data is not reaching you or cannot be confirmed: the Deribit stream disconnected, data 30 seconds old or more (the server’s own readiness limit), no contracts priced, the publisher stalled, this tab offline, or the metrics endpoint not answering for 30 seconds.'],
          ['Unknown', 'No reading yet, for instance while the first metrics reading loads.'],
        ]}
      />
      <p>
        <span className="font-medium">How the overall state is set.</span> It is the worst state among the six critical checks (metrics endpoint, Deribit stream, data age,
        this tab, contracts priced, publisher), never an average: one critical check at Down makes the whole system Down even if everything else is healthy. The six
        supporting checks (Redis, history writes, stream handling and exchange-to-store latency, Go runtime, Bates fits) can raise it to Watch or Degraded but never to Down.
        There is no score. The colours further down come from the same checks, so the page never disagrees with itself.
      </p>
      <p>
        Below the summary are the numbers an engineer running the pipeline looks at. <span className="font-medium">Latency</span> is a percentile table per stage (exchange to
        store, stream handling, and publish to this tab, measured in your browser from the server’s publish time), with a trend of the 95th. <span className="font-medium">Throughput</span>{' '}
        covers messages in, updates handled, batches out and bytes published. <span className="font-medium">Reliability</span> counts sequence gaps and resyncs, stream
        reconnects, Deribit stream connections, Redis fallbacks and history write errors since start, with the change while the page has been open. <span className="font-medium">Runtime and jobs</span> shows garbage collection, heap,
        goroutines and the Bates calibration’s wall time against its 3 second budget. Trends cover what the page has seen. The status bar at the bottom of every page shows the
        short version: connection, mark and bid/ask age. The latest Bates fit and its parameters live on the Volatility page.
      </p>
      <p>
        <span className="font-medium">Redis</span> relays each update batch from the Go service to the WebSocket servers and keeps the latest quotes for a warm restart. When
        a write times out the batch goes straight to the browsers on that server, so you still get it. The server counts these fallbacks since it started, so only fallbacks
        while the page has been watching count against the Redis check; older ones are explained in place.
      </p>
    </Section>
  );
}

export function ShortcutsSection() {
  const rows: Array<[string[], string]> = [
    [[MOD_KEY_LABEL, 'K'], 'Search contracts or run a command (also /)'],
    [['?'], 'Show the shortcuts list'],
    ...GO_KEYS.map((g): [string[], string] => [['g', g.key], `Go to ${g.label}`]),
    [['1'], 'Switch to BTC'],
    [['2'], 'Switch to ETH'],
    [[MOD_KEY_LABEL, 'Z'], 'Undo the last builder change'],
    [['↑', '↓'], 'Chain: move between strikes'],
    [['←', '→'], 'Chain: switch between call and put'],
    [['b'], 'Chain: buy the click size of the focused contract (simulated)'],
    [['s'], 'Chain: sell the click size of the focused contract (simulated)'],
    [['Shift', 'B'], 'Chain: take the click size off your long in the focused contract'],
    [['Shift', 'S'], 'Chain: take the click size off your short in the focused contract'],
    [['Enter'], 'Chain: open the focused contract'],
    [['[', ']'], 'Chain: previous / next expiry'],
  ];
  return (
    <Section id="shortcuts" lead="Keys do nothing while you type in a field or while a dialog is open.">
      <ul className="grid gap-1.5">
        {rows.map(([keys, label]) => (
          <li key={label} className="flex items-center gap-3">
            <span className="flex w-24 shrink-0 gap-1">
              {keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </span>
            <span className="text-muted">{label}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted">
        “g” then a letter means press g, release, then the letter within about a second. In the search palette you can also type <Pill>guide</Pill> to jump to any part of this
        page.
      </p>
    </Section>
  );
}
