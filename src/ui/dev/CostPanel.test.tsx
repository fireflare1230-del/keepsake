import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { UsageLog, type UsageEvent } from '../../ai/usage'
import CostPanel from './CostPanel'

const event = (overrides: Partial<UsageEvent> = {}): UsageEvent => ({
  kind: 'chat',
  model: 'claude-sonnet-5-5',
  inputTokens: 1000,
  outputTokens: 200,
  cacheReadTokens: 3000,
  cacheCreationTokens: 500,
  costUsd: 0.0012,
  at: '2026-11-16T10:00:00.000Z',
  ...overrides,
})

describe('CostPanel', () => {
  it('renders nothing with an empty log', () => {
    const { container } = render(<CostPanel log={new UsageLog()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the toggle, then a table with the token numbers', async () => {
    const log = new UsageLog()
    render(<CostPanel log={log} />)
    act(() => log.record(event()))
    const toggle = screen.getByRole('button', { name: 'AI cost (dev): $0.0012 · 1 call' })
    await userEvent.click(toggle)
    const table = screen.getByRole('table', { name: 'AI calls this session' })
    expect(table).toBeInTheDocument()
    expect(screen.getAllByRole('cell', { name: '3,000' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('cell', { name: '500' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('cell', { name: '1,000' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('cell', { name: '200' }).length).toBeGreaterThan(0)
  })

  it('sums two events and shows the cache read share', async () => {
    const log = new UsageLog()
    render(<CostPanel log={log} />)
    act(() => {
      log.record(event())
      log.record(event({ inputTokens: 1000, cacheReadTokens: 1000, cacheCreationTokens: 0 }))
    })
    await userEvent.click(screen.getByRole('button', { name: /AI cost/ }))
    const footer = screen.getAllByRole('rowgroup')[2]
    expect(footer).toHaveTextContent('2,000')
    expect(footer).toHaveTextContent('4,000')
    expect(footer).toHaveTextContent('500')
    expect(footer).toHaveTextContent('400')
    // 4000 / (2000 + 4000 + 500) = 61.5% -> 62%
    expect(screen.getByText('Cache read share: 62%')).toBeInTheDocument()
  })

  it('shows unknown cost and a plus on the total', async () => {
    const log = new UsageLog()
    render(<CostPanel log={log} />)
    act(() => {
      log.record(event())
      log.record(event({ model: 'mystery', costUsd: null }))
    })
    const toggle = screen.getByRole('button', { name: /AI cost/ })
    expect(toggle).toHaveTextContent('$0.0012+')
    await userEvent.click(toggle)
    expect(screen.getByRole('cell', { name: 'unknown' })).toBeInTheDocument()
  })

  it('clears the log and disappears', async () => {
    const log = new UsageLog()
    const { container } = render(<CostPanel log={log} />)
    act(() => log.record(event()))
    await userEvent.click(screen.getByRole('button', { name: /AI cost/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(log.list()).toHaveLength(0)
    expect(container).toBeEmptyDOMElement()
  })

  it('toggles aria-expanded', async () => {
    const log = new UsageLog()
    render(<CostPanel log={log} />)
    act(() => log.record(event()))
    const toggle = screen.getByRole('button', { name: /AI cost/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })
})
