import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import MoodPicker from './MoodPicker'

describe('MoodPicker (existing v2 behavior)', () => {
  it('shows every mood as a labelled button and reports the one tapped', async () => {
    const onPick = vi.fn()
    render(<MoodPicker onPick={onPick} />)

    expect(screen.getByRole('group', { name: /how are you feeling/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(5)

    await userEvent.click(screen.getByRole('button', { name: /okay/i }))
    expect(onPick).toHaveBeenCalledWith(3)
  })
})
