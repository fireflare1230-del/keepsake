import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { LogoMark } from '../components/Logo'
import MusicEmbed from '../components/MusicEmbed'
import { pickMoment } from '../features/checkin/moments'
import { listPhotos, type PhotoMeta } from '../lib/photos'
import type { Profile as LegacyProfile } from '../types'
import { STOP_REPLY, createAiProvider, type LaneTurn } from '../ai'
import { DEFAULT_LANE_MODEL, DEFAULT_SUMMARY_MODEL, type Mood, type PatientProfile } from '../data'
import {
  LaneSession,
  caretakerPanel,
  summarizeVisit,
  type CaretakerPanel,
  type SessionUpdate,
} from '../lane'
import { canListen, canSpeak, createListener, speak, stopSpeaking } from '../lib/speech'
import {
  clearDraft,
  loadSettings,
  loadVisits,
  recordCompletedVisit,
  saveVisit,
  uid,
} from '../lib/storage'
import { toOldSummary, toOldVisit } from './bridge'

/**
 * Phase 4 visit screen: a gentle chat with Lane, run by the safety-checked
 * engine in `src/lane`. Used whenever the caretaker has added an AI key.
 *
 * Rules from the spec, kept here on purpose:
 * - one thing at a time, every action a big visible button
 * - no timeouts, no auto-advance, no swipes or hovers
 * - "I'd like to stop" and "I need help" always sit in the same place
 * - when the engine raises the caretaker panel, only the panel shows
 * - the person never sees an error
 */

interface Line {
  id: number
  role: 'lane' | 'person'
  text: string
}

const MOOD_CARDS: { mood: Mood; emoji: string; label: string }[] = [
  { mood: 'happy', emoji: '😄', label: 'Happy' },
  { mood: 'calm', emoji: '🙂', label: 'Calm' },
  { mood: 'tired', emoji: '😴', label: 'Tired' },
  { mood: 'worried', emoji: '😟', label: 'Worried' },
]

/** How many recent lines stay on screen. Fewer lines, less to take in. */
const VISIBLE_LINES = 4

const bigButton =
  'min-h-[72px] w-full rounded-xl px-6 text-2xl font-semibold shadow-[3px_4px_0_#3D2F24] active:shadow-[1px_2px_0_#3D2F24]'
const primaryButton = `${bigButton} bg-[#946033] text-[#FDF8EE]`
const secondaryButton = `${bigButton} border-2 border-[#C9B493] bg-[#FFFDF6] text-[#4A3826]`

export default function LaneVisit({
  profile,
  preview,
  legacy,
}: {
  profile: PatientProfile
  preview: boolean
  /**
   * The caretaker's saved profile. Its songs, photos, favorites and gentle
   * facts close the visit, the same rotation the built-in visit uses.
   */
  legacy?: LegacyProfile
}) {
  const navigate = useNavigate()
  const [settings] = useState(() => loadSettings())
  const [provider] = useState(() =>
    createAiProvider({
      apiKey: settings.apiKey,
      laneModel: settings.model || DEFAULT_LANE_MODEL,
      summaryModel: DEFAULT_SUMMARY_MODEL,
    })
  )
  const [session] = useState(
    () =>
      new LaneSession({
        provider,
        profile,
        visitId: uid(),
        caretakerName: settings.caretakerName,
        caretakerPhone: settings.caretakerPhone,
        preview,
      })
  )

  const [lines, setLines] = useState<Line[]>([])
  const [current, setCurrent] = useState<LaneTurn | null>(null)
  const [phase, setPhase] = useState(session.phase)
  const [panel, setPanel] = useState<CaretakerPanel | null>(null)
  const [askedForHelp, setAskedForHelp] = useState(false)
  const [ended, setEnded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState('')
  const [listening, setListening] = useState(false)
  const nextId = useRef(0)
  const saved = useRef(false)
  /** After a distress pause, the visit closes quietly, with no extras. */
  const distressed = useRef(false)

  // The closing moment: a song, a photo or a favorite, plus one gentle fact.
  const completedCount = useMemo(
    () =>
      legacy ? loadVisits(legacy.id).filter((v) => v.completed && !v.preview).length : 0,
    [legacy]
  )
  const [photos, setPhotos] = useState<PhotoMeta[]>([])
  const photoUrls = useRef(new Map<string, string>())
  useEffect(() => {
    if (!legacy) return
    let cancelled = false
    const urls = photoUrls.current
    listPhotos(legacy.id)
      .then((stored) => {
        if (cancelled) return
        for (const photo of stored) urls.set(photo.id, URL.createObjectURL(photo.blob))
        setPhotos(stored.map(({ blob: _blob, ...meta }) => meta))
      })
      .catch(() => {})
    return () => {
      cancelled = true
      urls.forEach((url) => URL.revokeObjectURL(url))
      urls.clear()
    }
  }, [legacy])
  const moment = useMemo(
    () => (legacy ? pickMoment(legacy, completedCount, photos) : null),
    [legacy, completedCount, photos]
  )
  const fact = legacy?.factsToReinforce.length
    ? legacy.factsToReinforce[completedCount % legacy.factsToReinforce.length]
    : undefined

  const readAloud = settings.readAloudEnabled && canSpeak()
  const say = (text: string) => {
    if (readAloud) speak(text, settings.voiceURI)
  }

  function addLine(role: Line['role'], text: string) {
    nextId.current += 1
    const line = { id: nextId.current, role, text }
    setLines((all) => [...all, line])
  }

  function apply(update: SessionUpdate) {
    if (update.lane) {
      addLine('lane', update.lane.message)
      setCurrent(update.lane)
      say(update.lane.message)
    }
    setPhase(update.phase)
    setPanel(update.panel)
    if (update.panel) distressed.current = true
    if (update.ended) finish()
  }

  /** Save once, then let the summary fill in quietly in the background. */
  function finish() {
    setEnded(true)
    if (saved.current || preview) return
    saved.current = true
    const result = session.result()
    const base = toOldVisit(result)
    const closing = distressed.current ? [] : closingLines()
    const visit = {
      ...base,
      transcript: [
        ...base.transcript,
        ...closing.map((text) => ({ role: 'lane' as const, text, ts: new Date().toISOString() })),
      ],
      factReinforced: !distressed.current && fact ? fact : undefined,
    }
    saveVisit(visit)
    if (visit.completed) recordCompletedVisit(visit.profileId)
    clearDraft(visit.profileId)
    // If the AI could not be reached, say so plainly, once, for the caretaker.
    const problems = [...new Set(result.problems.map((p) => p.message))]
    void summarizeVisit(provider, { result, profile }).then((outcome) => {
      const summary = toOldSummary(outcome.summary)
      saveVisit({ ...visit, summary: { ...summary, flags: [...problems, ...summary.flags] } })
    })
  }

  /** What the closing screen shows, as Lane's words for the visit log. */
  function closingLines(): string[] {
    const lines: string[] = []
    if (fact) lines.push(`One more lovely thing, ${profile.preferredName}: ${withPeriod(fact)}`)
    if (moment?.kind === 'music') lines.push(`A song for you: ${moment.song.title}. 🎵`)
    if (moment && moment.kind !== 'music') lines.push(moment.share)
    return lines
  }

  useEffect(() => {
    apply(session.start())
    return () => stopSpeaking()
    // The session is created once per visit; start() is safe to repeat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function run(step: () => Promise<SessionUpdate>) {
    setBusy(true)
    try {
      apply(await step())
    } finally {
      setBusy(false)
    }
  }

  function send(text: string) {
    const said = text.trim()
    if (!said || ended) return
    stopSpeaking()
    addLine('person', said)
    setInput('')
    void run(() => session.reply(said))
  }

  function chooseMood(mood: Mood | null) {
    const card = MOOD_CARDS.find((c) => c.mood === mood)
    if (card) addLine('person', `I feel ${card.label.toLowerCase()}`)
    void run(() => session.chooseMood(mood))
  }

  async function leave() {
    stopSpeaking()
    if (!ended) apply(await session.end())
    navigate(preview ? '/care' : '/')
  }

  function listen() {
    const listener = createListener(
      (heard) => setInput(heard),
      () => setListening(false)
    )
    if (!listener) return
    setListening(true)
    listener.start()
  }

  const caretaker = settings.caretakerName?.trim()
  const helpPanel =
    panel ??
    (askedForHelp ? caretakerPanel({ name: caretaker, phone: settings.caretakerPhone }) : null)
  const replies = (current?.quickReplies ?? []).filter((r) => r !== STOP_REPLY)
  const showMood = phase === 'greeting' && !busy && !ended
  const visible = lines.slice(-VISIBLE_LINES)
  const voiceIn = canListen() && typeof navigator !== 'undefined' && navigator.onLine

  return (
    <div className="type-legible min-h-screen">
      {preview && (
        <div className="bg-brand-wash py-2 text-center text-lg font-semibold text-brand-deeper">
          Caretaker preview, nothing will be saved
        </div>
      )}
      <header className="mx-auto flex max-w-visit items-center gap-5 px-6 py-5">
        <LogoMark size={30} />
        <span className="flex-1" />
        <button
          onClick={() => void leave()}
          className="inline-flex min-h-[48px] items-center rounded-lg px-3 text-lg font-semibold text-ink-faint underline-offset-4 hover:underline"
        >
          {preview ? 'Exit preview' : 'Save & rest'}
        </button>
      </header>

      <main className="mx-auto max-w-visit px-6 pb-16">
        {helpPanel ? (
          <HelpPanel
            panel={helpPanel}
            fromLane={Boolean(panel)}
            caretaker={caretaker}
            onBack={() => setAskedForHelp(false)}
            onResume={() => void run(() => session.resume())}
            onEnd={() => void run(() => session.end())}
          />
        ) : ended ? (
          <section className="step-enter mt-16 text-center">
            <LogoMark size={72} />
            <h1 className="mt-8 text-4xl">Thank you for spending time with me.</h1>
            <p className="mx-auto mt-5 max-w-md text-2xl leading-relaxed text-ink-muted">
              I really enjoyed our visit, {profile.preferredName}.
            </p>
            {!distressed.current && (
              <ClosingMoment
                fact={fact}
                moment={moment}
                photoUrl={moment?.kind === 'photo' ? photoUrls.current.get(moment.photo.id) : undefined}
                name={profile.preferredName}
              />
            )}
            <div className="mx-auto mt-12 max-w-sm">
              <button className={primaryButton} onClick={() => navigate(preview ? '/care' : '/')}>
                {preview ? 'Back to the caretaker area' : 'All done'}
              </button>
            </div>
          </section>
        ) : (
          <section aria-live="polite" className="mt-4">
            <ol className="flex flex-col gap-4">
              {visible.map((line, index) => {
                const latest = index === visible.length - 1 && line.role === 'lane'
                return (
                  <li
                    key={line.id}
                    className={`bubble-in max-w-[90%] rounded-2xl px-6 py-4 leading-relaxed ${
                      line.role === 'lane'
                        ? `self-start bg-[#FFFDF6] text-ink shadow-card ${latest ? 'text-3xl' : 'text-2xl'}`
                        : 'self-end bg-brand-wash text-2xl text-brand-deeper'
                    }`}
                  >
                    <span className="sr-only">
                      {line.role === 'lane' ? 'Lane says: ' : 'You said: '}
                    </span>
                    {line.text}
                  </li>
                )
              })}
              {busy && (
                <li className="self-start rounded-2xl bg-[#FFFDF6] px-6 py-4 text-2xl text-ink-muted shadow-card">
                  <span aria-hidden="true">● ● ●</span>
                  <span className="sr-only">Lane is thinking</span>
                </li>
              )}
            </ol>

            {readAloud && current && !busy && (
              <button
                onClick={() => say(current.message)}
                className="mt-4 inline-flex min-h-[56px] items-center gap-3 rounded-xl px-4 text-xl font-semibold text-brand-deep"
              >
                <span aria-hidden="true">🔊</span> Say it again
              </button>
            )}

            {showMood ? (
              <div
                role="group"
                aria-label="How are you feeling today?"
                className="mt-8 grid grid-cols-2 gap-4"
              >
                {MOOD_CARDS.map((card) => (
                  <button
                    key={card.mood}
                    onClick={() => chooseMood(card.mood)}
                    className="flex min-h-[120px] flex-col items-center justify-center gap-2 rounded-xl border-2 border-[#C9B493] bg-[#FFFDF6] p-4 shadow-card"
                  >
                    <span aria-hidden="true" className="text-5xl leading-none">
                      {card.emoji}
                    </span>
                    <span className="text-2xl font-semibold text-ink">{card.label}</span>
                  </button>
                ))}
                <button
                  onClick={() => chooseMood(null)}
                  className={`${secondaryButton} col-span-2`}
                >
                  I'd rather not say
                </button>
              </div>
            ) : (
              <div className="mt-8 flex flex-col gap-3">
                {replies.map((reply) => (
                  <button
                    key={reply}
                    disabled={busy}
                    onClick={() => send(reply)}
                    className={secondaryButton}
                  >
                    {reply}
                  </button>
                ))}
                <form
                  className="mt-2 flex gap-3"
                  onSubmit={(event) => {
                    event.preventDefault()
                    send(input)
                  }}
                >
                  <label htmlFor="lane-say" className="sr-only">
                    Say something to Lane
                  </label>
                  <input
                    id="lane-say"
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    placeholder="Or type here"
                    autoComplete="off"
                    className="min-h-[64px] flex-1 rounded-xl border-2 border-[#C9B493] bg-[#FFFDF6] px-4 text-2xl text-ink"
                  />
                  <button
                    type="submit"
                    disabled={busy || !input.trim()}
                    className="min-h-[64px] rounded-xl bg-[#946033] px-6 text-2xl font-semibold text-[#FDF8EE] disabled:opacity-50"
                  >
                    Send
                  </button>
                </form>
                {voiceIn && (
                  <button onClick={listen} disabled={busy || listening} className={secondaryButton}>
                    <span aria-hidden="true">🎤 </span>
                    {listening ? 'Listening…' : 'Talk'}
                  </button>
                )}
              </div>
            )}

            {/* Always here, always the same place. */}
            <div className="mt-10 grid grid-cols-2 gap-4 border-t-2 border-dashed border-[#C9B493] pt-6">
              <button onClick={() => send(STOP_REPLY)} disabled={busy} className={secondaryButton}>
                I'd like to stop
              </button>
              <button onClick={() => setAskedForHelp(true)} className={secondaryButton}>
                {caretaker ? `Get ${caretaker}` : 'I need help'}
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}

function withPeriod(text: string): string {
  const trimmed = text.trim()
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/** One warm thing to end on: a gentle fact, then a song, photo or favorite. */
function ClosingMoment({
  fact,
  moment,
  photoUrl,
  name,
}: {
  fact?: string
  moment: ReturnType<typeof pickMoment>
  photoUrl?: string
  name: string
}) {
  if (!fact && !moment) return null
  return (
    <div className="mx-auto mt-10 flex max-w-xl flex-col gap-6 text-left">
      {fact && (
        <p className="rounded-2xl bg-[#FFFDF6] px-6 py-4 text-2xl leading-relaxed shadow-card">
          One more lovely thing, {name}: {withPeriod(fact)}
        </p>
      )}
      {moment?.kind === 'music' && (
        <MusicEmbed videoId={moment.song.videoId} title={moment.song.title} />
      )}
      {moment?.kind === 'photo' && (
        <figure className="polaroid mx-auto w-fit rotate-[-1.6deg]">
          {photoUrl && (
            <img
              src={photoUrl}
              alt={moment.photo.caption || 'A family photo'}
              className="mx-auto max-h-[36vh] w-auto"
            />
          )}
          <figcaption className="mt-3 max-w-md text-center text-xl">{moment.share}</figcaption>
        </figure>
      )}
      {moment?.kind === 'favorite' && (
        <p className="rounded-2xl bg-[#FFFDF6] px-6 py-4 text-2xl leading-relaxed shadow-card">
          {moment.share}
        </p>
      )}
    </div>
  )
}

/** The calm "get the caretaker" screen. Shared with the built-in visit. */
export function HelpPanel({
  panel,
  fromLane,
  caretaker,
  onBack,
  onResume,
  onEnd,
}: {
  panel: CaretakerPanel
  fromLane: boolean
  caretaker?: string
  onBack: () => void
  onResume: () => void
  onEnd: () => void
}) {
  return (
    <section
      role="alertdialog"
      aria-labelledby="help-heading"
      className="step-enter mt-12 text-center"
    >
      <h1 id="help-heading" className="text-4xl">
        {panel.heading}
      </h1>
      <p className="mx-auto mt-5 max-w-md text-2xl leading-relaxed">{panel.message}</p>
      <div className="mx-auto mt-10 flex max-w-sm flex-col gap-4">
        {panel.telHref && (
          <a href={panel.telHref} className={`${primaryButton} flex items-center justify-center`}>
            {panel.callLabel}
          </a>
        )}
        {fromLane ? (
          <div className="mt-6 rounded-xl border-2 border-dashed border-[#C9B493] p-4">
            <p className="text-lg font-semibold text-ink-muted">
              {caretaker ? `For ${caretaker}:` : 'For the caretaker:'}
            </p>
            <div className="mt-3 flex flex-col gap-3">
              <button onClick={onResume} className={secondaryButton}>
                Carry on with the visit
              </button>
              <button onClick={onEnd} className={secondaryButton}>
                End the visit
              </button>
            </div>
          </div>
        ) : (
          <button onClick={onBack} className={secondaryButton}>
            Back to our visit
          </button>
        )}
      </div>
    </section>
  )
}
