/**
 * A small box that shows how many tokens this browser session's AI calls
 * used and roughly what they cost. For developers only: it is mounted in
 * development builds and is not part of the production bundle. It stays
 * hidden until the first AI call, and everything it shows is an estimate.
 */
import { useState, useSyncExternalStore } from 'react'
import { usageLog, type UsageLog } from '../../ai/usage'

const MAX_ROWS = 20

const num = (value: number): string => value.toLocaleString('en-US')

const money = (value: number | null, incomplete = false): string =>
  value === null ? 'unknown' : `$${value.toFixed(4)}${incomplete ? '+' : ''}`

export default function CostPanel({ log = usageLog }: { log?: UsageLog }) {
  const events = useSyncExternalStore(log.subscribe, log.list)
  const [open, setOpen] = useState(false)

  if (events.length === 0) return null

  const totals = log.totals()
  const denominator = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreationTokens
  const share =
    denominator === 0 ? 'n/a' : `${Math.round((totals.cacheReadTokens / denominator) * 100)}%`
  const rows = events.slice(-MAX_ROWS).reverse()
  const calls = `${totals.calls} ${totals.calls === 1 ? 'call' : 'calls'}`
  const buttonClass = 'rounded border border-black bg-white px-2 py-1 text-xs text-black'

  return (
    <div className="fixed bottom-2 left-2 z-50 max-w-[95vw] overflow-x-auto rounded border bg-white p-2 text-xs text-black shadow">
      <button
        type="button"
        aria-expanded={open}
        className={buttonClass}
        onClick={() => setOpen((value) => !value)}
      >
        {`AI cost (dev): ${money(totals.costUsd, totals.costIncomplete)} · ${calls}`}
      </button>
      {open && (
        <div className="mt-2">
          <table className="border-collapse text-left">
            <caption className="pb-1 text-left font-bold">AI calls this session</caption>
            <thead>
              <tr>
                <th className="pr-3">Call</th>
                <th className="pr-3">Model</th>
                <th className="pr-3">Input</th>
                <th className="pr-3">Cache read</th>
                <th className="pr-3">Cache write</th>
                <th className="pr-3">Output</th>
                <th>Est. cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((event, index) => (
                <tr key={`${event.at}-${index}`}>
                  <td className="pr-3">{event.kind}</td>
                  <td className="pr-3">{event.model}</td>
                  <td className="pr-3">{num(event.inputTokens)}</td>
                  <td className="pr-3">{num(event.cacheReadTokens)}</td>
                  <td className="pr-3">{num(event.cacheCreationTokens)}</td>
                  <td className="pr-3">{num(event.outputTokens)}</td>
                  <td>{money(event.costUsd)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-black font-bold">
                <th scope="row" className="pr-3" colSpan={2}>
                  Total
                </th>
                <td className="pr-3">{num(totals.inputTokens)}</td>
                <td className="pr-3">{num(totals.cacheReadTokens)}</td>
                <td className="pr-3">{num(totals.cacheCreationTokens)}</td>
                <td className="pr-3">{num(totals.outputTokens)}</td>
                <td>{money(totals.costUsd, totals.costIncomplete)}</td>
              </tr>
            </tfoot>
          </table>
          <p className="mt-1">Cache read share: {share}</p>
          <p className="mt-1">Estimates only. Shown in development builds only.</p>
          <button type="button" className={`${buttonClass} mt-1`} onClick={() => log.clear()}>
            Clear
          </button>
        </div>
      )}
    </div>
  )
}
